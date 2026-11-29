import type { Bot } from 'mineflayer'
import type { ActionContext, ActionResult } from '../core/index.ts'
import { defineSkill, defineAction, z, noParams, ok, fail, goals, goto, fmtPos, sleep, checkAborted, itemName, getAir, oxygen, climbOntoLedge } from '../core/index.ts'
import { findItem, placeAt, digBlock, DigRefusedError, gotoWithin } from './world.ts'
import { climbStep, canStepOut, pitSituation, inBunker, openSide, describeSurroundings, type Cell, type SideView, type PitSituation, type BunkerMark } from './unstickPlan.ts'
import { air, escapeShaft } from './air.ts'
import { floodsIfDug } from './airPlan.ts'
import { leaveHazard, pillarRefusalHere } from './hazard.ts'
import { getDown, getDownAction, installDescend, isElevated } from './descend.ts'

/** Cheap full blocks that don't fall, for pillars and emergency shelters. */
const FILLER = /^(dirt|coarse_dirt|grass_block|rooted_dirt|mud|clay|cobblestone|cobbled_deepslate|mossy_cobblestone|netherrack|stone|deepslate|andesite|diorite|granite|calcite|tuff|blackstone|basalt|end_stone|sandstone|red_sandstone|terracotta|.*_terracotta|.*_planks|.*_log|snow_block)$/

/** The most plentiful cheap filler block in the inventory, or null. */
export function fillerBlock (bot: Bot): string | null {
  const it = bot.inventory.items().filter(i => FILLER.test(itemName(i))).sort((a, b) => b.count - a.count)[0]
  return it ? itemName(it) : null
}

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

/** Whether an item is a cheap filler block (FILLER), for callers that rank their own pick. */
export function isFiller (name: string): boolean {
  return FILLER.test(name)
}

/**
 * The cell its feet are in: floor(y), or the layer above when it stands on a block lower than a
 * full one (a path block, farmland, soul sand: floor(y) is that block itself).
 */
function feetCell (bot: Bot) {
  const p = bot.entity.position.floored()
  return bot.blockAt(p)?.boundingBox === 'block' ? p.offset(0, 1, 0) : p
}

/**
 * Jumps and places `block` underneath, `height` times (stops at a ceiling or when out of blocks).
 * Returns how many blocks it rose. The pillar action's body, also used to build cover. Waits
 * (briefly) to be on the ground before each jump, since a jump only starts from the ground; `log`
 * hears why it stopped early.
 */
export async function pillarUp (bot: Bot, signal: AbortSignal, block: string, height: number, log?: (why: string) => void): Promise<number> {
  const up = bot.entity.position.floored().scaled(0).offset(0, 1, 0)
  let placed = 0
  const stop = (why: string) => { log?.(why); return placed }
  try {
    await bot.look(bot.entity.yaw, -Math.PI / 2, true)
    for (let i = 0; i < height; i++) {
      checkAborted(signal)
      const settle = Date.now() + 600
      while (!bot.entity.onGround && Date.now() < settle) await sleep(50, signal)
      const feet = feetCell(bot)
      if (bot.blockAt(feet.offset(0, 2, 0))?.boundingBox !== 'empty') return stop('a block above the head')
      const it = findItem(bot, block)
      if (!it) return stop(`no ${block} left`)
      await bot.equip(it, 'hand')
      const ground = bot.blockAt(feet.offset(0, -1, 0))
      if (!ground || ground.boundingBox !== 'block') return stop(`nothing solid under the feet (${ground?.name ?? 'unloaded'})`)
      bot.setControlState('jump', true)
      const until = Date.now() + 1500
      while (bot.entity.position.y < feet.y + 1.05 && Date.now() < until) await sleep(50, signal)
      try {
        await bot.placeBlock(ground, up)
        placed++
      } catch (e) {
        await sleep(200, signal)
        if (bot.blockAt(ground.position.offset(0, 1, 0))?.boundingBox === 'block') placed++
        else return stop(`could not place under itself: ${(e as Error).message}`)
      } finally {
        bot.setControlState('jump', false)
      }
      await sleep(250, signal)
    }
  } finally {
    bot.setControlState('jump', false)
  }
  return placed
}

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
const LIQUID = /water|lava/

/** Carves one step up into a wall (dig the 2 blocks of the next step, then walk/jump onto it). No blocks needed. */
async function stairStep (ctx: any, waterOk = false): Promise<boolean> {
  const { bot, agent, signal } = ctx
  const p = bot.entity.position.floored()
  const solid = (b: any) => b && b.boundingBox === 'block'
  // Try the side whose step is cheapest: the step block itself must be solid (to stand on).
  for (const [dx, dz] of SIDES) {
    const step = p.offset(dx, 0, dz) // we'll stand on top of this
    const a = p.offset(dx, 1, dz)
    const b = p.offset(dx, 2, dz)
    if (!solid(bot.blockAt(step))) continue
    const around = [a, b, b.offset(0, 1, 0), p.offset(0, 2, 0)].flatMap((q: any) => [q, ...SIDES.map(([sx, sz]) => q.offset(sx, 0, sz))])
    // never next to lava; next to water only when it may (climbOut.intoWater with air to spare): it then swims up
    if (around.some((q: any) => /lava/.test(bot.blockAt(q)?.name ?? ''))) continue
    if (!waterOk && around.some((q: any) => LIQUID.test(bot.blockAt(q)?.name ?? ''))) continue
    if ([a, b].some((q: any) => agent.protectedAreas.isProtected(q))) continue
    try {
      for (const q of [p.offset(0, 2, 0), b, a]) {
        const blk = bot.blockAt(q)
        if (!solid(blk)) continue
        if (blk.hardness === null || blk.hardness < 0) throw new Error('unbreakable')
        const tool = (bot.pathfinder as any).bestHarvestTool?.(blk)
        if (tool) await bot.equip(tool, 'hand').catch(() => {})
        await digBlock(bot, blk, signal)
      }
      // Jump onto the step.
      await bot.lookAt(a.offset(0.5, 0.5, 0.5), true)
      bot.setControlState('forward', true)
      bot.setControlState('jump', true)
      const until = Date.now() + 1500
      while (Date.now() < until && Math.floor(bot.entity.position.y) < a.y) await sleep(50, signal)
      bot.setControlState('jump', false)
      await sleep(250, signal)
      bot.setControlState('forward', false)
      if (Math.floor(bot.entity.position.y) >= a.y) return true
    } catch (e) {
      bot.setControlState('jump', false); bot.setControlState('forward', false)
      checkAborted(signal)
      if (e instanceof DigRefusedError) return false
    }
  }
  return false
}

/** Bots in the middle of climb_out (on their own or inside goto). Reflexes read it. */
const climbingBots = new WeakSet<object>()

/** Whether this bot is climbing out of a cave or pit right now. */
export function isClimbingOut (bot: object): boolean {
  return climbingBots.has(bot)
}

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
  description: 'Get out of a pit, shaft or cave straight up to open sky: dig the block above if needed, jump and place ' +
    'a block underneath, repeat. Without blocks it carves stair steps up into the wall instead.',
  params: z.object({ maxBlocks: z.number().int().min(1).max(256).default(96).describe('give up after rising this many blocks') }),
  async run (ctx, { maxBlocks }) {
    climbingBots.add(ctx.bot)
    try {
      return await climbOutNow(ctx, maxBlocks)
    } finally {
      climbingBots.delete(ctx.bot)
    }
  }
})

/** What a block cell is, for the climb and pit plans (unstickPlan.ts). */
export function cellAt (bot: Bot, p: { x: number, y: number, z: number }, seeThrough = false): Cell {
  const b = bot.blockAt(p as any)
  if (!b) return 'unknown'
  // leaves and glass don't count as a roof (roofAbove): a tree over its head is no cave
  if (seeThrough && /leaves|glass/.test(b.name)) return 'air'
  if (/^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/.test(b.name) || (b.getProperties?.() as { waterlogged?: unknown } | undefined)?.waterlogged === true) return 'water'
  if (b.name === 'lava') return 'lava'
  return b.boundingBox === 'block' ? 'solid' : 'air'
}

/** Cells straight up from the feet: [feet, head, ...] (`n` of them). */
export function columnAt (bot: Bot, n = 8, seeThrough = false): Cell[] {
  const feet = bot.entity.position.floored()
  // the cells beside the body are always read as they are; leaves high above don't make a roof
  return Array.from({ length: n }, (_, dy) => cellAt(bot, feet.offset(0, dy, 0), seeThrough && dy > 2))
}

/** The 4 cells beside the feet, then the 4 beside the head. */
function sidesAt (bot: Bot): Cell[] {
  const feet = bot.entity.position.floored()
  return [0, 1].flatMap(dy => SIDES.map(([dx, dz]) => cellAt(bot, feet.offset(dx, dy, dz))))
}

function sideViews (bot: Bot): SideView[] {
  const feet = bot.entity.position.floored()
  return SIDES.map(([dx, dz]) => ({ feet: cellAt(bot, feet.offset(dx, 0, dz)), head: cellAt(bot, feet.offset(dx, 1, dz)), above: cellAt(bot, feet.offset(dx, 2, dz)) }))
}

/** settings.climbOut: intoWater (dig into water above when there is no other way, default true), intoWaterAir (air needed, default 15). */
function climbSettings (agent: ActionContext['agent']): { intoWater: boolean, intoWaterAir: number } {
  const r = ((agent.settings as { climbOut?: unknown } | undefined)?.climbOut ?? {}) as { intoWater?: unknown, intoWaterAir?: unknown }
  return {
    intoWater: typeof r.intoWater === 'boolean' ? r.intoWater : true,
    intoWaterAir: typeof r.intoWaterAir === 'number' && r.intoWaterAir >= 0 && r.intoWaterAir <= 20 ? r.intoWaterAir : 15
  }
}

/**
 * Up and out of water: get air, then onto a ledge beside it, else out of the shaft one step at a
 * time (air.ts escapeShaft: raise the floor, pillar, or dig a step). True when it is out of the water.
 */
async function swimOut (ctx: ActionContext): Promise<boolean> {
  const { bot, agent, signal, log } = ctx
  const opts = { canDig: agent.canDig, isProtected: (p: { x: number, y: number, z: number }) => agent.protectedAreas.isProtected(p as any), log: (m: string) => log.debug(m) }
  for (let round = 0; round < 3; round++) {
    checkAborted(signal)
    const r = await getAir(bot, signal, opts)
    if (!r.ok) return false
    if (await climbOntoLedge(bot, signal)) return true
    const out = await escapeShaft(bot, signal, opts, m => log.debug(m))
    if (out === 'out') return true
    if (out !== 'low') return false
  }
  return false
}

export async function climbOutNow (ctx: ActionContext, maxBlocks: number): Promise<ActionResult> {
  const { bot, agent, signal, log } = ctx
  const startY = Math.floor(bot.entity.position.y)
  const cfg = climbSettings(agent)
  let fails = 0
  let last = ''
  while (Math.floor(bot.entity.position.y) - startY < maxBlocks) {
    checkAborted(signal)
    const feet = bot.entity.position.floored()
    const column = columnAt(bot, 26, true)
    const block = [1, 2].find(dy => column[dy] === 'solid')
    const step = climbStep({
      column,
      stepOut: canStepOut(sideViews(bot), column[2] ?? 'air'),
      blocks: !!fillerBlock(bot),
      canDig: agent.canDig,
      protectedAbove: block !== undefined && agent.protectedAreas.isProtected(feet.offset(0, block, 0)),
      oxygen: oxygen(bot),
      intoWater: cfg.intoWater,
      intoWaterAir: cfg.intoWaterAir
    })
    const said = `climb_out at ${fmtPos(feet)}: ${step.act}${'why' in step ? ` (${step.why})` : ''}`
    if (said !== last) { log.debug(said); last = said }
    if (step.act === 'done') return ok(`out in the open at ${fmtPos(bot.entity.position)} (rose ${Math.floor(bot.entity.position.y) - startY} blocks)`)
    if (step.act === 'fail') return fail(step.why)
    if (step.act === 'swim') {
      if (await swimOut(ctx)) { fails = 0; continue }
      if (++fails > 3) return fail(`couldn't get out of the water, at ${fmtPos(bot.entity.position)}`)
      continue
    }
    if (step.act === 'dig') {
      const b = bot.blockAt(feet.offset(0, step.dy, 0))
      if (b && b.boundingBox === 'block') {
        if (step.intoWater) log.info(`climb_out: digging into the water above at ${fmtPos(b.position)}, then swimming up`)
        const tool = (bot.pathfinder as any).bestHarvestTool?.(b)
        if (tool) await bot.equip(tool, 'hand').catch(() => {})
        try { await digBlock(bot, b, signal) } catch (e) { checkAborted(signal); if (e instanceof DigRefusedError) return fail(e.message); if (++fails > 6) return fail(`couldn't dig the way up at ${fmtPos(b.position)}: ${(e as Error).message}`) }
        await sleep(300, signal)
      }
      continue
    }
    if (step.act === 'pillar') {
      const r = await (pillar as any).run(ctx, { height: 1 }).catch(() => null)
      if (r?.ok) { fails = 0; continue }
    }
    // no blocks, lava or water above, or the pillar failed: carve one stair step up into a wall
    if (await stairStep(ctx) || (cfg.intoWater && oxygen(bot) >= cfg.intoWaterAir && await stairStep(ctx, true))) { fails = 0; continue }
    if (++fails > 6) return fail(`couldn't climb further (${'why' in step ? step.why : 'the pillar failed'}, and no wall I can carve steps into), at ${fmtPos(bot.entity.position)}`)
    await sleep(400, signal)
  }
  return fail(`rose ${maxBlocks} blocks and still no open sky, at ${fmtPos(bot.entity.position)}`)
}

/** Thrown by escapeBox at night: the bot is sealed in a pit and stays there until morning. */
export class ShelteredError extends Error {
  constructor () { super('sheltered in a sealed pit, staying until morning') }
}

/** Storage key of the bunker it dug (unstickPlan.BunkerMark). */
export const BUNKER_KEY = 'bunker.at'

/** The hole it is in right now and what to do about it (unstickPlan.pitSituation); null without a world to read. */
export function pitHere (bot: Bot, agent: ActionContext['agent']): PitSituation | null {
  try {
    const mark = agent.storage?.get<BunkerMark>(BUNKER_KEY)
    const here = inBunker(bot.entity.position, mark, Date.now())
    if (mark && !here && bot.entity.position.y >= mark.y - 0.2) agent.storage.delete(BUNKER_KEY)
    return pitSituation({ sides: sidesAt(bot), column: columnAt(bot, 6), night: isNight(bot), inBunker: here })
  } catch { return null } // not spawned yet, a test double
}

/**
 * Climbs out first when in a hole it may not walk out of (unstickPlan.pitSituation: a sealed box
 * by day, a flooded shaft, a pit with walls at the head, its own bunker by day); at night a sealed
 * box is where it stays (throws ShelteredError). An interrupted bunker leaves the bot in a shaft
 * the pathfinder never gets out of. Returns null when not in one, else { ok, note }.
 */
export async function escapeBox (ctx: ActionContext): Promise<{ ok: boolean, note: string } | null> {
  const { bot, agent } = ctx
  const pit = pitHere(bot, agent)
  if (!pit || pit.act === 'none') return null
  if (pit.act === 'stay') throw new ShelteredError()
  agent.log.info(`${pit.why} at ${fmtPos(bot.entity.position)}: climbing out first`)
  const r = await climbOutNow(ctx, 16).catch((e: Error) => { checkAborted(ctx.signal); return fail(e.message) })
  if (r.ok) { agent.storage?.delete(BUNKER_KEY); return { ok: true, note: `climbed out first (${pit.why}: ${r.message})` } }
  return { ok: false, note: `${pit.why} and couldn't climb out: ${r.message}` }
}

const isNight = (bot: Bot) => { const t = bot.time.timeOfDay; return t >= 12_500 && t <= 23_500 }

const bunker = defineAction({
  name: 'bunker',
  capabilities: ['dig', 'place'],
  description: 'Hide from phantoms and other mobs: dig straight down 3 blocks, seal the hole above with a dug ' +
    'block, wait until morning (or until no hostiles are near), then climb out. Needs digging; not in protected areas.',
  params: z.object({
    depth: z.number().int().min(2).max(4).default(3),
    maxMinutes: z.number().min(0.5).max(15).default(8).describe('give up waiting after this long'),
    untilDay: z.boolean().default(true).describe('stay until morning instead of until mobs leave')
  }),
  longRunning: true,
  async run (ctx, { depth, maxMinutes, untilDay }) {
    const { bot, agent, signal, log } = ctx
    if (!agent.canDig) return fail('digging is disabled for this bot')
    if (agent.protectedAreas.isProtected(bot.entity.position)) return fail("can't dig in here (protected area); move away first")
    const start = bot.entity.position.floored()
    const roof = roofAbove(bot, 12)
    if (roof !== null) return fail(`already under cover (a block ${roof - start.y} above me); use climb_out to get to the surface`)
    // Only worth it if we'll be able to seal the top: we carry a block, or the ground drops one
    // by hand (dirt, sand...). Stone without a pickaxe drops nothing.
    const top = bot.blockAt(start.offset(0, -1, 0))
    const handDrops = /^(dirt|grass_block|coarse_dirt|rooted_dirt|mud|clay|sand|red_sand|snow_block|podzol|mycelium)$/.test(top?.name ?? '')
    const pickaxe = bot.inventory.items().some(i => /_pickaxe$/.test(i.name))
    if (!fillerBlock(bot) && !handDrops && !pickaxe) return fail(`no block to seal a shelter with and the ground here (${top?.name ?? 'unknown'}) won't give me one`)
    // Not where water can run into the opening above the lid: Pax's bunker by a pond on 29 Nov 2026
    // flooded over the seal and it sat in the shaft for four hours.
    const opening = [start, ...SIDES.map(([dx, dz]) => start.offset(dx, 0, dz)), ...SIDES.map(([dx, dz]) => start.offset(dx, -1, dz))]
    const wetBy = opening.find(q => /water|lava/.test(bot.blockAt(q)?.name ?? ''))
    if (wetBy) return fail(`${bot.blockAt(wetBy)?.name} next to this spot at ${fmtPos(wetBy)}; it would flood a shelter here`)
    // Dig down under our feet, but never into liquid, air pockets or bedrock.
    let dug = 0
    for (let i = 1; i <= depth; i++) {
      checkAborted(signal)
      const feet = bot.entity.position.floored()
      const below = bot.blockAt(feet.offset(0, -1, 0))
      const under = bot.blockAt(feet.offset(0, -2, 0))
      if (!below || below.boundingBox !== 'block' || below.name === 'bedrock' || below.hardness === null || below.hardness < 0) break
      if (!under || under.boundingBox !== 'block' || /water|lava/.test(under.name)) break // don't open into a cave or liquid
      // nor beside water or ice: Pax's bunker by the frozen farm pond flooded and it drowned in it later
      const flood = floodsIfDug(SIDES.map(([dx, dz]) => bot.blockAt(below.position.offset(dx, 0, dz))?.name))
      if (flood) { log.debug(`bunker: stopped digging at ${fmtPos(below.position)}, ${flood}`); break }
      try {
        const tool = (bot.pathfinder as any).bestHarvestTool?.(below)
        if (tool) await bot.equip(tool, 'hand').catch(() => {})
        await digBlock(bot, below, signal)
      } catch (e) {
        checkAborted(signal)
        if (e instanceof DigRefusedError) { agent.markProtected(below.position); return fail(e.message) }
        break
      }
      await sleep(500, signal) // fall into the hole
      dug++
    }
    if (dug < 2) return fail('ground here is too thin or unsafe to dig a shelter')
    await sleep(900, signal) // let the dug blocks drop into our inventory
    // Seal the opening: the block at the original feet level, two above our head is open sky.
    const feet = bot.entity.position.floored()
    const cover = feet.offset(0, 2, 0)
    const filler = fillerBlock(bot)
    if (!filler) return fail('dug in but have no block to seal the hole with')
    try { await placeAt(bot, filler, cover, signal) } catch (e) { checkAborted(signal); log.debug('seal failed', { error: (e as Error).message }) }
    const sealed = bot.blockAt(cover)?.boundingBox === 'block'
    log.info(`bunkered ${dug} deep${sealed ? ', sealed' : ', NOT sealed'}`, { at: fmtPos(start) })
    // remembered so travel knows it is in its own bunker (and climbs out first by day) after a restart or an interruption
    agent.storage?.set(BUNKER_KEY, { x: start.x, y: start.y, z: start.z, at: Date.now() } satisfies BunkerMark)
    // Wait it out.
    const until = Date.now() + maxMinutes * 60_000
    while (Date.now() < until) {
      checkAborted(signal)
      const night = isNight(bot)
      const threat = bot.nearestEntity(e => (e.type === 'hostile' || e.name === 'phantom') && e.position.distanceTo(bot.entity.position) < 24)
      if (untilDay ? !night : !threat) break
      await sleep(3000, signal)
    }
    // Climb out: climbOutNow breaks the seal (into water above it too, then swims up) and pillars
    // or carves steps. Run inline (agent.act from inside an action would preempt this very action),
    // then check we're really back at the surface; if not, dig a staircase up.
    const outside = () => bot.entity.position.y >= start.y - 0.2
    let how = 'climbed back out'
    if (!outside()) await (climbOut as any).run(ctx, { maxBlocks: dug + 8 }).catch(() => null)
    if (!outside()) {
      try { await goto(bot, new goals.GoalNear(start.x, start.y, start.z, 1), signal); how = 'dug a staircase out' } catch (e) { checkAborted(signal) }
    }
    const out = { ok: outside() }
    if (out.ok) agent.storage?.delete(BUNKER_KEY)
    return ok(`sheltered ${dug} blocks down${sealed ? ' (sealed)' : ''} and ${out.ok ? how : `am still in the hole at ${fmtPos(bot.entity.position)} (couldn't climb out)`}`)
  }
})

/** In a hole, a shaft or water, or walled in so it can't step out: where the stuck watchdog may climb and dig. */
export function confinedHere (bot: Bot, agent: ActionContext['agent']): boolean {
  try {
    const pit = pitHere(bot, agent)
    if (pit && pit.act !== 'none') return true
    const col = columnAt(bot, 3)
    if (col[0] === 'water' || col[1] === 'water') return true
    return !canStepOut(sideViews(bot), col[2] ?? 'air')
  } catch { return false }
}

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

/** Tunnels up to 4 blocks out sideways in the most open direction (unstickPlan.openSide), then climbs if it still can't step out. */
async function digOut (ctx: ActionContext): Promise<ActionResult> {
  const { bot, agent, signal } = ctx
  if (!agent.canDig) return fail('digging is disabled for this bot')
  const p = bot.entity.position.floored()
  const rays = SIDES.map(([dx, dz]) => [1, 2, 3, 4].map(d => ({ feet: cellAt(bot, p.offset(dx * d, 0, dz * d)), head: cellAt(bot, p.offset(dx * d, 1, dz * d)) })))
  const side = openSide(rays)
  if (side === null) return fail('liquid on every side')
  const [dx, dz] = SIDES[side]!
  let went = 0
  for (let d = 1; d <= 4; d++) {
    checkAborted(signal)
    const cells = [p.offset(dx * d, 0, dz * d), p.offset(dx * d, 1, dz * d)]
    if (cells.some(q => agent.protectedAreas.isProtected(q))) break
    if (cells.some(q => [q, q.offset(0, 1, 0), ...SIDES.map(([sx, sz]) => q.offset(sx, 0, sz))].some(n => cellAt(bot, n) === 'lava'))) break
    for (const q of cells) {
      const b = bot.blockAt(q)
      if (!b || b.boundingBox !== 'block') continue
      if (b.hardness === null || b.hardness < 0) return went ? ok(`dug ${went} blocks out`) : fail(`${b.name} in the way`)
      const tool = (bot.pathfinder as any).bestHarvestTool?.(b)
      if (tool) await bot.equip(tool, 'hand').catch(() => {})
      try { await digBlock(bot, b, signal) } catch (e) { checkAborted(signal); return went ? ok(`dug ${went} blocks out`) : fail((e as Error).message) }
    }
    await bot.lookAt(cells[1]!.offset(0.5, 0.5, 0.5), true)
    bot.setControlState('forward', true)
    const until = Date.now() + 1500
    while (Date.now() < until && bot.entity.position.floored().distanceTo(cells[0]!) > 0.5) await sleep(50, signal)
    bot.setControlState('forward', false)
    went++
    if (canStepOut(sideViews(bot), cellAt(bot, bot.entity.position.floored().offset(0, 2, 0)))) break
  }
  if (!canStepOut(sideViews(bot), cellAt(bot, bot.entity.position.floored().offset(0, 2, 0))) || roofAbove(bot) !== null) {
    const r = await climbOutNow(ctx, 32)
    return r.ok ? ok(`dug ${went} out, then ${r.message}`) : fail(`dug ${went} out, then: ${r.message}`)
  }
  return ok(`dug ${went} blocks out to ${fmtPos(bot.entity.position)}`)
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
        return ok(`walked to ${fmtPos(bot.entity.position)}`)
      } catch (e) { checkAborted(signal); break }
    }
  }
  return fail('found nowhere close to walk to')
}

const unstick = defineAction({
  name: 'unstick',
  capabilities: ['move'],
  description: 'Get unstuck after staying in one spot while everything fails (used by the stuck watchdog): get_down from a tree top or perch, climb_out to the sky, dig_out sideways in the most open direction, swim_up out of water, walk a short random distance, or report to the owner.',
  params: z.object({
    step: z.enum(['get_down', 'climb_out', 'dig_out', 'swim_up', 'walk', 'report']).describe('which way to try'),
    why: z.string().max(300).optional().describe('what it is stuck on, for the report')
  }),
  internal: true,
  async run (ctx, { step, why }) {
    const { bot, agent } = ctx
    climbingBots.add(bot)
    try {
      switch (step) {
        case 'get_down': return isElevated(bot, agent) ? await getDown(ctx) : fail('not up anywhere')
        case 'climb_out': return agent.canDig ? await climbOutNow(ctx, 96) : fail('digging is disabled for this bot')
        case 'dig_out': return await digOut(ctx)
        case 'swim_up': {
          if (columnAt(bot, 2).every(c => c !== 'water')) return fail('not in water')
          return await swimOut(ctx) ? ok(`out of the water at ${fmtPos(bot.entity.position)}`) : fail('couldn\'t get out of the water')
        }
        case 'walk': return await shortWalk(ctx)
        case 'report': {
          const text = `I'm stuck at ${fmtPos(bot.entity.position)}${why ? ` (${why})` : ''} and couldn't get out on my own; a hand would help.`
          const owner = agent.owners.find(o => (bot.players as Record<string, unknown> | undefined)?.[o])
          if (owner) agent.whisper(owner, text)
          else agent.log.info(`stuck report (no owner online): ${text}`)
          return ok(owner ? `told ${owner}` : 'no owner online, logged it')
        }
      }
    } finally {
      climbingBots.delete(bot)
    }
  }
})

export const survival = () => defineSkill({
  name: 'survival',
  description: 'Eating, sleeping, emergency pillars, getting air and getting down from heights.',
  actions: [eat, sleepInBed, wake, pillar, climbOut, bunker, air, leaveHazard, unstick, getDownAction],
  // the pathfinder's drop limit follows health, hurting drops cost, the spawn square is no-break (descend.ts)
  setup: (agent, bot, scope) => installDescend(agent, bot as Bot, scope),
  observe: (_agent, bot) => ({ hasFood: !!bestFood(bot), sleeping: bot.isSleeping })
})
