// Mineflayer glue for the safety planner (safetyPlan.ts): reads the situation off the bot, asks
// the planner, and the `shelter` action that closes the bot in by whatever works where it is.
// Callers: stay_safe (behaviors/safety.ts), the reflexes' fight-or-flee, escape.ts's route choice,
// retreatCheck (leave a fight), defend's eat-first, keep_fed's danger sense, the creeper watch.
import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import type { Agent, ActionContext } from '../core/index.ts'
import { defineAction, ok, fail, z, fmtPos, goals, goto, sleep, checkAborted, timeFrozen } from '../core/index.ts'
import { safetyPlan, encloseOrder, burningSeconds, safetySettings, exitPoint, toDawnS, runRoom, newSafetyProgress, noteSafetyRun, ineffectiveOptions, threatNames, type SafetySituation, type SafetyDecision, type SafetyOption, type SafetySettings, type SafetyProgress } from './safetyPlan.ts'
import { homeThroughThreats } from './retreatPlan.ts'
import { threatsAround, defenceOf, difficultyOf, bestCarriedWeapon, retreatOf } from './retreat.ts'
import { recoverStep } from './retreatPlan.ts'
import { fillerBlock, bestFood, roofAbove, shelteredHere, sealHere, sealSpotNear } from './survival.ts'
import { getHome, homeOffset, sameDimension, findStandable, dryLandOffsets } from './navigation.ts'
import { creeperFuseLit, fightTarget, eatNow, fightFood, eyeReach } from './fight.ts'
import { creeperSettingsOf, nearBase, litFor } from './creeper.ts'
import { escorting } from './bodyguard.ts'
import { pillarRefusalHere, wearOf } from './hazard.ts'
import { burning } from './clutch.ts'
import { placeAt, digBlock, isPlaceFace } from './world.ts'
import { feetCell, centreInCell } from './localMove.ts'
import { runInline, sprintAway } from './escape.ts'
import { hasRanged, weaponFlags } from './weapons.ts'

export function safetyOf (agent: Agent): SafetySettings {
  return safetySettings((agent.settings as { safety?: unknown }).safety)
}

const agents = new WeakMap<Bot, Agent>()
/** Remembers which agent drives a bot, for code that only has the bot (the fight loop). */
export function registerAgent (bot: Bot, agent: Agent): void { agents.set(bot, agent) }
export function agentFor (bot: Bot): Agent | undefined { return agents.get(bot) }

/** A fully drawn bow (or a crossbow): about 6 damage a shot, one shot every 1.2 s with aiming. */
const BOW = { damage: 6, cooldownMs: 1200 }

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
const solid = (bot: Bot, p: any) => bot.blockAt(p)?.boundingBox === 'block'

/** Free blocks above the head, up to `max`. */
export function freeAbove (bot: Bot, max = 4): number {
  const p = bot.entity.position.floored()
  for (let dy = 2; dy < 2 + max; dy++) if (bot.blockAt(p.offset(0, dy, 0))?.boundingBox !== 'empty') return dy - 2
  return max
}

/**
 * The cells to fill to wall the bot in around `at` (the cell its feet are in, feetCell: on a path
 * block or farmland that is the layer above), in an order each can be placed in
 * (safetyPlan.encloseOrder), and the ones with nothing to place against.
 */
function encloseCells (bot: Bot, at: Vec3 = feetCell(bot)): { order: Vec3[], stuck: Vec3[] } {
  const cells: Vec3[] = []
  for (const dy of [0, 1]) for (const [dx, dz] of SIDES) if (!solid(bot, at.offset(dx, dy, dz))) cells.push(at.offset(dx, dy, dz))
  if (!solid(bot, at.offset(0, 2, 0))) cells.push(at.offset(0, 2, 0))
  const own = (c: { x: number, y: number, z: number }) => c.x === at.x && c.z === at.z && (c.y === at.y || c.y === at.y + 1)
  const p = new Vec3(0, 0, 0)
  return encloseOrder(cells, c => !own(c) && isPlaceFace(bot.blockAt(p.set(c.x, c.y, c.z))))
}

/** The nearest dry, diggable spot to walk to (off ice or out of water), null when none within `max`. */
export function findLand (bot: Bot, max = 48): { x: number, y: number, z: number, dist: number } | null {
  const p = bot.entity.position
  for (const [dx, dz] of dryLandOffsets(max)) {
    const spot = findStandable(bot, Math.floor(p.x) + dx, Math.floor(p.y), Math.floor(p.z) + dz, 6)
    if (!spot) continue
    const floor = bot.blockAt(p.floored().offset(dx, spot.y - 1 - Math.floor(p.y), dz))?.name ?? ''
    const feet = bot.blockAt(p.floored().offset(dx, spot.y - Math.floor(p.y), dz))?.name ?? ''
    if (/water|ice|lava/.test(floor) || /water/.test(feet)) continue
    return { x: spot.x, y: spot.y, z: spot.z, dist: Math.hypot(dx, dz) }
  }
  return null
}

const landSeen = new WeakMap<Bot, { at: number, key: string, land: ReturnType<typeof findLand> }>()
/** findLand, cached 5 s per block it stands on (a lake search reads a lot of blocks). */
function landNear (bot: Bot): ReturnType<typeof findLand> {
  const key = bot.entity.position.floored().toString()
  const c = landSeen.get(bot)
  if (c && c.key === key && Date.now() - c.at < 5000) return c.land
  const land = findLand(bot)
  landSeen.set(bot, { at: Date.now(), key, land })
  return land
}

const bedSeen = new WeakMap<Bot, { at: number, dist: number | null }>()
function bedDist (bot: Bot): number | null {
  const c = bedSeen.get(bot)
  if (c && Date.now() - c.at < 10_000) return c.dist
  let dist: number | null = null
  try {
    const b = bot.findBlock({ matching: (x: any) => bot.isABed(x), maxDistance: 24 })
    dist = b ? b.position.distanceTo(bot.entity.position) : null
  } catch {}
  bedSeen.set(bot, { at: Date.now(), dist })
  return dist
}

export interface SituationOpts {
  current?: SafetyOption | null
  allow?: SafetySituation['allow']
  homeRange?: number
  shelterFails?: number
  shelterFailed?: SafetySituation['shelterFailed']
  homeBlocked?: boolean
}

/** Light where it stands, 0-15: block light, or sky light less what the night takes off (11 at midnight). */
export function lightHere (bot: Bot, night: boolean): number {
  const b = bot.blockAt(bot.entity.position.floored()) as { light?: number, skyLight?: number } | null
  const block = typeof b?.light === 'number' ? b.light : 15
  const sky = typeof b?.skyLight === 'number' ? b.skyLight : 15
  return Math.max(block, sky - (night ? 11 : 0))
}

const sealedSince = new WeakMap<Bot, number>()
/** Seconds sealed in so far (0 when not sealed). */
function sealedFor (bot: Bot, sealed: boolean): number {
  if (!sealed) { sealedSince.delete(bot); return 0 }
  const since = sealedSince.get(bot) ?? Date.now()
  sealedSince.set(bot, since)
  return (Date.now() - since) / 1000
}

/** What the planner looks at, read off the world. */
export function readSituation (bot: Bot, agent: Agent, o: SituationOpts = {}): SafetySituation {
  registerAgent(bot, agent)
  const me = bot.entity.position
  const feet = me.floored()
  const items = bot.inventory.items()
  const filler = fillerBlock(bot)
  const blocks = filler ? items.filter(i => i.name === filler).reduce((n, i) => n + i.count, 0) : 0
  const raw = threatsAround(bot, 24)
  const threats = raw.map(t => {
    const e = bot.entities[t.id] as any
    const md = e?.metadata as unknown[] | undefined
    const lit = t.name === 'creeper' && e ? creeperFuseLit(e) : false
    return {
      name: t.name, dist: t.dist, los: t.los, reachable: t.reachable, lit, litMs: lit ? litFor(bot, e) : 0,
      baby: md?.[16] === true, inWater: bot.blockAt(t.pos as any)?.name === 'water', health: typeof md?.[9] === 'number' ? md[9] as number : null
    }
  })
  const home = getHome(agent)
  const homeHere = home && sameDimension(bot, home) ? home : null
  const rel = (p: { x: number, z: number }) => ({ x: p.x - me.x, z: p.z - me.z })
  const homeDist = homeHere ? homeOffset(me, homeHere) : null
  const floor = bot.blockAt(feet.offset(0, -1, 0))
  const feetName = bot.blockAt(feet)?.name ?? ''
  const t = bot.time?.timeOfDay ?? 6000
  const dawn = toDawnS(t)
  const frozen = timeFrozen(agent)
  const protectedHere = !!agent.protectedAreas?.isProtected(me)
  const onIce = /ice/.test(floor?.name ?? '')
  const inWater = /water/.test(feetName)
  const s = safetyOf(agent)
  // at a frozen night it is sealed in all the same (shelteredHere leaves such nights out for travel)
  const sealed = shelteredHere(bot, frozen, agent) || agent.currentAction?.name === 'bunker'
  // can a dug shelter be sealed here (sealPlan.ts: snow layers, snow without a shovel, powder snow
  // under the surface, a spot that failed); else the nearest ground that can, when it matters
  const canDig = !!agent.canDig && !!agent.getAction?.('bunker')
  const seal = canDig ? sealHere(bot) : null
  const roofed = roofAbove(bot, 12) !== null
  const diggable = !!floor && !onIce && !!seal?.ok
  const digSpot = canDig && !onIce && !inWater && !(diggable && !roofed) && (dawn > 0 || raw.length > 0) ? sealSpotNear(bot, agent)?.dist ?? null : null
  return {
    health: bot.health,
    food: bot.food,
    defence: defenceOf(bot),
    weapon: bestCarriedWeapon(items.map(i => i.name)),
    bow: weaponFlags(agent).ranged && hasRanged(bot) ? BOW : null,
    hasFood: !!bestFood(bot),
    blocks,
    difficulty: difficultyOf(bot),
    night: dawn > 0,
    toDawnS: dawn,
    frozen,
    sealedS: sealedFor(bot, sealed),
    // a cave by day, or unlit ground at a night that does not end (a lit enclosure is lit); not its
    // own sealed cell (dark, but nothing spawns in a closed 1x2 space)
    dark: (dawn === 0 || frozen) && lightHere(bot, dawn > 0) < 8 && !shelteredHere(bot, true),
    home: homeHere && homeDist !== null ? { dist: homeDist, throughThreats: homeThroughThreats(rel(homeHere), raw.filter(x => x.dist <= 12).map(x => rel(x.pos))) } : null,
    atHome: homeDist !== null && homeDist <= (o.homeRange ?? 8),
    bed: agent.getAction?.('sleep') && dawn > 0 ? (d => d === null ? null : { dist: d })(bedDist(bot)) : null,
    threats,
    roofed,
    sealed,
    onIce,
    inWater,
    diggable,
    digS: diggable ? seal!.digS : undefined,
    digSpot,
    ...(e => ({ encloseBlocks: e.order.length + e.stuck.length, encloseStuck: e.stuck.length }))(encloseCells(bot)),
    protectedHere,
    exitDist: protectedHere ? exitPoint(me, homeHere, p => !!agent.protectedAreas?.isProtected({ x: p.x, y: me.y, z: p.z }), { maxDist: s.maxExitWalk, margin: 6 })?.dist ?? null : null,
    landDist: onIce || inWater ? landNear(bot)?.dist ?? null : null,
    runRoom: runRoomHere(bot, raw),
    canDig,
    canPlace: agent.settings.canPlace !== false,
    headroom: freeAbove(bot),
    hazard: pillarRefusalHere(bot),
    burningS: burningSeconds({ burning: burning(bot), inLava: feetName === 'lava', inWater, fireResistance: wearOf(bot).fireResistance }),
    escorting: !!escorting(agent),
    nearBase: nearBase(bot, agent, creeperSettingsOf(agent)),
    shelterFails: o.shelterFails,
    shelterFailed: o.shelterFailed,
    homeBlocked: o.homeBlocked,
    current: o.current,
    ineffective: ineffectiveOptions(progressOf(bot), Date.now()),
    allow: { go_home: !!agent.getAction?.('go_home'), shelter: !!agent.getAction?.('shelter'), cover: !!agent.getAction?.('ranged_defense'), ...o.allow }
  }
}

/** Open ground to run on away from the melee mobs within 16 (null with none). */
function runRoomHere (bot: Bot, raw: ReturnType<typeof threatsAround>): number | null {
  const melee = raw.filter(t => !t.ranged && !t.flying && t.dist <= 16)
  if (!melee.length) return null
  const me = bot.entity.position
  const away = { x: me.x - melee.reduce((a, t) => a + t.pos.x, 0) / melee.length, z: me.z - melee.reduce((a, t) => a + t.pos.z, 0) / melee.length }
  const p = new Vec3(0, 0, 0)
  return runRoom(me, away, (x, y, z) => {
    const b = bot.blockAt(p.set(x, y, z))
    if (!b) return 'solid'
    if (/water|lava/.test(b.name)) return 'liquid'
    return b.boundingBox === 'block' ? 'solid' : 'free'
  })
}

const cache = new WeakMap<Bot, { at: number, key: string, d: SafetyDecision }>()

/** The planner's decision now (cached for 250 ms per bot and set of options). */
export function safetyNow (bot: Bot, agent: Agent, o: SituationOpts = {}): SafetyDecision {
  const key = JSON.stringify(o)
  const c = cache.get(bot)
  if (c && c.key === key && Date.now() - c.at < 250) return c.d
  const d = safetyPlan(readSituation(bot, agent, o), safetyOf(agent))
  cache.set(bot, { at: Date.now(), key, d })
  return d
}

const progress = new WeakMap<Bot, SafetyProgress>()
const progressOf = (bot: Bot): SafetyProgress => progress.get(bot) ?? newSafetyProgress()

/**
 * A safety option finished (stay_safe's pick, a reflex's): noted for the no-progress guard
 * (safetyPlan.noteSafetyRun), which makes the planner pass over an option that keeps finishing
 * with nothing changed. Returns true when this run made the option count as not working.
 */
export function noteSafetyOutcome (bot: Bot, agent: Agent, option: SafetyOption): boolean {
  if (!bot.entity) return false
  const before = progressOf(bot)
  const p = bot.entity.position
  const now = Date.now()
  const next = noteSafetyRun(before, { option, at: now, pos: { x: p.x, y: p.y, z: p.z }, threats: threatNames(threatsAround(bot, 24)), health: bot.health }, safetyOf(agent))
  progress.set(bot, next)
  cache.delete(bot)
  return (next.until[option] ?? 0) > now && next.until[option] !== before.until[option]
}

/** Options that mean getting away from the fight (escape.ts runs them). */
export const ESCAPES = new Set<SafetyOption>(['flee', 'shelter', 'go_home'])

/**
 * Waits in a shelter until morning (untilDay) or until no hostile is within 24 blocks, or
 * maxMinutes. With the clock stopped there is no morning: it waits for the mobs to leave, at most
 * safety.frozenHoldMinutes.
 */
async function waitItOut (bot: Bot, agent: Agent, signal: AbortSignal, untilDay: boolean, maxMinutes: number): Promise<void> {
  const t0 = Date.now()
  const until = t0 + maxMinutes * 60_000
  while (Date.now() < until) {
    checkAborted(signal)
    const frozen = timeFrozen(agent)
    if (frozen && Date.now() - t0 >= safetyOf(agent).frozenHoldMinutes * 60_000) return
    if (untilDay && !frozen ? toDawnS(bot.time.timeOfDay) === 0 : !threatsAround(bot, 24).length) return
    await sleep(3000, signal)
  }
}

/** Walls the bot in where it stands with carried blocks; true when every open side and the roof are filled. */
async function enclose (ctx: ActionContext): Promise<{ ok: boolean, note: string }> {
  const { bot, signal } = ctx
  // the body must sit inside its own column, or the server refuses the side blocks it pokes into
  await centreInCell(bot, signal)
  // one cell, kept: a walk or a knock mid-build must not move the walls it is counting
  const at = feetCell(bot)
  const { order, stuck } = encloseCells(bot, at)
  if (stuck.length) return { ok: false, note: `${stuck.length} of ${order.length + stuck.length} open sides have nothing to build against` }
  let placed = 0
  let why = ''
  for (const cell of order) {
    checkAborted(signal)
    const filler = fillerBlock(bot)
    if (!filler) { why = 'out of blocks'; break }
    try {
      // a snow layer of 2 or more can't be placed into (one layer is replaced): dig it away first
      const b = bot.blockAt(cell)
      if (b?.name === 'snow' && Number((b.getProperties?.() as { layers?: unknown } | undefined)?.layers ?? 1) > 1) await digBlock(bot, b, signal)
      await placeAt(bot, filler, cell, signal); placed++
    } catch (e) { checkAborted(signal); why ||= (e as Error).message }
    if (!sameCell(feetCell(bot), at)) { why = `pushed off its spot to ${fmtPos(bot.entity.position)}`; break }
  }
  const left = encloseCells(bot, at)
  const open = left.order.length + left.stuck.length
  return open === 0 ? { ok: true, note: `walled in with ${placed} blocks` } : { ok: false, note: `walled in ${placed} of ${order.length}, ${open} open${why ? ` (${why})` : ''}` }
}

const sameCell = (a: Vec3, b: Vec3) => a.x === b.x && a.y === b.y && a.z === b.z

/** A melee mob within 3 blocks: sprint off a few blocks first, or its hits knock the bot off its spot while it builds or digs. */
async function breakContact (bot: Bot, signal: AbortSignal): Promise<void> {
  if (!threatsAround(bot, 4).some(t => !t.ranged && !t.flying && t.dist <= 3)) return
  await sprintAway(bot, signal, 7, 2500)
  const settle = Date.now() + 400
  while (!bot.entity.onGround && Date.now() < settle) await sleep(50, signal)
}

/** On the pillar: hit what comes into reach (no strafing, no chasing), eat, until healed with no melee mob about, or `maxMs`. */
async function holdPillar (ctx: ActionContext, maxMs: number): Promise<void> {
  const { bot, agent, signal } = ctx
  const s = retreatOf(agent)
  const flags = { ...weaponFlags(agent), strafe: false, maxChase: 0.5 }
  const start = Date.now()
  while (Date.now() - start < maxMs) {
    checkAborted(signal)
    const near = threatsAround(bot, 6).map(t => bot.entities[t.id]).find(e => !!e && eyeReach(bot, e) <= 3)
    const step = recoverStep({ health: bot.health, food: bot.food, hasFood: !!fightFood(bot), mobInReach: false, elapsedMs: Date.now() - start, settings: s })
    if ((step === 'healed' || step === 'give_up') && !threatsAround(bot, 24).some(t => !t.ranged)) return
    if (near) await fightTarget(bot, near, signal, { maxMs: 1500, flags, tactical: false })
    else if (step === 'eat') await eatNow(bot, signal)
    else await sleep(250, signal)
  }
}

/** Walk somewhere first (out of protection, onto land). goto hands over to the local movement planner (localMove.ts) when the pathfinder fails or stalls. */
async function walkTo (ctx: ActionContext, x: number, y: number | null, z: number): Promise<boolean> {
  try {
    await goto(ctx.bot, y === null ? new goals.GoalNearXZ(x, z, 2) : new goals.GoalNear(x, y, z, 1), ctx.signal)
    return true
  } catch (e) { checkAborted(ctx.signal); return false }
}

export const shelterAction = defineAction({
  name: 'shelter',
  capabilities: ['move'],
  description: 'Close itself in until morning (or until the mobs leave) by whatever works where it is: walk out of a protected area and off ice or water first, ' +
    'sprint a few blocks off a mob in reach, then dig down and seal the hole, or wall itself in with carried blocks, or pillar up out of melee reach and fight from the top. ' +
    'Used by stay_safe and the escape routes.',
  params: z.object({
    method: z.enum(['auto', 'dig', 'enclose', 'pillar']).default('auto').describe('how; auto lets the safety planner pick'),
    untilDay: z.boolean().default(true).describe('stay until morning instead of until the mobs leave'),
    maxMinutes: z.number().min(0.5).max(15).default(15).describe('give up waiting after this long')
  }),
  longRunning: true,
  async run (ctx, p) {
    const { bot, agent, log } = ctx
    const notes: string[] = []
    if (agent.protectedAreas.isProtected(bot.entity.position)) {
      const home = getHome(agent)
      const me = bot.entity.position
      const out = exitPoint(me, home && sameDimension(bot, home) ? home : null, q => agent.protectedAreas.isProtected({ x: q.x, y: me.y, z: q.z }), { maxDist: safetyOf(agent).maxExitWalk, margin: 6 })
      if (!out) return fail('protected here and no way out close by')
      if (!await walkTo(ctx, out.x, null, out.z)) return fail(`couldn't walk out of the protected area to ${out.x} ${out.z}`)
      notes.push(`walked out of the protected area to ${fmtPos(bot.entity.position)}`)
    }
    let method = p.method
    if (method === 'auto') {
      // only the method: as at an ordinary night (a stopped clock would refuse shelter with no mobs)
      const d = safetyPlan({ ...readSituation(bot, agent), night: true, frozen: false, threats: [] }, safetyOf(agent))
      const s = d.scores.find(x => x.option === 'shelter')
      method = (s?.params.method as typeof method | undefined) ?? 'dig'
      if (s?.params.land) {
        const land = findLand(bot)
        if (!land) return fail('on ice or in water and no land close by')
        if (!await walkTo(ctx, land.x, land.y, land.z)) return fail(`couldn't get to land at ${land.x} ${land.y} ${land.z}`)
        notes.push(`got to land at ${fmtPos(bot.entity.position)}`)
      }
    }
    log.info(`shelter: ${method}${notes.length ? ` (${notes.join(', ')})` : ''}`)
    await breakContact(bot, ctx.signal)
    const pre = notes.length ? `${notes.join(', ')}; ` : ''
    if (method === 'dig') {
      const r = await runInline(ctx, 'bunker', { untilDay: p.untilDay, maxMinutes: p.maxMinutes })
      return r?.ok ? ok(pre + r.message) : fail(pre + (r?.message ?? 'no bunker action'))
    }
    if (method === 'pillar') {
      const r = await runInline(ctx, 'pillar', { height: retreatOf(agent).pillarHeight })
      if (!r?.ok) return fail(pre + (r?.message ?? 'no pillar action'))
      await holdPillar(ctx, Math.min(p.maxMinutes, 2) * 60_000)
      return ok(`${pre}${r.message}, held it at ${Math.ceil(bot.health)} health`)
    }
    const e = await enclose(ctx)
    if (!e.ok) return fail(pre + e.note)
    await waitItOut(bot, agent, ctx.signal, p.untilDay, p.maxMinutes)
    return ok(`${pre}${e.note} at ${fmtPos(bot.entity.position)}, waited it out`)
  }
})
