// Placing a block in a given state: the bot side of the placement planner (blockstate.ts).
// For a cell and a wanted state it asks the planner which neighbour to click, on which face,
// where, and which way to look; picks a spot to stand within reach of that neighbour (not in
// the cell itself), walks there, looks, clicks, and reads the block back. A wrong facing or
// half gets one more go (broken and placed again, the next option first); a trapdoor that
// should be open is used once.
import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'
import type { Block } from 'prismarine-block'
import type { Logger } from '../core/index.ts'
import { goals, checkAborted, sleep } from '../core/index.ts'
import { vec, findItem, isPlaceFace, isReplaceable, gotoWithin, digBlock, answeredWithin } from './world.ts'
import { equipFor } from './toolkit.ts'
import { isCreative, flyNear, planFlight, escapePlan, lastFlight, takeFromCreative } from './creative.ts'
import {
  planPlacement, checkCell, rankStands, standCandidatesIn, standKey, distToBlock, blockNameFor, familyOf, DIR_VEC, EYE,
  type BlockState, type CellCheck, type Dir, type PlacementOption, type StandCandidate, type Facing
} from './blockstate.ts'

/** The server allows 4.5 blocks to the clicked block's nearest point, plus a little slack. */
export const PLACE_REACH = 4.6

/** Nothing to click that gives the wanted state yet (a log with no neighbour along its axis). Try again later. */
export class NotPlaceableYet extends Error {
  constructor (msg: string) { super(msg); this.name = 'NotPlaceableYet' }
}

export interface PlaceStateResult {
  /** The block is there in the right state (or only a cosmetic property differs). */
  ok: boolean
  check: CellCheck
  /** The planner option that was used last. */
  via?: string
  attempts: number
}

const P = (v: { x: number, y: number, z: number }) => ({ x: v.x, y: v.y, z: v.z })

/** Neighbour lookups for the planner. */
function envAt (bot: Bot, pos: Vec3) {
  const at = (d: Dir) => bot.blockAt(pos.offset(DIR_VEC[d].x, DIR_VEC[d].y, DIR_VEC[d].z))
  return {
    solid: (d: Dir) => { const b = at(d); return !!b && !isReplaceable(b.name) && isPlaceFace(b) },
    name: (d: Dir) => at(d)?.name,
    free: (d: Dir) => isReplaceable(at(d)?.name)
  }
}

/** Free spots to stand around a target: solid below, room for the body (see standCandidatesIn). */
function standCandidates (bot: Bot, target: Vec3, inside?: (p: { x: number, y: number, z: number }) => boolean, radius = 4): StandCandidate[] {
  return standCandidatesIn(p => bot.blockAt(vec(bot, p.x, p.y, p.z)), P(target), { radius, inside })
}

/**
 * Time to walk to a stand spot: a short budget (a few blocks away is a few seconds; an
 * unreachable spot otherwise eats the whole pathfinder think timeout), a bit more when further.
 */
export function standPathMs (distance: number): number {
  return Math.round(Math.min(STAND_PATH_MAX_MS, STAND_PATH_BASE_MS + distance * 250))
}
const STAND_PATH_BASE_MS = 4000
const STAND_PATH_MAX_MS = 8000
/** Stand spots tried per reference block before giving up on it. */
const STANDS_PER_REF = 3

/**
 * Remembers what a build learned about standing spots, shared by every placement of one build:
 * spots that couldn't be reached, which spots to rule out (inside other structures) and which
 * cells are still to be built (standing there gets in the way later).
 */
export interface StandMemory {
  failed: Set<string>
  /** Blocks a shut-in creative builder may break to get out (its own build, never a player's); put back later by the build. */
  breakOut?: (p: { x: number, y: number, z: number }) => boolean
  inside?: (p: { x: number, y: number, z: number }) => boolean
  unbuilt?: (p: { x: number, y: number, z: number }) => boolean
  /** Targets that needed a breakout in this build: not broken out for again (filled in by standFor). */
  brokeOut?: Set<string>
  /** Breakouts that broke nothing (the way out was open, only long): after a few, no more in this build. */
  openBreakouts?: number
  /** Blocks a creative builder may break to get at a buried cell (anything but a player's or a protected one); put back after. */
  tunnel?: (p: { x: number, y: number, z: number }) => boolean
  /** Targets a tunnel was dug for in this build: not again. */
  tunnelled?: Set<string>
  /** The tunnel dug for the cell being placed: its cells (inner first) and the blocks broken, to put back. */
  dug?: { cells: Pt[], blocks: { x: number, y: number, z: number, name: string }[] }
}

type Pt = { x: number, y: number, z: number }

/** Stand spots a tunnel searches a way in for, at most. */
const TUNNEL_SEARCHES = 8

/** The bot's body (0.6 x 1.8) reaches into the block at `pos`. */
const bodyIn = (bot: Bot, pos: Pt): boolean => {
  const p = bot.entity.position
  return p.x + 0.3 > pos.x && p.x - 0.3 < pos.x + 1 && p.z + 0.3 > pos.z && p.z - 0.3 < pos.z + 1 && p.y + 1.8 > pos.y && p.y < pos.y + 1
}

/** Where the bot was, what it clicked and what stands in the cell: why a place was refused. */
function refusalFacts (bot: Bot, pos: Vec3, refPos: Vec3): string {
  const m = bot.entity.position
  const near = Object.values(bot.entities).filter(e => e !== bot.entity && e.position &&
    Math.abs(e.position.x - (pos.x + 0.5)) < 1.3 && Math.abs(e.position.z - (pos.z + 0.5)) < 1.3 && e.position.y > pos.y - 2 && e.position.y < pos.y + 1)
    .map(e => e.username ?? e.name ?? e.type)
  const cell = bot.blockAt(pos)
  return `cell ${cell?.name ?? '?'} state ${cell?.stateId ?? '?'}, me at ${m.x.toFixed(1)} ${m.y.toFixed(1)} ${m.z.toFixed(1)}, against ${bot.blockAt(refPos)?.name ?? '?'} at ${refPos.x} ${refPos.y} ${refPos.z}${near.length ? `, in the way: ${near.join(', ')}` : ''}`
}

/** The middle of a cell at its floor, unrounded (vec() floors: a corner puts the body across four cells). */
const centreOf = (bot: Bot, c: Pt): Vec3 => bot.entity.position.clone().set(c.x + 0.5, c.y, c.z + 0.5)

/** Breakouts through open cells (nothing broken) one build may make before it stops trying. */
const OPEN_BREAKOUTS_MAX = 3

export function newStandMemory (opts: Omit<StandMemory, 'failed'> = {}): StandMemory {
  return { failed: new Set(), ...opts }
}

/** The cells the new block will fill (two for doors and beds): the bot must not stand there. */
function footprint (item: string, state: BlockState | undefined, pos: Vec3): { x: number, y: number, z: number }[] {
  const cells = [P(pos)]
  const fam = familyOf(item, state)
  if (fam === 'door') cells.push({ x: pos.x, y: pos.y + 1, z: pos.z })
  if (fam === 'bed') {
    const v = DIR_VEC[(state?.facing ?? 'north') as Facing]
    cells.push({ x: pos.x + v.x, y: pos.y, z: pos.z + v.z })
  }
  return cells
}

const eyeOf = (bot: Bot) => { const p = bot.entity.position; return { x: p.x, y: p.y + EYE, z: p.z } }
const feetOf = (bot: Bot) => { const p = bot.entity.position; return { x: Math.floor(p.x), y: Math.floor(p.y + 0.01), z: Math.floor(p.z) } }
const inCells = (here: { x: number, y: number, z: number }, occupied: { x: number, y: number, z: number }[]) =>
  occupied.some(o => o.x === here.x && o.z === here.z && (o.y === here.y || o.y === here.y + 1))

/** The reference block is in reach from where the bot stands now, and it isn't standing in the cells to fill. */
function reachableFromHere (bot: Bot, refPos: Vec3, occupied: { x: number, y: number, z: number }[]): boolean {
  return !inCells(feetOf(bot), occupied) && distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH - 0.2
}

/** Sponges one soak places at most before the flight is tried again. */
const SOAK_ROUNDS = 6

/** Water at the bot's feet or head, or right round them. */
function wetNear (bot: Bot): boolean {
  const f = bot.entity.position.floored()
  for (const [dx, dy, dz] of [[0, 0, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 2, 0]] as const) {
    if (bot.blockAt(f.offset(dx, dy, dz))?.name === 'water') return true
  }
  return false
}

/**
 * Creative, in water: a sponge into the nearest water cell in reach (one with something solid
 * beside it to click, never in the body's own cells, only where `may` allows), dug out again
 * once it is wet, up to SOAK_ROUNDS times. A sponge takes the water round it (up to 65 blocks
 * within 7), so a flooded pocket drains as the builder works. Returns how many it placed.
 */
export async function soakAround (bot: Bot, signal: AbortSignal, may: (p: Pt) => boolean, log?: Logger): Promise<number> {
  let placed = 0
  const tried = new Set<string>()
  for (let round = 0; round < SOAK_ROUNDS; round++) {
    checkAborted(signal)
    const feet = bot.entity.position.floored()
    const eye = eyeOf(bot)
    let best: Vec3 | null = null
    let bestD = Infinity
    for (let dx = -4; dx <= 4; dx++) {
      for (let dy = -3; dy <= 4; dy++) {
        for (let dz = -4; dz <= 4; dz++) {
          if (dx === 0 && dz === 0 && (dy === 0 || dy === 1)) continue
          const p = feet.offset(dx, dy, dz)
          if (tried.has(standKey(P(p))) || bot.blockAt(p)?.name !== 'water' || !may(P(p))) continue
          const d = distToBlock(eye, P(p))
          if (d > PLACE_REACH - 0.3 || d >= bestD) continue
          const solidBeside = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => bot.blockAt(p.offset(x!, y!, z!))?.boundingBox === 'block')
          if (!solidBeside) continue
          best = p
          bestD = d
        }
      }
    }
    if (!best) break
    tried.add(standKey(P(best)))
    try {
      if (!findItem(bot, 'sponge')) await takeFromCreative(bot, signal, { sponge: 16 })
      await placeState(bot, 'sponge', best, undefined, signal, { accepts: n => /sponge$/.test(n), maxWalks: 0 })
      placed++
      const b = bot.blockAt(best)
      if (b && /sponge$/.test(b.name)) await digBlock(bot, b, signal, 100)
    } catch (e) {
      log?.debug('placement: soak failed', { at: `${best.x} ${best.y} ${best.z}`, error: (e as Error).message.slice(0, 120) })
    }
  }
  if (placed) log?.info('placement: soaked up water with sponges', { sponges: placed, at: `${Math.floor(bot.entity.position.x)} ${Math.floor(bot.entity.position.y)} ${Math.floor(bot.entity.position.z)}` })
  return placed
}

/**
 * Walks to a spot from which the reference block is in reach. False when none is reachable.
 * Each spot gets a short path budget; a spot that fails goes into `memory.failed` and isn't
 * tried again in this build. The last resort is a short walk towards the target.
 */
async function standFor (bot: Bot, refPos: Vec3, target: Vec3, occupied: { x: number, y: number, z: number }[], signal: AbortSignal, log?: Logger, memory?: StandMemory, mayTunnel = false): Promise<boolean> {
  if (reachableFromHere(bot, refPos, occupied)) return true
  const me = bot.entity.position
  const ranked = rankStands(standCandidates(bot, target, memory?.inside), P(refPos), occupied, P(me), PLACE_REACH - 0.2,
    { target: P(target), failed: memory?.failed, unbuilt: memory?.unbuilt })
  if (isCreative(bot)) {
    // creative: fly there, no scaffolding needed (a spot in the air next to the target when nothing stands)
    const c = ranked[0]
    const dest = c ? vec(bot, 0, 0, 0).set(c.x + 0.5, c.y, c.z + 0.5) : flySpot(bot, target, occupied)
    if (await flyNear(bot, dest, signal)) {
      if (distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH) return true
    } else if (memory?.breakOut && mayBreakOut(memory, target)) {
      // once per target: out under the sky and still no flight back means the cell waits for the
      // retry pass (Jax flew out and back into a tunnel every few seconds, breaking nothing)
      // shut in by a group mate's work too (Rax in a pocket of Jax's blocks): what a tunnel may break, a way out may too
      const tunnel = memory.tunnel
      const out = await breakOut(bot, signal, tunnel ? p => memory.breakOut!(p) || tunnel(p) : memory.breakOut, log)
      if (out) {
        memory.brokeOut!.add(standKey(P(target)))
        if (out.breaks === 0) memory.openBreakouts = (memory.openBreakouts ?? 0) + 1
        if (await flyNear(bot, dest, signal) && distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH) return true
      }
    }
    // in a flooded pocket (water under a floor, round the footings): sponges into the water in
    // reach, each dug out again once wet, then the flight once more (65 blocks a sponge)
    const tunnelOk = memory?.tunnel
    if (tunnelOk && wetNear(bot)) {
      const soaked = await soakAround(bot, signal, tunnelOk, log)
      if (soaked && await flyNear(bot, dest, signal) && distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH) return true
    }
    // the best stand spot can't be flown to (inside the packed block itself): any free spot in reach
    const alt = flySpot(bot, target, occupied)
    if (c && await flyNear(bot, alt, signal) && distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH) return true
    // buried (footing under a floor, a cell walled in on every side): dig in through whatever isn't a
    // player's, place, and put every broken block back on the way out (restoreTunnel)
    if (mayTunnel && memory?.tunnel && !memory.dug) {
      memory.tunnelled ??= new Set()
      const tk = standKey(P(target))
      if (!memory.tunnelled.has(tk)) {
        memory.tunnelled.add(tk)
        const t = await tunnelTo(bot, refPos, target, occupied, signal, memory.tunnel, log)
        if (t) memory.dug = t
        if (distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH) return true
      }
    }
    if (log && (standMisses = (standMisses + 1) % 10) === 1) {
      const f = (p: Vec3) => [0, 1].map(dy => bot.blockAt(p.offset(0, dy, 0).floored())?.name ?? '?').join('/')
      const m = bot.entity.position
      log.info('placement: no way to fly in reach', { me: `${m.x.toFixed(1)} ${m.y.toFixed(1)} ${m.z.toFixed(1)}`, meAt: f(m), target: `${target.x} ${target.y} ${target.z}`, stand: c ? `${c.x} ${c.y} ${c.z}` : 'none', standAt: c ? f(vec(bot, c.x, c.y, c.z)) : '', alt: `${alt.x.toFixed(1)} ${alt.y} ${alt.z.toFixed(1)}`, altAt: f(alt), flightToAlt: !!planFlight(m, alt, p => [0, 1].every(dy => bot.blockAt(vec(bot, p.x, p.y + dy, p.z).floored())?.boundingBox === 'empty')), lastFlight })
    }
    // no flight gets there: walking won't either (the flight search covers every free cell
    // round both ends), so don't spend a path budget on each stand spot
    if (c) memory?.failed.add(standKey(c))
    return reachableFromHere(bot, refPos, occupied)
  }
  for (const c of ranked.slice(0, STANDS_PER_REF)) {
    checkAborted(signal)
    const ms = standPathMs(bot.entity.position.distanceTo(vec(bot, c.x + 0.5, c.y, c.z + 0.5)))
    const t0 = Date.now()
    try {
      await gotoWithin(bot, new goals.GoalBlock(c.x, c.y, c.z), signal, ms)
      if (distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH) return true
    } catch (e) {
      checkAborted(signal)
      memory?.failed.add(standKey(c))
      log?.debug('placement: stand spot unreachable', { at: `${c.x} ${c.y} ${c.z}`, ms: Date.now() - t0, error: (e as Error).message })
    }
  }
  // last resort: a short walk towards the target, then check the reach
  await gotoWithin(bot, new goals.GoalNear(target.x, target.y, target.z, 2), signal, STAND_PATH_BASE_MS).catch(() => { checkAborted(signal) })
  return !inCells(feetOf(bot), occupied) && distToBlock(eyeOf(bot), P(refPos)) <= PLACE_REACH
}

/**
 * Creative and shut in (no flight from here to the open sky: a closed room of its own build): breaks
 * the fewest of its own blocks (`may`) on the way to a cell under open sky and flies out there.
 * True when it got out; false when it wasn't shut in or there is no way it may take.
 */
function mayBreakOut (memory: StandMemory, target: Vec3): boolean {
  memory.brokeOut ??= new Set()
  return !memory.brokeOut.has(standKey(P(target))) && (memory.openBreakouts ?? 0) < OPEN_BREAKOUTS_MAX
}

async function breakOut (bot: Bot, signal: AbortSignal, may: (p: { x: number, y: number, z: number }) => boolean, log?: Logger): Promise<{ breaks: number } | null> {
  const at = (p: { x: number, y: number, z: number }) => bot.blockAt(vec(bot, p.x, p.y, p.z))
  const free = (p: { x: number, y: number, z: number }) => { const b = at(p); return !!b && b.boundingBox === 'empty' }
  const me = bot.entity.position
  const up = { x: me.x, y: me.y + 40, z: me.z }
  if (planFlight(me, up, p => free({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }))) return null // not shut in
  const sky = (p: { x: number, y: number, z: number }) => { for (let y = p.y; y <= p.y + 24; y++) if (!free({ ...p, y })) return false; return true }
  const plan = escapePlan(me, free, p => { const b = at(p); return !!b && b.boundingBox !== 'empty' && may(p) }, sky)
  if (!plan || !plan.path.length) return null
  // a way out through open cells only is a long way round, not being shut in: not worth an info line
  log?.[plan.breaks.length ? 'info' : 'debug']('creative: shut in, breaking out through my own blocks', { from: `${Math.floor(me.x)} ${Math.floor(me.y)} ${Math.floor(me.z)}`, breaks: plan.breaks.length })
  for (const c of plan.path) {
    for (const q of [c, { ...c, y: c.y + 1 }]) {
      const b = at(q)
      if (b && b.boundingBox !== 'empty') await digBlock(bot, b, signal)
    }
    if (!await flyNear(bot, centreOf(bot, c), signal)) return null
  }
  return { breaks: plan.breaks.length }
}

/**
 * Digs a way in to a buried cell (creative): the stand spot in reach of `refPos` that takes the
 * fewest broken blocks to reach from open sky (escapePlan), dug from the outside in, flying in
 * behind. Returns the cells (inner first) and the blocks broken, or null when there's no such way.
 */
async function tunnelTo (bot: Bot, refPos: Vec3, target: Vec3, occupied: Pt[], signal: AbortSignal, may: (p: Pt) => boolean, log?: Logger): Promise<{ cells: Pt[], blocks: { x: number, y: number, z: number, name: string }[] } | null> {
  const at = (p: Pt) => bot.blockAt(vec(bot, p.x, p.y, p.z))
  const same = (a: Pt, b: Pt) => a.x === b.x && a.y === b.y && a.z === b.z
  const free = (p: Pt) => { const b = at(p); return !!b && b.boundingBox === 'empty' }
  const breakable = (p: Pt) => { const b = at(p); return !!b && b.boundingBox !== 'empty' && b.name !== 'bedrock' && !same(p, target) && !occupied.some(o => same(o, p)) && may(p) }
  const sky = (p: Pt) => { for (let y = p.y; y <= p.y + 24; y++) if (!free({ ...p, y })) return false; return true }
  // stand spots in reach, cheapest body first; a few searches at most (each one is synchronous work)
  const stands: { st: Pt, cost: number }[] = []
  for (let dy = -1; dy <= 2; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const st = { x: target.x + dx, y: target.y + dy, z: target.z + dz }
        const body = [st, { ...st, y: st.y + 1 }]
        if (body.some(q => same(q, target) || occupied.some(o => same(o, q)))) continue
        if (distToBlock({ x: st.x + 0.5, y: st.y + EYE, z: st.z + 0.5 }, P(refPos)) > PLACE_REACH - 0.3) continue
        let cost = 0
        if (body.some(q => { if (free(q)) return false; cost++; return !breakable(q) })) continue
        stands.push({ st, cost })
      }
    }
  }
  stands.sort((a, b) => a.cost - b.cost)
  let best: { cells: Pt[], cost: number } | null = null
  for (const { st, cost: bodyCost } of stands.slice(0, TUNNEL_SEARCHES)) {
    if (best && bodyCost >= best.cost) break
    const plan = escapePlan(st, free, breakable, sky, 10, 1500)
    if (!plan) continue
    const cost = bodyCost + plan.breaks.length
    if (!best || cost < best.cost) best = { cells: [st, ...plan.path], cost }
    if (plan.breaks.length === 0) break // nothing to break past the stand: no cheaper way
  }
  if (!best) return null
  log?.info('creative: digging in to a buried cell', { target: `${target.x} ${target.y} ${target.z}`, breaks: best.cost })
  const cells = best.cells
  const blocks: { x: number, y: number, z: number, name: string }[] = []
  const outer = cells[cells.length - 1]!
  if (!await flyNear(bot, centreOf(bot, outer), signal)) return null
  for (let i = cells.length - 1; i >= 0; i--) {
    const c = cells[i]!
    for (const q of [{ ...c, y: c.y + 1 }, c]) {
      const b = at(q)
      if (b && b.boundingBox !== 'empty') { blocks.push({ ...q, name: b.name }); await digBlock(bot, b, signal, 100) }
    }
    if (!await flyNear(bot, centreOf(bot, c), signal)) break
  }
  return { cells, blocks }
}

/** Flies back out of a tunnel, putting each broken block back behind it (the build's recheck sets a design block's exact state). */
async function restoreTunnel (bot: Bot, memory: StandMemory, signal: AbortSignal, log?: Logger): Promise<void> {
  const t = memory.dug
  memory.dug = undefined
  if (!t) return
  const inBody = (c: Pt, b: Pt) => b.x === c.x && b.z === c.z && (b.y === c.y || b.y === c.y + 1)
  let back = 0
  for (let i = 1; i <= t.cells.length; i++) {
    checkAborted(signal)
    const c = t.cells[i]
    if (c) await flyNear(bot, centreOf(bot, c), signal)
    else await flyNear(bot, bot.entity.position.offset(0, 3, 0), signal)
    for (const b of t.blocks.filter(b => inBody(t.cells[i - 1]!, b))) {
      try {
        if (!isReplaceable(bot.blockAt(vec(bot, b.x, b.y, b.z))?.name)) continue
        if (!findItem(bot, b.name)) await takeFromCreative(bot, signal, { [b.name]: 1 })
        await placeBlockState(bot, b.name, vec(bot, b.x, b.y, b.z), undefined, signal, { canDig: false })
        back++
      } catch (e) { checkAborted(signal); log?.debug('creative: putting back a tunnel block', { name: b.name, error: (e as Error).message }) }
    }
  }
  log?.info('creative: tunnel closed again', { broken: t.blocks.length, putBack: back })
}

/** A free point in the air beside a target (creative flying), outside the cells being filled. */
let standMisses = 0

/** Why the last flight failed, for an error a player reads. */
const flightNote = () => !lastFlight ? '' : (lastFlight.pulledBack as number) >= 10 ? ' (the server keeps pushing me back)' : lastFlight.timedOut ? ' (the flight there timed out)' : ' (no free way to fly there)'

function flySpot (bot: Bot, target: Vec3, occupied: { x: number, y: number, z: number }[]): Vec3 {
  const freeAt = (p: Vec3) => [0, 1].every(dy => { const b = bot.blockAt(p.offset(0, dy, 0)); return !!b && b.boundingBox === 'empty' })
  for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2]] as const) {
    const p = target.offset(dx, -1, dz)
    if (freeAt(p) && !occupied.some(o => o.x === p.x && o.z === p.z)) return p.offset(0.5, 0, 0.5)
  }
  // inside something solid (a packed tower): any free spot whose eyes are in reach of the block,
  // nearest to the bot first; the server checks the distance, not the line of sight
  const me = bot.entity.position
  let best: Vec3 | null = null
  let bestD = Infinity
  for (let dx = -4; dx <= 4; dx++) {
    for (let dy = -5; dy <= 3; dy++) {
      for (let dz = -4; dz <= 4; dz++) {
        const p = target.offset(dx, dy, dz)
        if (p.offset(0.5, EYE, 0.5).distanceTo(target.offset(0.5, 0.5, 0.5)) > PLACE_REACH - 0.3) continue
        if (occupied.some(o => o.x === p.x && o.y === p.y && o.z === p.z) || !freeAt(p)) continue
        const d = p.distanceTo(me)
        if (d < bestD) { bestD = d; best = p }
      }
    }
  }
  return best ? best.offset(0.5, 0, 0.5) : target.offset(0.5, 2, 0.5)
}

/** One click following a planner option. */
async function clickOption (bot: Bot, pos: Vec3, opt: PlacementOption, signal: AbortSignal): Promise<void> {
  const v = DIR_VEC[opt.ref]
  const ref = bot.blockAt(pos.offset(v.x, v.y, v.z))
  if (!ref) throw new Error('reference block not loaded')
  const f = DIR_VEC[opt.face]
  const face = vec(bot, 0, 0, 0).set(f.x, f.y, f.z)
  const delta = vec(bot, 0, 0, 0).set(opt.cursor.x, opt.cursor.y, opt.cursor.z)
  const placeWith = (bot as any)._placeBlockWithOptions as ((r: unknown, f: Vec3, o: Record<string, unknown>) => Promise<void>) | undefined
  if (opt.yaw !== undefined || opt.pitch !== undefined) {
    // The server reads the facing from the player's look when the click arrives: send the look
    // first and give the physics loop a tick to put it on the wire.
    let yaw = opt.yaw
    if (yaw === undefined) {
      const d = ref.position.offset(opt.cursor.x, opt.cursor.y, opt.cursor.z).minus(bot.entity.position.offset(0, EYE, 0))
      yaw = Math.atan2(-d.x, -d.z)
    }
    await bot.look(yaw, opt.pitch ?? 0, true)
    await sleep(150, signal)
    if (placeWith) await placeWith.call(bot, ref, face, { delta, forceLook: 'ignore', swingArm: 'right' })
    else await answeredWithin(bot.placeBlock(ref, face), 8000, 'placing')
  } else if (placeWith) {
    await placeWith.call(bot, ref, face, { delta, forceLook: true, swingArm: 'right' })
  } else {
    await answeredWithin(bot.placeBlock(ref, face), 8000, 'placing')
  }
}

export interface PlaceStateOptions {
  /** Block names that count as right for this cell (the role's accept). Default: the item's block. */
  accepts?: (name: string) => boolean
  /** May break a wrongly placed block to try again. */
  canDig?: boolean
  log?: Logger
  /** Shared by the placements of one build: failed stand spots, spots to rule out. */
  stands?: StandMemory
  /** Walk to at most this many reference blocks (others only if in reach from where the bot ends up). Default 2. */
  maxWalks?: number
}

/**
 * Places `item` at `pos` so it ends up in `state`. Throws NotPlaceableYet when no neighbour
 * gives that state yet, and a plain Error when the spot is taken or unreachable. Otherwise
 * returns what the block looks like afterwards (ok false = still a wrong facing/half).
 */
export async function placeBlockState (bot: Bot, item: string, pos: Vec3, state: BlockState | undefined, signal: AbortSignal, opts: PlaceStateOptions = {}): Promise<PlaceStateResult> {
  try {
    return await placeState(bot, item, pos, state, signal, opts)
  } finally {
    if (opts.stands?.dug) await restoreTunnel(bot, opts.stands, signal, opts.log).catch(() => {})
  }
}

async function placeState (bot: Bot, item: string, pos: Vec3, state: BlockState | undefined, signal: AbortSignal, opts: PlaceStateOptions): Promise<PlaceStateResult> {
  const target = bot.blockAt(pos)
  if (!target) throw new Error('that spot is not loaded')
  if (!isReplaceable(target.name)) throw new Error(`${target.name} is already there`)
  const blockName = blockNameFor(item, state)
  const accepts = opts.accepts ?? ((n: string) => n === blockName)
  const occupied = footprint(item, state, pos)
  // every option gives the wanted state: the ones whose clicked block is in reach from here go first
  const fromHere = (o: PlacementOption) => { const d = DIR_VEC[o.ref]; return reachableFromHere(bot, pos.offset(d.x, d.y, d.z), occupied) }
  const hereFirst = (opts: PlacementOption[]) => [...opts.filter(fromHere), ...opts.filter(o => !fromHere(o))]
  let options = hereFirst(planPlacement(item, state, envAt(bot, pos)))
  let walks = 0
  const maxWalks = opts.maxWalks ?? 2
  if (!options.length) throw new NotPlaceableYet(`nothing to place ${item}${state ? ` [${Object.entries(state).map(([k, v]) => `${k}=${v}`).join(',')}]` : ''} against yet`)
  const read = (): CellCheck => {
    const b = bot.blockAt(pos)
    return checkCell(accepts, state, b?.name, b?.getProperties?.() as Record<string, unknown> | undefined, isReplaceable)
  }
  let attempts = 0
  let last: CellCheck = { status: 'missing', hard: [], soft: [] }
  let via: string | undefined
  let lastError: Error | null = null
  for (let i = 0; i < options.length && attempts < 3; i++) {
    const opt = options[i]!
    checkAborted(signal)
    const v = DIR_VEC[opt.ref]
    const refPos = pos.offset(v.x, v.y, v.z)
    const unreachable = () => { lastError = new Error(`can't get within reach of ${item} at ${pos.x} ${pos.y} ${pos.z}${flightNote()}`) }
    if (!reachableFromHere(bot, refPos, occupied)) {
      // walking to a stand spot is the slow part: only for the first few options
      if (walks >= maxWalks) { unreachable(); continue }
      walks++
      if (!await standFor(bot, refPos, pos, occupied, signal, opts.log, opts.stands, true)) { unreachable(); continue }
    }
    const it = findItem(bot, item)
    if (!it) throw new Error(`no ${item} in inventory`)
    await answeredWithin(bot.equip(it, 'hand'), 5000, `holding ${it.name}`)
    checkAborted(signal)
    attempts++
    via = opt.why
    // the server refuses a block where the bot's own body is (a creative flyer hovering a little
    // low over the cell, or leaning into it from beside): centre in its own cell, above the target
    if (isCreative(bot) && bodyIn(bot, pos)) {
      const p = bot.entity.position
      await flyNear(bot, p.clone().set(Math.floor(p.x) + 0.5, p.y >= pos.y ? Math.max(p.y, pos.y + 1.05) : p.y, Math.floor(p.z) + 0.5), signal)
    }
    try {
      await clickOption(bot, pos, opt, signal)
    } catch (e) {
      // placeBlock waits for a block update and sometimes times out although it worked
      await sleep(300, signal)
      if (isReplaceable(bot.blockAt(pos)?.name)) { lastError = new Error(`could not place ${item}: ${(e as Error).message} (${refusalFacts(bot, pos, refPos)})`); continue }
    }
    await sleep(100, signal)
    last = read()
    if (last.status === 'missing') { lastError = new Error(`placing ${item} did nothing`); continue }
    if (last.status === 'wrong_state' && last.hard.length === 1 && last.hard[0] === 'open') {
      const b = bot.blockAt(pos)
      if (b) { await bot.activateBlock(b).catch(() => {}); await sleep(250, signal); last = read() }
    }
    if (last.status === 'ok' || last.status === 'soft') return { ok: true, check: last, via, attempts }
    if (last.status !== 'wrong_state') return { ok: false, check: last, via, attempts }
    opts.log?.debug('placement: wrong state, trying again', { item, at: `${pos.x} ${pos.y} ${pos.z}`, wrong: last.hard.join(','), via })
    // wrong facing/half/axis: break it and try again (the next option, or the same one again)
    if (!opts.canDig) return { ok: false, check: last, via, attempts }
    const b = bot.blockAt(pos)
    if (!b) break
    await equipFor(bot, b)
    await digBlock(bot, b, signal)
    await sleep(200, signal)
    options = hereFirst(planPlacement(item, state, envAt(bot, pos)))
    if (i + 1 >= options.length) i = -1 // only one way: same option once more
  }
  if (last.status === 'missing' && lastError) throw lastError
  return { ok: last.status === 'ok' || last.status === 'soft', check: last, via, attempts }
}

/**
 * Walks to a spot from which a block can be dug (no line of sight needed, only reach), using
 * the same stand-spot search as placing. Throws when none is reachable.
 */
export async function reachToDig (bot: Bot, pos: Vec3, signal: AbortSignal, log?: Logger, stands?: StandMemory): Promise<void> {
  if (!await standFor(bot, pos, pos, [], signal, log, stands)) throw new Error(`can't get within reach of ${pos.x} ${pos.y} ${pos.z}${flightNote()}`)
}

/**
 * Gets in reach of a block and digs it: a buried one (creative) through a tunnel whose broken
 * blocks are put back after (tunnelTo, restoreTunnel). Throws when it can't get in reach.
 */
export async function digReached (bot: Bot, b: Block, signal: AbortSignal, log?: Logger, stands?: StandMemory, settleMs?: number): Promise<void> {
  try {
    if (!await standFor(bot, b.position, b.position, [], signal, log, stands, true)) throw new Error(`can't get within reach of ${b.position.x} ${b.position.y} ${b.position.z}${flightNote()}`)
    await equipFor(bot, b)
    await digBlock(bot, b, signal, settleMs)
  } finally {
    if (stands?.dug) await restoreTunnel(bot, stands, signal, log).catch(() => {})
  }
}

/** Uses a door, trapdoor or gate once (to open or close it). */
export async function toggleBlock (bot: Bot, pos: Vec3, signal: AbortSignal): Promise<void> {
  const b = bot.blockAt(pos)
  if (!b) return
  await gotoWithin(bot, new goals.GoalLookAtBlock(b.position, bot.world), signal, 15_000).catch(() => { checkAborted(signal) })
  await answeredWithin(bot.activateBlock(b), 5000, 'using a block')
  await sleep(250, signal)
}

