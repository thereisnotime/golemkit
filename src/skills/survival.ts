import type { Bot } from 'mineflayer'
import type { ActionContext, ActionResult } from '../core/index.ts'
import { defineSkill, defineAction, z, noParams, ok, fail, goals, goto, fmtPos, sleep, checkAborted } from '../core/index.ts'
import { findItem, placeAt, digBlock, DigRefusedError, gotoWithin } from './world.ts'
import { sheltered, describeSurroundings, unstickSettings, boxedAsk, boxedReminder, pickaxeFirst, type Cell } from './unstickPlan.ts'
import { clockStopped } from './daylight.ts'
import { safetySettings, shelterStillWorth } from './safetyPlan.ts'
import { readSituation, safetyOf } from './safety.ts'
import type { ClockAgent } from '../core/index.ts'
import { air } from './air.ts'
import { floodsIfDug } from './airPlan.ts'
import { pillarRefusalHere, stuckIn, wearOf } from './hazard.ts'
import { burnRefuge, burnMove } from './stepGuard.ts'
import { blockReader } from './steer.ts'
import { burning, hasWaterBucket } from './clutch.ts'
import { lavaDigRefusal, DIG_NEIGHBOURS } from './hazardPlan.ts'
import { installDescend } from './descend.ts'
import { unstickGoals, wayOut, type LocalGoal, type DigOut } from './localPlan.ts'
import { localMove, installLocalMove, situationHere, fillerBlock, pillarUp, isFiller, protectedHere, boxedHere, feetCell, digOutHere, gridHere, optionsHere, settingsOf } from './localMove.ts'
import { craftableTiers, ensureTool, inventoryCounts, bestToolIn } from './toolkit.ts'
import { helpDesk } from '../brains/npc/help.ts'
import { sealRead, sealSpotOffsets, pitBreach, PIT_WALLS, type SealCell, type SealKit, type SealRead } from './sealPlan.ts'
import { findStandable } from './navigation.ts'
import { takeDrops } from './gifts.ts'

export { fillerBlock, isFiller, pillarUp, isClimbingOut } from './localMove.ts'

const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit'])

export function bestFood (bot: Bot) {
  const foods = (bot.registry as any).foodsByName ?? {}
  return bot.inventory.items()
    .filter(i => foods[i.name] && !BAD_FOOD.has(i.name))
    .sort((a, b) => (foods[b.name].foodPoints ?? 0) - (foods[a.name].foodPoints ?? 0))[0]
}

const eat = defineAction({
  name: 'eat',
  capabilities: ['eat'],
  description: 'Eat the best food in the inventory, or the named item (e.g. rotten_flesh as a last resort when starving).',
  params: z.object({
    item: z.string().optional().describe('eat this item instead of the best food (rotten_flesh, spider_eye and the like only this way)')
  }),
  async run ({ bot }, p) {
    if (bot.food >= 20) return fail('not hungry')
    const foods = (bot.registry as any).foodsByName ?? {}
    const food = p.item ? bot.inventory.items().find(i => i.name === p.item && foods[i.name]) : bestFood(bot)
    if (!food) return fail(p.item ? `no ${p.item} to eat` : 'nothing to eat')
    await bot.equip(food, 'hand')
    await bot.consume()
    return ok(`ate ${food.name}, food ${bot.food}/20`)
  }
})

const sleepInBed = defineAction({
  name: 'sleep',
  capabilities: ['sleep'],
  description: 'Sleep in a bed within 16 blocks (only works at night or during storms).',
  params: noParams,
  async run ({ bot, signal }) {
    const bed = bot.findBlock({ matching: b => bot.isABed(b), maxDistance: 16 })
    if (!bed) return fail('no bed nearby')
    await goto(bot, new goals.GoalNear(bed.position.x, bed.position.y, bed.position.z, 2), signal)
    await bot.sleep(bed)
    return ok('sleeping')
  }
})

const wake = defineAction({
  name: 'wake',
  capabilities: ['sleep'],
  description: 'Get out of bed.',
  params: noParams,
  async run ({ bot }) {
    if (!bot.isSleeping) return fail('not sleeping')
    await bot.wake()
    return ok('awake')
  }
})

const pillar = defineAction({
  name: 'pillar',
  capabilities: ['place'],
  description: 'Emergency escape: jump and place blocks underneath to stand on a pillar out of reach of mobs. ' +
    'Uses dirt/cobblestone/planks from the inventory.',
  params: z.object({
    height: z.number().int().min(1).max(8).default(3).describe('how many blocks to rise'),
    item: z.string().optional().describe('block to use; default the most plentiful dirt/cobblestone/planks')
  }),
  async run ({ bot, agent, signal }, { height, item }) {
    const block = item ?? fillerBlock(bot)
    if (!block || !findItem(bot, block)) return fail(item ? `no ${item}` : 'no dirt, cobblestone or planks to pillar with')
    if (agent.protectedAreas.isProtected(bot.entity.position)) return fail('can\'t build here (protected area)')
    // a block can't go into powder snow, and the bot can't jump out of it: Pax froze trying (hazardPlan.ts)
    const hazard = pillarRefusalHere(bot)
    if (hazard) return fail(`can't pillar here (${hazard})`)
    let why = ''
    const placed = await pillarUp(bot, signal, block, height, w => { why = w })
    return placed
      ? ok(`pillared up ${placed} block${placed === 1 ? '' : 's'} with ${block}, at ${fmtPos(bot.entity.position)}`)
      : fail(`could not build a pillar here${why ? ` (${why})` : ''}`)
  }
})

/** Highest solid block above the head (within `range`), or null when the sky is open. */
export function roofAbove (bot: Bot, range = 24): number | null {
  const p = bot.entity.position.floored()
  for (let dy = 2; dy <= range; dy++) {
    const b = bot.blockAt(p.offset(0, dy, 0))
    if (b && b.boundingBox === 'block' && !/leaves|glass/.test(b.name)) return p.y + dy
  }
  return null
}

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

/** Where an attacker is, relative to the bot, for keepClimbing. */
export interface ClimbThreat {
  /** Horizontal distance in blocks. */
  dist: number
  /** Attacker's feet minus the bot's feet, in blocks (negative: below). */
  dy: number
  /** Shoots from afar (skeleton, pillager...) or flies. */
  ranged: boolean
  creeper?: boolean
}

/**
 * While climbing out underground, is going on climbing the safer answer to an attack than
 * stopping to fight? Yes unless a melee mob is right on us at our level (it would hit us all
 * the way up) or a creeper is close. A mob below the pillar can't follow, and an archer in a
 * cave loses its line of sight once the bot is up the shaft, while chasing it underground is
 * how Pax died. Pure, for tests.
 */
export function keepClimbing (t: ClimbThreat): boolean {
  if (t.creeper) return t.dist > 4 || t.dy <= -3
  if (t.ranged) return true
  if (t.dy <= -2) return true
  return t.dist > 2.5
}

export const climbOut = defineAction({
  name: 'climb_out',
  capabilities: ['move', 'dig'],
  description: 'Get out of a pit, shaft, cave or water up to open sky: the local planner digs, pillars, carves stairs ' +
    'or swims, whichever is cheapest with the blocks and air it has (never into lava, never through protected blocks).',
  params: z.object({ maxBlocks: z.number().int().min(1).max(256).default(96).describe('give up after rising this many blocks') }),
  async run (ctx, { maxBlocks }) {
    return await localMove(ctx, { kind: 'sky' }, { maxRise: maxBlocks, maxReplans: Math.max(12, Math.ceil(maxBlocks / 6)) })
  }
})

/**
 * Burning (out of the fire block itself) with no water bucket: where to go, or null when there is
 * nothing to do (stepGuard.burnMove): water within 4 blocks, else away from fire or lava within 2.
 */
export function burnNeed (bot: Bot): { move: 'water' | 'away', refuge: ReturnType<typeof burnRefuge> } | null {
  if (!bot.entity || !burning(bot) || wearOf(bot).fireResistance) return null
  const refuge = burnRefuge(blockReader(bot), bot.entity.position)
  const move = burnMove({ burning: true, hasBucket: hasWaterBucket(bot), water: refuge.water.length, clear: refuge.clear.length, fireHere: refuge.fireHere })
  return move ? { move, refuge } : null
}

/** What a block cell is, for the shelter check. */
function cellAt (bot: Bot, p: { x: number, y: number, z: number }): Cell {
  const b = bot.blockAt(p as any)
  if (!b) return 'unknown'
  if (/^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(b.name) || (b.getProperties?.() as { waterlogged?: unknown } | undefined)?.waterlogged === true) return 'water'
  if (b.name === 'lava') return 'lava'
  return b.boundingBox === 'block' ? 'solid' : 'air'
}

/** Thrown before walking when the bot is sealed in a pit at night: it stays there until morning. */
export class ShelteredError extends Error {
  constructor () { super('sheltered in a sealed pit, staying until morning') }
}

/**
 * Sealed in a pit at night (unstickPlan.sheltered); false without a world to read. A night with
 * the clock stopped does not count (it never ends: staying put is the safety planner's call, capped
 * by safety.frozenHoldMinutes), unless anyTime.
 */
export function shelteredHere (bot: Bot, anyTime = false, agent?: ClockAgent | null): boolean {
  try {
    const feet = bot.entity.position.floored()
    const sides = [0, 1].flatMap(dy => SIDES.map(([dx, dz]) => cellAt(bot, feet.offset(dx, dy, dz))))
    const column = Array.from({ length: 6 }, (_, dy) => cellAt(bot, feet.offset(0, dy, 0)))
    return sheltered({ sides, column, night: anyTime || (isNight(bot) && !clockStopped(bot, agent)) })
  } catch { return false } // not spawned yet, a test double
}

/**
 * Before walking: at night a sealed pit is where it stays (Pax climbed out at night and was killed
 * twice in 10 minutes), so travel fails with ShelteredError. Any other hole is the pathfinder's,
 * and the local planner's when the pathfinder finds no way out (localMove.ts).
 */
export function assertNotSheltered (ctx: Pick<ActionContext, 'bot'> & { agent?: ClockAgent }): void {
  if (shelteredHere(ctx.bot, false, ctx.agent)) throw new ShelteredError()
}

// ---------------------------------------------------------------- can a dug shelter be sealed (sealPlan.ts)

/** The cells from `feet` down for sealRead: the feet cell, the shaft, what is under it, and room for snow layers on top. */
export function sealColumn (bot: Bot, feet: { offset: (x: number, y: number, z: number) => any }, depth = 3): SealCell[] {
  const out: SealCell[] = []
  for (let dy = 0; dy >= -(depth + 3); dy--) {
    const b = bot.blockAt(feet.offset(0, dy, 0))
    if (!b) break
    const layers = b.name === 'snow' ? Number((b.getProperties?.() as { layers?: unknown } | undefined)?.layers ?? 1) : undefined
    out.push({ name: b.name, solid: b.boundingBox === 'block', hardness: b.hardness === null ? -1 : b.hardness, ...(layers ? { layers } : {}) })
  }
  return out
}

/** What it carries towards a lid: filler blocks, snowballs, tools. */
export function sealKitOf (bot: Bot): SealKit {
  const items = bot.inventory.items()
  return {
    blocks: items.filter(i => isFiller(i.name)).reduce((n, i) => n + i.count, 0),
    snowballs: items.filter(i => i.name === 'snowball').reduce((n, i) => n + i.count, 0),
    tools: items.filter(i => /_(pickaxe|shovel|axe)$/.test(i.name)).map(i => i.name)
  }
}

const shelterSpots = new WeakMap<Bot, Map<string, number>>()
const spotKey = (p: { x: number, y: number, z: number }) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
/** A bunker started here and did not end sealed (it died, the ground gave out): passed over for `minutes`; sealed clears it. */
export function markShelterSpot (bot: Bot, p: { x: number, y: number, z: number }, failed: boolean, minutes = 10): void {
  const m = shelterSpots.get(bot) ?? new Map<string, number>()
  if (failed) m.set(spotKey(p), Date.now() + minutes * 60_000); else m.delete(spotKey(p))
  shelterSpots.set(bot, m)
}
export function failedShelterSpot (bot: Bot, p: { x: number, y: number, z: number }): boolean {
  const until = shelterSpots.get(bot)?.get(spotKey(p))
  return until !== undefined && until > Date.now()
}

/** Water or lava where it would run into the opening above the lid (the feet cell's sides and the ones under them), or null. */
function openingCells (start: any): any[] {
  return [start, ...SIDES.map(([dx, dz]) => start.offset(dx, 0, dz)), ...SIDES.map(([dx, dz]) => start.offset(dx, -1, dz))]
}
function wetOpening (bot: Bot, start: any): any | null {
  const opening = openingCells(start)
  return opening.find(q => /water|lava/.test(bot.blockAt(q)?.name ?? '')) ?? null
}

/** sealRead where it stands (or at `feet`), with a spot that failed before counting as no good. */
export function sealHere (bot: Bot, feet = bot.entity.position.floored(), depth = 3): SealRead {
  const r = sealRead(sealColumn(bot, feet, depth), sealKitOf(bot), { depth })
  return r.ok && failedShelterSpot(bot, feet) ? { ...r, ok: false, source: 'none', why: 'a shelter failed on this spot a moment ago' } : r
}

export interface SealSpot { x: number, y: number, z: number, dist: number, read: SealRead }
const spotSeen = new WeakMap<Bot, { at: number, key: string, spot: SealSpot | null }>()
/**
 * The nearest spot within `max` blocks where a dug shelter can be sealed (sealHere ok, standable,
 * open sky above, no water by the opening, not protected, no failed bunker there), null with none.
 * Cached 5 s per block it stands on.
 */
export function sealSpotNear (bot: Bot, agent: { protectedAreas?: { isProtected: (p: any) => boolean } }, max = 8): SealSpot | null {
  const me = bot.entity.position.floored()
  const key = me.toString()
  const c = spotSeen.get(bot)
  if (c && c.key === key && Date.now() - c.at < 5000) return c.spot
  let spot: SealSpot | null = null
  for (const [dx, dz] of sealSpotOffsets(max)) {
    const st = findStandable(bot, me.x + dx, me.y, me.z + dz, 3, true)
    if (!st) continue
    const feet = me.offset(dx, st.y - me.y, dz)
    if (agent.protectedAreas?.isProtected(feet)) continue
    const read = sealHere(bot, feet)
    if (!read.ok || wetOpening(bot, feet)) continue
    let roofed = false
    for (let dy = 2; dy <= 12 && !roofed; dy++) { const b = bot.blockAt(feet.offset(0, dy, 0)); roofed = !!b && b.boundingBox === 'block' && !/leaves|glass/.test(b.name) }
    if (roofed) continue
    spot = { x: feet.x, y: feet.y, z: feet.z, dist: Math.hypot(dx, dz) + Math.abs(st.y - me.y), read }
    break
  }
  spotSeen.set(bot, { at: Date.now(), key, spot })
  return spot
}

/** Crafts snow blocks from carried snowballs (4 each, the inventory grid) until it has `want` filler blocks; how many it made. */
async function craftSnowBlocks (bot: Bot, want = 1): Promise<number> {
  const id = (bot.registry as any).itemsByName?.snow_block?.id
  if (id === undefined) return 0
  let made = 0
  while (made < want) {
    const balls = bot.inventory.items().filter(i => i.name === 'snowball').reduce((n, i) => n + i.count, 0)
    if (balls < 4) break
    const recipe = bot.recipesFor(id, null, 1, null)[0]
    if (!recipe) break
    try { await bot.craft(recipe, 1, undefined) } catch { break }
    made++
  }
  return made
}

/**
 * Why sealing the shaft with `filler` at `cover` would box it in, or null: no way out (localPlan.wayOut)
 * from the feet with the lid in place, the dig cap on and one block fewer to build with.
 */
function sealTraps (bot: Bot, agent: ActionContext['agent'], cover: { x: number, y: number, z: number }, filler: string): string | null {
  const s = settingsOf(agent)
  const solid = new Map([[`${cover.x},${cover.y},${cover.z}`, filler]])
  const ground = gridHere(bot, agent, s, { kind: 'ground' }, { solid })
  const sky = gridHere(bot, agent, s, { kind: 'sky' }, { solid })
  const o = optionsHere(bot, agent, s)
  const w = wayOut(ground.grid, ground.feet, { ...o, blocks: Math.max(0, o.blocks - 1), maxMs: Math.max(o.maxMs ?? 0, 250) }, sky.grid)
  return w ? null : `no way out of a ${filler} lid and these walls with what I carry`
}

/** Back up to the sky from a hole: the planner as usual, then with no dig cap (by hand through anything breakable). */
async function climbOutOf (ctx: ActionContext): Promise<void> {
  const r = await localMove(ctx, { kind: 'sky' }).catch(() => { checkAborted(ctx.signal); return null })
  if (r?.reached) return
  await localMove(ctx, { kind: 'sky' }, { why: 'dig out', escape: true }).catch(() => { checkAborted(ctx.signal) })
}

const isNight = (bot: Bot) => { const t = bot.time.timeOfDay; return t >= 12_500 && t <= 23_500 }

const bunker = defineAction({
  name: 'bunker',
  capabilities: ['dig', 'place'],
  description: 'Hide from phantoms and other mobs: dig straight down 3 blocks, seal the hole above with a dug ' +
    'or carried block (or a snow block crafted from snowballs), wait until morning (or until no hostiles are near), then climb out. ' +
    'Clears snow layers first, never digs into or over powder snow, and moves to the nearest ground where the hole can be sealed. Needs digging; not in protected areas.',
  params: z.object({
    depth: z.number().int().min(2).max(4).default(3),
    maxMinutes: z.number().min(0.5).max(15).default(8).describe('give up waiting after this long'),
    untilDay: z.boolean().default(true).describe('stay until morning instead of until mobs leave')
  }),
  longRunning: true,
  async run (ctx, { depth, maxMinutes, untilDay }) {
    const { bot, agent, signal, log } = ctx
    if (!agent.canDig) return fail('digging is disabled for this bot')
    // the movement planner's reading of protection (zones and the inferred spawn square): where it
    // would not break the seal again, a bunker is a cage (Pax, 543 84 67, 6 Dec 2026)
    if (protectedHere(bot, agent, bot.entity.position)) return fail("can't dig in here (protected area); move away first")
    let start = bot.entity.position.floored()
    const roof = roofAbove(bot, 12)
    if (roof !== null) return fail(`already under cover (a block ${roof - start.y} above me); use climb_out to get to the surface`)
    // Only worth it if the hole can be sealed (sealPlan.ts): a carried block, a block the shaft
    // drops with the tools it has, or snowballs for a snow block. Snow dug by hand drops nothing,
    // snow layers are no depth, powder snow under the surface is a pit to freeze in (Pax, snowy
    // slopes, 6 Dec 2026). Where it can't, or a bunker failed on this very spot, the nearest spot
    // that can within 8 blocks, walked to with the local planner's help.
    let read = sealHere(bot, start, depth)
    const wet = wetOpening(bot, start)
    let moved = ''
    if (!read.ok || wet) {
      const why = !read.ok ? read.why : `${bot.blockAt(wet)?.name} next to this spot at ${fmtPos(wet)}; it would flood a shelter here`
      const spot = sealSpotNear(bot, agent)
      if (!spot) return fail(`${why}, and no ground within 8 blocks where a shelter can be sealed`)
      try { await goto(bot, new goals.GoalBlock(spot.x, spot.y, spot.z), signal) } catch (e) { checkAborted(signal) }
      start = bot.entity.position.floored()
      read = sealHere(bot, start, depth)
      if (!read.ok) return fail(`${why}; walked towards ${fmtPos(spot)} but here: ${read.why}`)
      if (wetOpening(bot, start)) return fail(`${why}; and water by the spot at ${fmtPos(start)} too`)
      moved = `moved ${Math.round(spot.dist)} blocks to ${fmtPos(start)} (${why}), `
    }
    const guard = protectedHere(bot, agent, start.offset(0, -1, 0))
    if (guard) return fail(`${moved}protected ground here (${guard === 'square' ? 'spawn protection' : 'a protected area'}): I could dig in but not out again`)
    // Not where water can run into the opening above the lid: Pax's bunker by a pond on 29 Nov 2026
    // flooded over the seal and it sat in the shaft for four hours (checked above).
    markShelterSpot(bot, start, true) // until it ends sealed: a death or a give-up here sends the next try elsewhere
    /** Digs a block with the best tool: 'ok', 'failed', or the refusal (protected ground). */
    const dig = async (block: any): Promise<string> => {
      try {
        const tool = (bot.pathfinder as any).bestHarvestTool?.(block)
        if (tool) await bot.equip(tool, 'hand').catch(() => {})
        await digBlock(bot, block, signal)
        return 'ok'
      } catch (e) {
        checkAborted(signal)
        if (e instanceof DigRefusedError) { agent.markProtected(block.position); return e.message }
        return 'failed'
      }
    }
    // snow layers on top first: no depth, and they would bury the lid's cell
    for (let i = 0; i < 3 && bot.blockAt(bot.entity.position.floored())?.name === 'snow'; i++) {
      const r = await dig(bot.blockAt(bot.entity.position.floored()))
      if (r === 'failed') break
      if (r !== 'ok') return fail(r)
      await sleep(250, signal)
    }
    // Dig down under our feet, but never into liquid, air pockets, powder snow or bedrock.
    let dug = 0
    for (let i = 0; i < depth + 3 && dug < depth; i++) {
      checkAborted(signal)
      const feet = bot.entity.position.floored()
      const below = bot.blockAt(feet.offset(0, -1, 0))
      if (below?.name === 'snow') { if (await dig(below) !== 'ok') break; await sleep(300, signal); continue }
      const under = bot.blockAt(feet.offset(0, -2, 0))
      if (!below || below.boundingBox !== 'block' || below.name === 'bedrock' || below.hardness === null || below.hardness < 0) break
      if (!under || under.boundingBox !== 'block' || /water|lava|powder_snow/.test(under.name)) break // don't open into a cave, liquid or powder snow
      // nor beside water or ice: Pax's bunker by the frozen farm pond flooded and it drowned in it later
      const flood = floodsIfDug(SIDES.map(([dx, dz]) => bot.blockAt(below.position.offset(dx, 0, dz))?.name))
      if (flood) { log.debug(`bunker: stopped digging at ${fmtPos(below.position)}, ${flood}`); break }
      // never a block with lava on any side, below or diagonally beside it, nor with lava at the
      // opening by now (lava flows): looked at again before every block (hazardPlan.lavaDigRefusal)
      const lava = lavaDigRefusal(Object.fromEntries(Object.entries(DIG_NEIGHBOURS).map(([w, [dx, dy, dz]]) => [w, bot.blockAt(below.position.offset(dx, dy, dz))?.name])))
        ?? lavaDigRefusal(Object.fromEntries(openingCells(start).map((q: any) => [`at the opening ${fmtPos(q)}`, bot.blockAt(q)?.name])))
      if (lava) { log.info(`bunker: stopped digging at ${fmtPos(below.position)}, ${lava}`); break }
      const r = await dig(below)
      if (r === 'failed') break
      if (r !== 'ok') return fail(r)
      await sleep(500, signal) // fall into the hole
      dug++
    }
    if (dug < 2) return fail(`${moved}ground here is too thin or unsafe to dig a shelter (${read.why})`)
    await sleep(900, signal) // let the dug blocks drop into our inventory
    // Seal the opening: the block at the original feet level, two above our head is open sky.
    const feet = bot.entity.position.floored()
    const cover = feet.offset(0, 2, 0)
    if (!fillerBlock(bot)) await craftSnowBlocks(bot)
    const filler = fillerBlock(bot)
    if (!filler) return fail(`${moved}dug in but have no block to seal the hole with (${read.why})`)
    // never seal itself into a hole it can't leave again with what it has (within the dig cap: ore
    // or deepslate walls and no pickaxe, a lid it can't break quickly, no blocks left to climb on)
    const trap = sealTraps(bot, agent, cover, filler)
    if (trap) {
      log.info(`bunker: not sealing at ${fmtPos(start)}, ${trap}; climbing out`)
      await climbOutOf(ctx)
      return fail(`${moved}dug in, but sealed with ${filler} I couldn't get out again (${trap}), so I left the hole`)
    }
    try { await placeAt(bot, filler, cover, signal) } catch (e) { checkAborted(signal); log.debug('seal failed', { error: (e as Error).message }) }
    const sealed = bot.blockAt(cover)?.boundingBox === 'block'
    if (sealed) markShelterSpot(bot, start, false)
    log.info(`bunkered ${dug} deep${sealed ? ', sealed' : ', NOT sealed'}`, { at: fmtPos(start) })
    // Wait it out. With the clock stopped there is no morning: until the mobs leave, at most
    // safety.frozenHoldMinutes (production Pax held a bunker 18 hours at a frozen night).
    const t0 = Date.now()
    const until = t0 + maxMinutes * 60_000
    let lastAsked = t0
    while (Date.now() < until) {
      checkAborted(signal)
      const frozen = clockStopped(bot, agent)
      if (frozen && Date.now() - t0 >= safetySettings((agent.settings as { safety?: unknown }).safety).frozenHoldMinutes * 60_000) break
      const night = isNight(bot)
      const threat = bot.nearestEntity(e => (e.type === 'hostile' || e.name === 'phantom') && e.position.distanceTo(bot.entity.position) < 24)
      if (untilDay && !frozen ? !night : !threat) break
      // still worth it? (gear handed over in the hole, food eaten): out when the open costs less
      if (sealed && Date.now() - lastAsked >= 10_000) {
        lastAsked = Date.now()
        const worth = shelterStillWorth(readSituation(bot, agent), safetyOf(agent))
        if (!worth.stay) { log.info(`bunker: not worth staying in any more (${worth.why}): out`, { at: fmtPos(start) }); break }
      }
      // still shut? Someone digging in (or a creeper) opens it: patch it while nothing is in reach,
      // else give the shelter up so the defend reflex (which stands aside for a shelter) fights
      if (sealed) {
        const at = bot.entity.position.floored()
        const cell = (w: typeof PIT_WALLS[number]) => at.offset(w.dx, w.dy, w.dz)
        let breach = pitBreach(PIT_WALLS.map(w => bot.blockAt(cell(w))?.boundingBox === 'block'))
        if (breach) {
          const inReach = () => bot.nearestEntity(e => (e.type === 'hostile' || e.name === 'phantom') && e.position.distanceTo(bot.entity.position) < 4)
          if (!inReach()) {
            for (const i of breach.open) {
              const f = fillerBlock(bot)
              if (!f || inReach()) break
              try { await placeAt(bot, f, cell(PIT_WALLS[i]!), signal) } catch (e) { checkAborted(signal); log.debug('patching the pit failed', { error: (e as Error).message }) }
            }
            breach = pitBreach(PIT_WALLS.map(w => bot.blockAt(cell(w))?.boundingBox === 'block'))
            if (!breach) { log.info('bunker: the pit was opened, patched it', { at: fmtPos(at) }); continue }
          }
          const mob = inReach()
          log.info(`bunker: the pit is broken open (${breach.why})${mob ? `, ${mob.name} in reach` : ''}: giving the shelter up`, { at: fmtPos(at) })
          return fail(`${moved}my shelter was broken open (${breach.why})${mob ? ` and a ${mob.name} got to me` : ''}`)
        }
      }
      // an owner's toss on the lid: open it when safe, take it, close it again (giftPlan.ts)
      if (sealed) {
        try { await takeDrops(ctx, { radius: 8, onlyGifts: true, shelter: 'pit' }) } catch (e) { checkAborted(signal); log.debug('taking a gift failed', { error: (e as Error).message }) }
      }
      await sleep(1500, signal)
    }
    // Climb out with the local planner (it breaks the seal, into water above it too when there is
    // air for it), then check we're really back at the surface.
    const outside = () => bot.entity.position.y >= start.y - 0.2
    if (!outside()) await climbOutOf(ctx)
    return ok(`${moved}sheltered ${dug} blocks down${sealed ? ' (sealed)' : ''} and ${outside() ? 'climbed back out' : `am still in the hole at ${fmtPos(bot.entity.position)} (couldn't climb out)`}`)
  }
})

/** The blocks in a 3x3 around the feet, from the layer below the feet to the one above the head (4 layers), for the logs. */
export function surroundingsText (bot: Bot): string {
  const feet = bot.entity.position.floored()
  const layers: string[][] = []
  for (let dy = -1; dy <= 2; dy++) {
    const row: string[] = []
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) row.push(bot.blockAt(feet.offset(dx, dy, dz))?.name ?? '?')
    layers.push(row)
  }
  return describeSurroundings(layers, feet.y - 1)
}

/** A walk to a free spot 3-8 blocks away, in a random direction. */
async function shortWalk (ctx: ActionContext): Promise<ActionResult> {
  const { bot, signal } = ctx
  const p = bot.entity.position.floored()
  for (let i = 0; i < 12; i++) {
    const a = Math.random() * Math.PI * 2
    const d = 3 + Math.random() * 5
    const x = Math.floor(p.x + Math.cos(a) * d)
    const z = Math.floor(p.z + Math.sin(a) * d)
    for (let dy = 3; dy >= -3; dy--) {
      const q = p.offset(x - p.x, dy, z - p.z)
      if (cellAt(bot, q.offset(0, -1, 0)) !== 'solid' || cellAt(bot, q) !== 'air' || cellAt(bot, q.offset(0, 1, 0)) !== 'air') continue
      try {
        await gotoWithin(bot, new goals.GoalBlock(q.x, q.y, q.z), signal, 15_000)
        // "walked to" the spot it stood on was a success that changed nothing (Pax, boxed in, 6 Dec 2026)
        if (bot.entity.position.distanceTo(p.offset(0.5, 0, 0.5)) < 1.5) break
        return ok(`walked to ${fmtPos(bot.entity.position)}`)
      } catch (e) { checkAborted(signal); break }
    }
  }
  return fail('found nowhere close to walk to')
}

/** Gets unstuck with the local planner: out of water or a hazard, down from a perch, then up to the sky (localPlan.unstickGoals). */
async function moveOut (ctx: ActionContext, only?: LocalGoal): Promise<ActionResult> {
  const sit = situationHere(ctx.bot, ctx.agent)
  const goals = only ? [only] : sit ? unstickGoals(sit) : [{ kind: 'dry' as const }, { kind: 'sky' as const }]
  const notes: string[] = []
  for (const g of goals) {
    const r = await localMove(ctx, g, { why: 'unstick' })
    if (r.ok && r.moved > 0) return ok(r.message)
    notes.push(r.message)
  }
  return fail(notes.join('; '))
}

const unstick = defineAction({
  name: 'unstick',
  capabilities: ['move'],
  description: 'Get unstuck after staying in one spot while everything fails (used by the stuck watchdog): move (the local planner: out of water or a hazard, down from a perch, up to the sky, digging, pillaring and swimming as needed), walk a short random distance, or report to the owner.',
  params: z.object({
    step: z.enum(['move', 'get_down', 'climb_out', 'dig_out', 'swim_up', 'walk', 'report']).describe('which way to try (get_down, climb_out, dig_out and swim_up are the planner with one goal)'),
    why: z.string().max(300).optional().describe('what it is stuck on, for the report')
  }),
  internal: true,
  async run (ctx, { step, why }) {
    const { bot, agent } = ctx
    switch (step) {
      case 'move': case 'dig_out': return await moveOut(ctx)
      case 'get_down': return await moveOut(ctx, { kind: 'ground' })
      case 'climb_out': return await moveOut(ctx, { kind: 'sky' })
      case 'swim_up': return await moveOut(ctx, { kind: 'dry' })
      case 'walk': return await shortWalk(ctx)
      case 'report': {
        const text = `I'm stuck at ${fmtPos(bot.entity.position)}${why ? ` (${why})` : ''} and couldn't get out on my own; a hand would help.`
        const owner = agent.owners.find(o => (bot.players as Record<string, unknown> | undefined)?.[o])
        if (owner) agent.whisper(owner, text)
        else agent.log.info(`stuck report (no owner online): ${text}`)
        return ok(owner ? `told ${owner}` : 'no owner online, logged it')
      }
    }
  }
})

/**
 * Digs out of a box the slow way (localPlan.boxedVerdict digOut: blocks past the dig cap, stone or
 * deepslate by hand, obsidian): a pickaxe crafted first from what it carries when that is quicker
 * (unstickPlan.pickaxeFirst), then the planner with no dig cap, every block logged. Null when it
 * didn't get anywhere.
 */
async function digOut (ctx: ActionContext, d: DigOut): Promise<ActionResult | null> {
  const { bot, agent, signal, log } = ctx
  const names = bot.inventory.items().map(i => i.name)
  const held = bestToolIn(names, 'pickaxe')
  const craftable = craftableTiers(inventoryCounts(bot), 'pickaxe', !names.includes('crafting_table'))
  const pick = pickaxeFirst(craftable, held, d.seconds, item => digOutHere(bot, agent, item)?.seconds ?? null)
  if (pick) {
    log.info(`digging out: crafting a ${pick} first (by hand about ${Math.round(d.seconds)} s of digging)`)
    const r = await ensureTool(bot, signal, 'pickaxe').catch(e => { checkAborted(signal); return fail((e as Error).message) })
    log.info(`digging out: ${r.ok ? r.message : `no pickaxe (${r.message}), digging with what I have`}`)
  }
  const goal: LocalGoal = { kind: d.goal }
  log.info(`digging out to ${d.goal === 'sky' ? 'the surface' : d.goal === 'dry' ? 'dry ground' : 'open ground'}: ${d.blocks} blocks, about ${Math.round(d.seconds)} s${d.slowest ? `, slowest ${d.slowest}` : ''}`)
  const r = await localMove(ctx, goal, { why: 'dig out', escape: true, maxReplans: 24 })
  if (r.ok || r.moved > 0) return ok(`dug out: ${r.message}`)
  log.info(`digging out failed: ${r.message}`)
  return null
}

/**
 * Boxed in (localPlan.boxedVerdict): the stuck watchdog's step for a cage. The ways out it has first
 * (moveOut: a drop, a jump, a pillar where placing is allowed, digging where the ground is not
 * protected); where only blocks slower than the dig cap keep it in, it digs them itself (by hand if
 * need be, a pickaxe crafted first when quicker); where only the inferred spawn square keeps it in,
 * one test break settles that guess. Only then (protected ground, unbreakable walls, no digging)
 * one ask to the online owners with its coordinates (public chat when none is online: anyone can
 * break a block), and a quiet wait holding the body (no behaviour, LLM continuation or retry burns
 * turns on it), looking every unstick.boxedCheckSeconds whether a way opened, a reminder at most
 * every unstick.boxedRemindMinutes. A player's command still goes first; the wait comes back after it.
 */
const boxedIn = defineAction({
  name: 'boxed_in',
  capabilities: ['move'],
  description: 'Boxed in (used by the stuck watchdog): try the ways out it has (drop, jump, pillar where placing is allowed, dig where the ground is not protected, by hand through slow blocks like stone, deepslate or obsidian if need be, a test break where protection is only guessed); only when none is left (protected ground, bedrock) ask an online owner once, with its coordinates, to break a block next to it or move it, and wait quietly until a way opens.',
  params: z.object({
    why: z.string().max(300).optional().describe('what it is stuck on, for the log')
  }),
  internal: true,
  longRunning: true,
  async run (ctx) {
    const { bot, agent, signal, log } = ctx
    const s = unstickSettings(agent.settings.unstick)
    const tryOut = async (): Promise<ActionResult | null> => { const r = await moveOut(ctx); return r.ok ? r : null }
    let r = await tryOut()
    if (r) return ok(`got out: ${r.message}`)
    // moveOut has tried every way out, and settled a guessed spawn protection with a test break
    let v = boxedHere(bot, agent)
    if (!v.boxed) return fail(`not boxed in (${v.why}), but the way out failed`)
    // a way out through slow blocks: dig it, don't ask (a few rounds: a plan may end short)
    for (let i = 0; i < 3 && v.digOut; i++) {
      log.info(`boxed in at ${fmtPos(feetCell(bot))}: ${v.why}; digging out myself`)
      r = await digOut(ctx, v.digOut)
      if (r) return ok(r.message)
      v = boxedHere(bot, agent)
      if (!v.boxed) { r = await tryOut(); if (r) return ok(`got out: ${r.message}`) }
    }
    const desk = helpDesk(agent)
    const start = bot.entity.position.clone()
    const at = () => fmtPos(feetCell(bot))
    const since = Date.now()
    const open = () => desk.recent(Date.now()).some(a => a.behavior === 'boxed_in' && !a.sortedAt && a.to.length > 0)
    const ask = (): boolean => !!desk.ask({ behavior: 'boxed_in', key: 'boxed in', reason: v.why, goal: 'get out of where I am boxed in', text: boxedAsk(at(), v), fallbackSay: true }, Date.now()) || open()
    log.info(`boxed in at ${at()}: ${v.why}; asking for help and waiting`)
    let told = ask()
    let lastWord = Date.now()
    const done = (msg: string): ActionResult => { if (told) desk.success('boxed_in', Date.now()); return ok(msg) }
    for (;;) {
      await sleep(s.boxedCheckMs, signal)
      if (bot.entity.position.distanceTo(start) > 1.5) {
        const p = situationHere(bot, agent)
        if (!p || p.reach > 4) return done(`out: at ${fmtPos(bot.entity.position)} after ${Math.round((Date.now() - since) / 60_000)} min boxed in`)
      }
      v = boxedHere(bot, agent)
      if (!v.boxed) {
        r = await tryOut()
        if (r) return done(`a way opened after ${Math.round((Date.now() - since) / 60_000)} min boxed in: ${r.message}`)
      } else if (v.digOut) {
        r = await digOut(ctx, v.digOut)
        if (r) return done(`dug out after ${Math.round((Date.now() - since) / 60_000)} min boxed in: ${r.message}`)
      }
      if (!told) { told = ask(); if (told) lastWord = Date.now() } else if (Date.now() - lastWord >= s.boxedRemindMs) {
        const owner = agent.owners.find(o => (bot.players as Record<string, unknown> | undefined)?.[o])
        if (owner) agent.whisper(owner, boxedReminder(at(), Math.round((Date.now() - since) / 60_000)))
        lastWord = Date.now()
      }
    }
  }
})

const getDown = defineAction({
  name: 'get_down',
  capabilities: ['move'],
  description: 'Get down from a tree top, a pillar or another perch like a player: walk to the edge and drop onto ground or into water ' +
    '(only falls that leave localMove.healthMargin health, never onto lava, powder snow or cactus), or break the leaves or log underfoot ' +
    '(not in protected areas or spawn protection). The pathfinder falls back on the same planner when a walk sticks.',
  params: noParams,
  async run (ctx) {
    return await localMove(ctx, { kind: 'ground' }, { why: 'get_down' })
  }
})

const leaveHazard = defineAction({
  name: 'leave_hazard',
  capabilities: ['move'],
  description: 'Get out of powder snow, fire, a cobweb or another hazard block the bot is standing in, to the nearest safe spot; burning, into water close by or away from the fire or lava (used by reflexes).',
  params: noParams,
  internal: true,
  async run (ctx) {
    const what = stuckIn(ctx.bot)
    if (!what) {
      // burning out of the fire: water within a few blocks puts it out, else away from the fire or
      // lava it stands by (stepGuard.burnRefuge; production Pax burned by a lava stream)
      const burn = burnNeed(ctx.bot)
      if (!burn) return ok('not in a hazard')
      const cells = burn.move === 'water' ? burn.refuge.water : burn.refuge.clear
      const r = await localMove(ctx, { kind: 'cells', cells }, { why: `leave_hazard: burning, ${burn.move === 'water' ? 'into water' : 'away from the fire'}`, maxReplans: 2 })
      return r.ok ? ok(burn.move === 'water' ? 'got into water to put the fire out' : 'got away from the fire') : fail(`burning: ${r.message}`)
    }
    const r = await localMove(ctx, { kind: 'dry' }, { why: 'leave_hazard', maxReplans: 4 })
    const still = stuckIn(ctx.bot)
    return still ? fail(`still in ${still}: ${r.message}`) : ok(`got out of ${what}`)
  }
})

export const survival = () => defineSkill({
  name: 'survival',
  description: 'Eating, sleeping, emergency pillars, getting air, and getting out of holes, water, hazards and off heights (the local planner).',
  actions: [eat, sleepInBed, wake, pillar, climbOut, bunker, air, leaveHazard, unstick, boxedIn, getDown],
  // the pathfinder's drop limit follows health, hurting drops cost, the spawn square is no-break (descend.ts);
  // when the pathfinder finds no way and the bot hasn't moved, the local planner takes over (localMove.ts)
  setup: (agent, bot, scope) => { installDescend(agent, bot as Bot, scope); installLocalMove(agent, bot as Bot, scope) },
  observe: (_agent, bot) => ({ hasFood: !!bestFood(bot), sleeping: bot.isSleeping })
})
