// Shared helpers for writing actions.
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import pf from 'mineflayer-pathfinder'
import { ActionAbortedError, checkAborted } from '../../core/action.ts'
import { fmtPos } from '../../core/format.ts'
import { activeTrip, TripTurnBackError } from '../../core/trip.ts'
import { getAir, type AirResult } from './air.ts'
import { afterAirBreak, newTravelWaterMemory, recentAirBreaksNear, recordTravelAirBreak, waterCostAfter, TRAVEL_WATER_DEFAULTS, type TravelWaterMemory, type TravelWaterSettings } from '../../skills/travelWaterPlan.ts'

export const { goals, Movements } = pf
export type Goal = InstanceType<typeof pf.goals.GoalBlock> | any

/** pathfinder.goto that stops when the signal aborts. */
async function gotoOnce (bot: Bot, goal: Goal, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new ActionAbortedError()
  let force: NodeJS.Timeout | undefined
  let onAbort = () => {}
  // pathfinder.stop() only settles goto() at the next path node. When the pathfinder is wedged
  // (a goal set but no movement, seen live) that never happens, so clear the goal after a grace.
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      bot.pathfinder.stop()
      force = setTimeout(() => {
        try { bot.pathfinder.setGoal(null) } catch {}
        reject(new ActionAbortedError())
      }, 2000)
    }
  })
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await Promise.race([bot.pathfinder.goto(goal), aborted])
  } catch (e) {
    if (signal.aborted) throw new ActionAbortedError()
    throw e
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (force) clearTimeout(force)
  }
  if (signal.aborted) throw new ActionAbortedError()
}

/** What the fallback did: got to the goal, moved the bot (worth another pathfinder try), or nothing. */
export type PathFailOutcome = 'reached' | 'moved' | 'no'
/** Runs when the pathfinder fails or stalls without moving the bot (skills/localMove.ts installs one). */
export type PathFailHandler = (goal: Goal, signal: AbortSignal, err: Error) => Promise<PathFailOutcome>

const pathFail = new WeakMap<object, PathFailHandler>()
const inFallback = new WeakSet<object>()

/** Sets the bot's pathfinder fallback; returns the function that removes it (only if still the same one). */
export function setPathFailHandler (bot: Bot, fn: PathFailHandler): () => void {
  pathFail.set(bot, fn)
  return () => { if (pathFail.get(bot) === fn) pathFail.delete(bot) }
}

/** Blocks the bot may move during a failed path and still count as not having moved. */
const STUCK_MOVE = 2

/**
 * After a pathfinder failure: when the bot hardly moved, the fallback (the local planner) gets a
 * go. Null when it doesn't apply (no fallback, already in one, the bot moved, a goal change).
 */
function posOf (bot: Bot): { x: number, y: number, z: number } | undefined {
  const p = bot.entity?.position
  return p ? { x: p.x, y: p.y, z: p.z } : undefined
}

async function fallback (bot: Bot, goal: Goal, signal: AbortSignal, err: unknown, from: { x: number, y: number, z: number } | undefined): Promise<PathFailOutcome | null> {
  const fn = pathFail.get(bot)
  const name = (err as Error)?.name
  if (!fn || inFallback.has(bot) || !from || !bot.entity || signal.aborted) return null
  if (name === 'GoalChanged' || name === 'PathStopped' || err instanceof ActionAbortedError) return null
  const p = bot.entity.position
  if (Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z) > STUCK_MOVE) return null
  inFallback.add(bot)
  try {
    return await fn(goal, signal, err as Error)
  } catch (e) {
    checkAborted(signal)
    return 'no'
  } finally {
    inFallback.delete(bot)
  }
}

/** A fixed point the goal heads for (GoalBlock, GoalNear, GoalXZ, GoalGetToBlock, GoalLookAtBlock), or null (follow, invert, composite). */
function fixedTarget (goal: Goal): { x: number, y?: number, z: number } | null {
  const g = goal as { x?: unknown, y?: unknown, z?: unknown, pos?: { x: number, y: number, z: number } }
  if (typeof g?.x === 'number' && typeof g.z === 'number') return { x: g.x, z: g.z, ...(typeof g.y === 'number' ? { y: g.y } : {}) }
  if (g?.pos && typeof g.pos.x === 'number') return { x: g.pos.x, y: g.pos.y, z: g.pos.z }
  return null
}

/** How long a walk may go without getting a block closer before the pathfinder is stopped and the local planner takes over. */
export const NO_PROGRESS_MS = 30_000

/** The pathfinder neither failed nor got closer for NO_PROGRESS_MS (seen live: 150 s wedged in a cliff face it had dug into). */
export class NoProgressError extends Error {
  override name = 'NoProgress'
}

/** gotoOnce with a watchdog: a walk to a fixed point that gets no closer for NO_PROGRESS_MS throws NoProgressError. */
async function gotoWatched (bot: Bot, goal: Goal, signal: AbortSignal): Promise<void> {
  const t = fixedTarget(goal)
  if (!t) return gotoOnce(bot, goal, signal)
  const dist = (): number => {
    const p = bot.entity?.position
    return p ? Math.hypot(p.x - t.x, t.y === undefined ? 0 : p.y - t.y, p.z - t.z) : Infinity
  }
  const ctl = new AbortController()
  let best = dist()
  let bestAt = Date.now()
  let stalled = false
  const watch = setInterval(() => {
    const d = dist()
    if (d < best - 1) { best = d; bestAt = Date.now() } else if (Date.now() - bestAt > NO_PROGRESS_MS) { stalled = true; ctl.abort() }
  }, 1000)
  try {
    await gotoOnce(bot, goal, AbortSignal.any([signal, ctl.signal]))
  } catch (e) {
    if (stalled && !signal.aborted) throw new NoProgressError(`no closer to the goal in ${NO_PROGRESS_MS / 1000} s, at ${fmtPos(bot.entity.position)}`)
    throw e
  } finally {
    clearInterval(watch)
  }
}

/**
 * pathfinder.goto that stops when the signal aborts. When the pathfinder finds no way and the bot
 * hasn't moved, or it gets no closer for NO_PROGRESS_MS wherever it wandered meanwhile, the local
 * planner (skills/localMove.ts, set with setPathFailHandler) tries, then the pathfinder gets one
 * more go from wherever that left the bot.
 */
export async function goto (bot: Bot, goal: Goal, signal: AbortSignal): Promise<void> {
  const from = posOf(bot)
  try {
    await gotoWatched(bot, goal, signal)
    // the pathfinder also "arrives" with an empty path when there is none (seen live: done in 5 ms, 80 blocks out)
    if (!short(bot, goal)) return
    const r = await fallback(bot, goal, signal, new Error('the path ended short of the goal'), from)
    if (r === 'moved') await gotoWatched(bot, goal, signal)
  } catch (e) {
    // stalled: counts as not having moved, from where it stalled
    const r = await fallback(bot, goal, signal, e, e instanceof NoProgressError ? posOf(bot) : from)
    if (r === 'reached') return
    if (r !== 'moved') throw e
    await gotoWatched(bot, goal, signal)
  }
}

/** Stopped without reaching a goal it can check (isEnd). */
function short (bot: Bot, goal: Goal): boolean {
  try {
    const p = bot.entity?.position
    return !!p && typeof goal?.isEnd === 'function' && !goal.isEnd({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
  } catch { return false }
}

/** goto with a time limit; throws "took too long" when it runs out. */
export async function gotoTimed (bot: Bot, goal: Goal, signal: AbortSignal, ms: number): Promise<void> {
  const ctl = new AbortController()
  const onAbort = () => ctl.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  const timer = setTimeout(() => ctl.abort(), ms)
  const from = posOf(bot)
  try {
    await goto(bot, goal, ctl.signal)
  } catch (e) {
    checkAborted(signal)
    if (ctl.signal.aborted) {
      // stalled the whole time without moving: the local planner, on the caller's signal
      const r = await fallback(bot, goal, signal, new Error('took too long to get there'), from)
      if (r === 'reached') return
      throw new Error('took too long to get there')
    }
    throw e
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/** Height of the open-sky ground (first solid block or water from the top) at x/z, if loaded. */
export function surfaceY (bot: Bot, x: number, z: number): number | null {
  const from = Math.min(319, Math.floor(bot.entity.position.y) + 64)
  for (let y = from; y > -64; y--) {
    const b = bot.blockAt(bot.entity.position.floored().set(Math.floor(x), y, Math.floor(z)))
    if (!b) return null
    if (b.name === 'water' || b.name === 'lava' || (b.boundingBox === 'block' && !b.name.endsWith('_leaves'))) return y + 1
  }
  return null
}

/** A solid roof within `range` blocks above the head (leaves and glass don't count). */
export function roofed (bot: Bot, range = 24): boolean {
  const p = bot.entity.position.floored()
  for (let dy = 2; dy <= range; dy++) {
    const b = bot.blockAt(p.offset(0, dy, 0))
    if (b && b.boundingBox === 'block' && !/leaves|glass/.test(b.name)) return true
  }
  return false
}

/**
 * One travel leg: aims at the ground surface (not just x/z, which lets a digging pathfinder tunnel
 * straight through the terrain), and stops if the route goes deep underground under a roof.
 */
async function surfaceLeg (bot: Bot, x: number, z: number, range: number, signal: AbortSignal, ms: number, startY: number): Promise<void> {
  const sy = surfaceY(bot, x, z)
  const goal = sy !== null ? new goals.GoalNear(x, sy, z, range) : new goals.GoalNearXZ(x, z, range)
  const ctl = new AbortController()
  const leg = AbortSignal.any([signal, ctl.signal])
  let under = false
  const watch = setInterval(() => {
    const y = bot.entity?.position.y ?? startY
    if (y < Math.min(startY, sy ?? startY) - 12 && roofed(bot, 32)) { under = true; ctl.abort() }
  }, 1000)
  try {
    await gotoTimed(bot, goal, leg, ms)
  } catch (e) {
    checkAborted(signal)
    if (!under) throw e
  } finally {
    clearInterval(watch)
  }
  if (under) throw new TravelUndergroundError(`the route went underground at ${fmtPos(bot.entity.position)}; stopped there`)
}

/** A travel leg went deep underground (caves, ravines): the caller should climb out or give up. */
export class TravelUndergroundError extends Error {}

/** travel kept sinking (lake beds) and had to surface travel.maxAirBreaks times: the caller should get to dry land, not try again from here. */
export class TravelUnderwaterError extends Error {}

/** settings.travel per bot (bound by the adapter) and where its trips recently ran out of air (skills/travelWaterPlan.ts). */
const travelBindings = new WeakMap<Bot, () => TravelWaterSettings>()
const travelMemory = new WeakMap<Bot, TravelWaterMemory>()

/** Where travel reads settings.travel from (the adapter binds it at connect). */
export function bindTravelSettings (bot: Bot, settings: () => TravelWaterSettings): void {
  travelBindings.set(bot, settings)
}

function travelWaterOf (bot: Bot): { s: TravelWaterSettings, mem: TravelWaterMemory } {
  let mem = travelMemory.get(bot)
  if (!mem) { mem = newTravelWaterMemory(); travelMemory.set(bot, mem) }
  return { s: travelBindings.get(bot)?.() ?? TRAVEL_WATER_DEFAULTS, mem }
}

export interface TravelOptions {
  /** Length of each leg in blocks (the pathfinder only plans through loaded chunks). Default 64. */
  stepBlocks?: number
  /** Give up on a leg after this long. Default 60 s. */
  stepTimeoutMs?: number
  /** Arrival tolerance (horizontal). Default 2. */
  range?: number
  onProgress? (info: { remaining: number, at: string }): void
  /** Walk, don't sprint: sprinting burns food about ten times faster (scouting for food on a low bar). */
  walk?: boolean
  /** Path around water where it can (water blocks cost much more): lake beds are where bots drown. */
  avoidWater?: boolean
}

/** Water cost while avoidWater is on (the default is 1 per block). */
const AVOID_WATER_COST = 12

/**
 * Walks to a far target in legs: each leg aims ~64 blocks closer, so the pathfinder only ever
 * plans through chunks that are loaded around the bot. Blocked legs try detours (angled
 * waypoints); after a few legs without progress it throws "stuck at ...". It only returns
 * when the bot actually stands at the target.
 */
export async function travel (bot: Bot, target: { x: number, y?: number, z: number }, signal: AbortSignal, opts: TravelOptions = {}): Promise<void> {
  // The pathfinder walks along lake beds and the bot sinks; bots drowned mid-trip on mc02. When
  // the air runs low the walk stops, the bot swims up, then carries on with water dearer
  // (travelSurfacing, settings.travel).
  const mv = (bot.pathfinder as unknown as { movements?: { allowSprinting: boolean, liquidCost: number } } | undefined)?.movements
  const saved = mv ? { sprint: mv.allowSprinting, liquid: mv.liquidCost } : null
  if (mv && opts.walk) mv.allowSprinting = false
  if (mv && opts.avoidWater) mv.liquidCost = Math.max(mv.liquidCost, AVOID_WATER_COST)
  // On a trip (core/trip.ts) the budget can say turn back at any moment: the walk stops mid-leg
  // and throws TripTurnBackError, unless it is the walk home after turning back.
  const trip = activeTrip(bot)
  const budgeted = trip && !trip.returning ? trip : null
  if (budgeted?.turnBack) throw new TripTurnBackError(budgeted.turnBack)
  try {
    return await travelSurfacing(bot, target, budgeted ? AbortSignal.any([signal, budgeted.signal]) : signal, opts, mv)
  } catch (e) {
    if (!signal.aborted && budgeted?.turnBack && !budgeted.returning) throw new TripTurnBackError(budgeted.turnBack)
    throw e
  } finally {
    if (mv && saved) { if (opts.walk) mv.allowSprinting = saved.sprint; mv.liquidCost = saved.liquid }
  }
}

/**
 * travelLegs with an eye on the air. Every air break makes water dearer for the rest of the trip
 * (the next legs go round the lake where they can), is remembered by place (a trip starting near
 * recent ones starts with water that dear), and after travel.maxAirBreaks it gives up
 * (skills/travelWaterPlan.ts).
 */
async function travelSurfacing (bot: Bot, target: { x: number, y?: number, z: number }, signal: AbortSignal, opts: TravelOptions, mv: { liquidCost: number } | undefined): Promise<void> {
  const { s, mem } = travelWaterOf(bot)
  const base = mv?.liquidCost ?? 1
  const recent = recentAirBreaksNear(mem, bot.entity.position, Date.now(), s)
  if (mv && recent > 0) mv.liquidCost = waterCostAfter(base, recent, s)
  for (let breaks = 1; ; breaks++) {
    const air = new AbortController()
    let low = false
    const watch = setInterval(() => {
      if (((bot as { oxygenLevel?: number }).oxygenLevel ?? 20) < LOW_AIR) { low = true; air.abort() }
    }, 400)
    try {
      return await travelLegs(bot, target, AbortSignal.any([signal, air.signal]), opts)
    } catch (e) {
      if (signal.aborted || !low) throw e
    } finally {
      clearInterval(watch)
    }
    recordTravelAirBreak(mem, bot.entity.position, Date.now(), s)
    await swimUp(bot, signal)
    const next = afterAirBreak({ tripBreaks: breaks, recentBreaks: recent, base }, s)
    if (next.giveUp) throw new TravelUnderwaterError(`kept running out of air under water near ${fmtPos(bot.entity.position)}`)
    if (mv) mv.liquidCost = next.liquidCost
  }
}

/** Air (of 20) below which travel stops and swims up. */
const LOW_AIR = 12

/**
 * Gets air back: straight up when the water above is open, breaking ice or a roof above the
 * head, or swimming to the nearest opening (air.ts, planned by skills/airPlan.ts). It used to
 * jump straight up only, which does nothing under ice.
 */
export function swimUp (bot: Bot, signal: AbortSignal): Promise<AirResult> {
  return getAir(bot, signal, { maxMs: 20_000 })
}

async function travelLegs (bot: Bot, target: { x: number, y?: number, z: number }, signal: AbortSignal, opts: TravelOptions): Promise<void> {
  const step = opts.stepBlocks ?? 64
  const legMs = opts.stepTimeoutMs ?? 60_000
  const range = opts.range ?? 2
  const flat = () => Math.hypot(target.x - bot.entity.position.x, target.z - bot.entity.position.z)
  const ANGLES = [0, 30, -30, 60, -60, 90, -90]
  let stuckLegs = 0

  while (true) {
    checkAborted(signal)
    const remaining = flat()
    if (remaining <= step) {
      if (target.y === undefined) {
        try { await surfaceLeg(bot, target.x, target.z, range, signal, legMs, bot.entity.position.y) } catch (e) { checkAborted(signal); if (e instanceof TravelUndergroundError) throw e }
      } else {
        try { await gotoTimed(bot, new goals.GoalNear(target.x, target.y, target.z, range), signal, legMs) } catch (e) { checkAborted(signal) }
      }
      const d = flat()
      const dy = target.y === undefined ? 0 : Math.abs(target.y - bot.entity.position.y)
      if (d <= range + 1 && dy <= 3) return
      if (++stuckLegs >= 3) throw new Error(`couldn't reach the exact spot, stopped ${Math.round(d)} blocks away${dy > 3 ? ` and ${Math.round(dy)} ${target.y! > bot.entity.position.y ? 'below' : 'above'} it` : ''} at ${fmtPos(bot.entity.position)}`)
      continue
    }
    const pos = bot.entity.position
    const base = Math.atan2(target.z - pos.z, target.x - pos.x)
    let progressed = false
    for (const deg of ANGLES) {
      checkAborted(signal)
      const a = base + deg * Math.PI / 180
      const wx = pos.x + Math.cos(a) * step
      const wz = pos.z + Math.sin(a) * step
      try {
        await surfaceLeg(bot, wx, wz, 6, signal, legMs, pos.y)
      } catch (e) {
        checkAborted(signal)
        if (e instanceof TravelUndergroundError) throw e
      }
      if (flat() < remaining - 8) { progressed = true; break }
    }
    if (!progressed) {
      if (++stuckLegs >= 3) throw new Error(`stuck at ${fmtPos(bot.entity.position)}, ${Math.round(flat())} blocks left`)
    } else {
      stuckLegs = 0
      opts.onProgress?.({ remaining: Math.round(flat()), at: fmtPos(bot.entity.position) })
    }
  }
}

export interface ReachMoves {
  /** Blocks the pathfinder may place in total (bridges, pillars); 0 = none. */
  blocks: number
  dig: boolean
  /** Pillar straight up (1x1 towers). */
  tower: boolean
  /** Item names it may place, in order of preference. */
  scaffold: readonly string[]
  /** Positions it must not break or place at (protected areas, danger zones). */
  forbidden? (p: { x: number, y: number, z: number }): boolean
  /** Positions it must not step on (danger zones; walking through a protected area is fine). */
  avoidStep? (p: { x: number, y: number, z: number }): boolean
  /** Positions it must not break: digging there would open onto water or lava. */
  unsafeBreak? (p: { x: number, y: number, z: number }): boolean
}

/**
 * Lets the pathfinder bridge, pillar and dig a little more than usual, until the returned
 * function is called: scaffolding from `scaffold` (counted against `blocks`, never more than
 * carried), 1x1 towers when `tower`, digging when `dig`, with `forbidden` kept out of breaking
 * and placing and `avoidStep` out of the path. Everything it changes is put back by the restore function.
 */
export function reachMovements (bot: Bot, o: ReachMoves): () => void {
  const m = bot.pathfinder?.movements as any
  if (!m) return () => {}
  const saved = { scafoldingBlocks: m.scafoldingBlocks, allow1by1towers: m.allow1by1towers, canDig: m.canDig, placeCost: m.placeCost, count: m.countScaffoldingItems }
  const ids = o.scaffold.map(n => bot.registry.itemsByName[n]?.id).filter((x): x is number => x !== undefined)
  m.scafoldingBlocks = o.blocks > 0 ? ids : []
  m.allow1by1towers = o.tower && o.blocks > 0
  m.canDig = o.dig
  m.placeCost = 2
  const budget = o.blocks
  const carried = saved.count.bind(m)
  // the pathfinder plans with "remaining blocks" from this count: cap it at the budget
  m.countScaffoldingItems = () => Math.min(budget, carried())
  const no = (b: { position: { x: number, y: number, z: number } }) => (o.forbidden?.(b.position) ? Infinity : 0)
  const noStep = (b: { position: { x: number, y: number, z: number } }) => (o.avoidStep?.(b.position) ? Infinity : 0)
  const noBreak = (b: { position: { x: number, y: number, z: number } }) => (o.forbidden?.(b.position) || o.unsafeBreak?.(b.position) ? Infinity : 0)
  m.exclusionAreasBreak.push(noBreak)
  m.exclusionAreasPlace.push(no)
  m.exclusionAreasStep.push(noStep)
  return () => {
    m.scafoldingBlocks = saved.scafoldingBlocks
    m.allow1by1towers = saved.allow1by1towers
    m.canDig = saved.canDig
    m.placeCost = saved.placeCost
    if (saved.count === Object.getPrototypeOf(m).countScaffoldingItems) delete m.countScaffoldingItems
    else m.countScaffoldingItems = saved.count
    m.exclusionAreasBreak = m.exclusionAreasBreak.filter((f: unknown) => f !== noBreak)
    m.exclusionAreasPlace = m.exclusionAreasPlace.filter((f: unknown) => f !== no)
    m.exclusionAreasStep = m.exclusionAreasStep.filter((f: unknown) => f !== noStep)
  }
}

/** How often holdGoal checks that its goal is still set, ms. */
const HOLD_RECHECK_MS = 1000

/**
 * Sets a dynamic goal until the signal aborts (follow-style). Resolves on abort. While the action
 * holds the body nobody else should steer, so a goal cleared or replaced meanwhile (a reflex's
 * cleanup stopping the pathfinder, the lock handover's stop landing late) is set again.
 */
export function holdGoal (bot: Bot, goal: Goal, signal: AbortSignal): Promise<void> {
  bot.pathfinder.setGoal(goal, true)
  return new Promise(resolve => {
    let timer: NodeJS.Timeout | undefined
    const done = () => { if (timer) clearInterval(timer); bot.pathfinder.setGoal(null); resolve() }
    if (signal.aborted) return done()
    signal.addEventListener('abort', done, { once: true })
    timer = setInterval(() => {
      if (signal.aborted) return
      try { if (bot.pathfinder.goal !== goal) bot.pathfinder.setGoal(goal, true) } catch {}
    }, HOLD_RECHECK_MS)
  })
}

export function playerEntity (bot: Bot, name: string | undefined): Entity | undefined {
  if (!name) return undefined
  return bot.players[name]?.entity
}

/** Neutral mobs: dangerous only when provoked, so never targeted proactively. */
const NEUTRAL = new Set(['enderman', 'piglin', 'zombified_piglin', 'evoker_fangs', 'skeleton_horse', 'zombie_horse'])
/** minecraft-data types these as plain "mob" although they attack on sight. */
const ALSO_HOSTILE = new Set(['phantom', 'ghast', 'slime', 'magma_cube', 'shulker', 'hoglin', 'ender_dragon'])
/** Mobs that fly: chasing them on foot is pointless, swing when they come into reach. */
export const FLYING = new Set(['phantom', 'ghast', 'vex', 'blaze', 'breeze', 'bee', 'allay', 'parrot', 'bat', 'ender_dragon'])

export function isHostile (e: Entity | null | undefined): e is Entity {
  if (!e || (e as any).isValid === false) return false
  const name = e.name ?? ''
  if (NEUTRAL.has(name)) return false
  return e.type === 'hostile' || ALSO_HOSTILE.has(name)
}

export function nearestHostile (bot: Bot, from: { distanceTo (p: any): number }, radius: number): Entity | null {
  return bot.nearestEntity(e => isHostile(e) && from.distanceTo(e.position) <= radius)
}

export function itemName (item: { name?: string, type: number }): string {
  return item.name && item.name !== 'unknown' ? item.name : `modded#${item.type}`
}

export { fmtPos }

/** True in survival/adventure, where hunger, damage and gathering matter. */
export function needsSurvival (bot: Bot): boolean {
  const m = bot.game?.gameMode
  return m !== 'creative' && m !== 'spectator'
}

/** One line telling a model what the current game mode means for it. */
export function gameModeNote (mode: string | undefined): string {
  switch (mode) {
    case 'creative': return 'creative: any item via creative_get, can fly, no hunger or damage, blocks break instantly; build freely, do not gather'
    case 'spectator': return 'spectator: can only fly and watch, cannot interact or build'
    case 'adventure': return 'adventure: cannot break or place blocks without the right tools/tags; hunger and damage apply'
    default: return 'survival: hunger and damage apply; gather and craft what you need'
  }
}
