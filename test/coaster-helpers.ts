// Test helpers for the rollercoaster (test/rollercoaster.test.ts): vanilla's rail placement and a
// ridden minecart, both pure. Not a test file itself.
//
// 1. Rail placement, after net.minecraft.world.level.block.RailState (1.21.1): a rail placed (by
//    hand or /setblock, both run BaseRailBlock#onPlace) looks for rails beside it, one up or one
//    down, that still have a free end, takes its shape from them (ascending towards a neighbour
//    one block up), and then each neighbour it joined re-shapes to join it back. Powered rails
//    ("straight" rails) never curve. `placeRails` replays a placement order and returns the shapes
//    the world ends with.
//
// 2. A ridden minecart, after AbstractMinecart#moveAlongTrack (1.21.1, the old physics, before the
//    1.21.2 experimental minecart changes). Per tick, in vanilla's order:
//      - on a slope: 0.0078125 b/t added downhill (SLOPE)
//      - horizontal speed capped at 2.0 b/t (vanilla keeps momentum up to this, VMAX_VANILLA)
//      - unpowered powered rail: under 0.03 b/t it stops, else the speed halves (BRAKE_*)
//      - the move: 0.75 x speed when ridden, at most 0.4 b/t (getMaxSpeed 8 b/s / 20) per tick
//      - natural slowdown x0.997 when ridden (0.96 empty) (FRICTION)
//      - the height change: speed += (y before - y after) x 0.05 (HEIGHT)
//      - powered rail, powered: +0.06 b/t when moving faster than 0.01 (BOOST); a standing cart
//        on a flat powered rail is kicked away from a solid block at one end, on a slope it is
//        left to gravity
//    The constants are vanilla's (AbstractMinecart, Minecart). `cap` 0.4 instead of 2.0 is a
//    pessimistic variant without stored momentum (climbs get no help from earlier speed). A curve
//    is ~0.71 long (the cart runs the chord between the two edge midpoints), a straight or slope 1.
import type { RailShape, TrackCell } from '../src/skills/rollercoasterPlan.ts'

// ------------------------------------------------------------------ rail placement

type P = { x: number, y: number, z: number }
const k = (p: P) => `${p.x},${p.y},${p.z}`
const N = (p: P) => ({ ...p, z: p.z - 1 })
const S = (p: P) => ({ ...p, z: p.z + 1 })
const W = (p: P) => ({ ...p, x: p.x - 1 })
const E = (p: P) => ({ ...p, x: p.x + 1 })
const UP = (p: P) => ({ ...p, y: p.y + 1 })
const DOWN = (p: P) => ({ ...p, y: p.y - 1 })

interface WorldRail { straight: boolean, shape: RailShape }

class RailState {
  pos: P
  straight: boolean
  shape: RailShape
  connections: P[] = []
  world: Map<string, WorldRail>
  constructor (world: Map<string, WorldRail>, pos: P) {
    this.world = world
    this.pos = pos
    const r = world.get(k(pos))!
    this.straight = r.straight
    this.shape = r.shape
    this.updateConnections(r.shape)
  }

  isRail (p: P) { return this.world.has(k(p)) }

  updateConnections (s: RailShape) {
    const p = this.pos
    const c: Record<RailShape, P[]> = {
      north_south: [N(p), S(p)], east_west: [W(p), E(p)],
      ascending_east: [W(p), UP(E(p))], ascending_west: [UP(W(p)), E(p)],
      ascending_north: [UP(N(p)), S(p)], ascending_south: [N(p), UP(S(p))],
      south_east: [E(p), S(p)], south_west: [W(p), S(p)], north_west: [W(p), N(p)], north_east: [E(p), N(p)]
    }
    this.connections = c[s]
  }

  getRail (p: P): RailState | null {
    if (this.isRail(p)) return new RailState(this.world, p)
    if (this.isRail(UP(p))) return new RailState(this.world, UP(p))
    if (this.isRail(DOWN(p))) return new RailState(this.world, DOWN(p))
    return null
  }

  hasConnection (p: P) { return this.connections.some(c => c.x === p.x && c.z === p.z) }
  connectsTo (o: RailState) { return this.hasConnection(o.pos) }
  canConnectTo (o: RailState) { return this.connectsTo(o) || this.connections.length !== 2 }

  removeSoftConnections () {
    for (let i = 0; i < this.connections.length; i++) {
      const rs = this.getRail(this.connections[i]!)
      if (rs && rs.connectsTo(this)) this.connections[i] = rs.pos
      else this.connections.splice(i--, 1)
    }
  }

  hasNeighborRail (p: P) {
    const rs = this.getRail(p)
    if (!rs) return false
    rs.removeSoftConnections()
    return rs.canConnectTo(this)
  }

  set (s: RailShape) { this.shape = s; this.world.set(k(this.pos), { straight: this.straight, shape: s }) }

  connectTo (o: RailState) {
    this.connections.push(o.pos)
    const p = this.pos
    const bn = this.hasConnection(N(p)); const bs = this.hasConnection(S(p)); const bw = this.hasConnection(W(p)); const be = this.hasConnection(E(p))
    let s: RailShape | null = null
    if (bn || bs) s = 'north_south'
    if (bw || be) s = 'east_west'
    if (!this.straight) {
      if (bs && be && !bn && !bw) s = 'south_east'
      if (bs && bw && !bn && !be) s = 'south_west'
      if (bn && bw && !bs && !be) s = 'north_west'
      if (bn && be && !bs && !bw) s = 'north_east'
    }
    if (s === 'north_south') { if (this.isRail(UP(N(p)))) s = 'ascending_north'; if (this.isRail(UP(S(p)))) s = 'ascending_south' }
    if (s === 'east_west') { if (this.isRail(UP(E(p)))) s = 'ascending_east'; if (this.isRail(UP(W(p)))) s = 'ascending_west' }
    this.set(s ?? 'north_south')
  }

  place (given: RailShape) {
    const p = this.pos
    const bn = this.hasNeighborRail(N(p)); const bs = this.hasNeighborRail(S(p)); const bw = this.hasNeighborRail(W(p)); const be = this.hasNeighborRail(E(p))
    let s: RailShape | null = null
    const ns = bn || bs
    const ew = bw || be
    if (ns && !ew) s = 'north_south'
    if (ew && !ns) s = 'east_west'
    const se = bs && be; const sw = bs && bw; const ne = bn && be; const nw = bn && bw
    if (!this.straight) {
      if (se && !bn && !bw) s = 'south_east'
      if (sw && !bn && !be) s = 'south_west'
      if (nw && !bs && !be) s = 'north_west'
      if (ne && !bs && !bw) s = 'north_east'
    }
    if (s === null) {
      if (ns && ew) s = given
      else if (ns) s = 'north_south'
      else if (ew) s = 'east_west'
      if (!this.straight) { if (nw) s = 'north_west'; if (ne) s = 'north_east'; if (sw) s = 'south_west'; if (se) s = 'south_east' }
    }
    if (s === 'north_south') { if (this.isRail(UP(N(p)))) s = 'ascending_north'; if (this.isRail(UP(S(p)))) s = 'ascending_south' }
    if (s === 'east_west') { if (this.isRail(UP(E(p)))) s = 'ascending_east'; if (this.isRail(UP(W(p)))) s = 'ascending_west' }
    if (s === null) s = given
    this.updateConnections(s)
    this.set(s)
    for (const c of [...this.connections]) {
      const rs = this.getRail(c)
      if (!rs) continue
      rs.removeSoftConnections()
      if (rs.canConnectTo(this)) rs.connectTo(this)
    }
  }
}

/**
 * Places the rails one by one in `order` (indices into `rails`) the way vanilla does and returns
 * the shape each one ends with. `facing` gives the shape an item placement starts from (the
 * player's look: east/west -> east_west, else north_south). Pure.
 */
export function placeRails (rails: readonly (P & { kind: string })[], order: readonly number[], facing: (i: number) => 'east_west' | 'north_south' = () => 'north_south'): RailShape[] {
  const world = new Map<string, WorldRail>()
  for (const i of order) {
    const r = rails[i]!
    const given = facing(i)
    world.set(k(r), { straight: r.kind !== 'rail', shape: given })
    new RailState(world, { x: r.x, y: r.y, z: r.z }).place(given)
  }
  return rails.map(r => world.get(k(r))!.shape)
}

/** A seeded shuffle (mulberry32). */
export function shuffled (n: number, seed: number): number[] {
  let s = seed >>> 0
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  const a = [...Array(n).keys()]
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!] }
  return a
}

// ------------------------------------------------------------------ the ride

export const SLOPE = 0.0078125
export const VMAX_VANILLA = 2.0
export const MAX_MOVE = 0.4
export const RIDDEN_MOVE = 0.75
export const FRICTION = 0.997
export const HEIGHT = 0.05
export const BOOST = 0.06
export const BOOST_MIN = 0.01
export const BRAKE_STOP = 0.03
export const BRAKE = 0.5
/** A stone button stays pressed 20 ticks. */
export const BUTTON_TICKS = 20

export interface RideResult {
  /** Back at the station and standing on a brake. */
  completed: boolean
  ticks: number
  seconds: number
  /** Index of the rail it stopped on (or got stuck on), and why it ended. */
  stoppedAt: number
  end: 'stopped at the station' | 'stuck' | 'rolled back' | 'timeout' | 'passed the station'
  /** Lowest speed (b/t) between leaving the brakes and coming back to them; the most a tick moved; the top speed. */
  minSpeed: number
  minSpeedAt: number
  maxMove: number
  maxSpeed: number
  /** Speed (b/t) as the cart first enters each rail. */
  entry: number[]
  /** [tick, rail index, speed] every 20 ticks. */
  trace: [number, number, number][]
}

/**
 * Rides a minecart with a player in it from rest on `track[start]` (the middle of that rail), the
 * button held `buttonTicks`, until it stands still again, rolls back, or `maxTicks`. `cap` is the
 * speed cap: 2.0 vanilla, 0.4 without stored momentum. Pure.
 */
export function ride (track: readonly TrackCell[], start: number, o: { cap?: number, buttonTicks?: number, maxTicks?: number } = {}): RideResult {
  const cap = o.cap ?? VMAX_VANILLA
  const button = o.buttonTicks ?? BUTTON_TICKS
  const maxTicks = o.maxTicks ?? 20 * 300
  const n = track.length
  const at = (i: number) => track[((i % n) + n) % n]!
  const curve = (i: number) => !/^(north_south|east_west|ascending_)/.test(at(i).shape)
  const len = (i: number) => (curve(i) ? Math.SQRT1_2 : 1)
  // the rise across rail i in travel order: +1 when the next rail is a level up, -1 when the one before was
  const grade = (i: number) => (at(i + 1).level === at(i).level + 1 ? 1 : at(i - 1).level === at(i).level + 1 ? -1 : 0)
  let i = start
  let u = len(start) / 2
  let v = 0
  let tick = 0
  let left = false // has it left the station's brakes
  let minSpeed = Infinity
  let minSpeedAt = -1
  let maxMove = 0
  let maxSpeed = 0
  const entry: number[] = Array(n).fill(NaN)
  const trace: [number, number, number][] = []
  const height = () => at(i).level + (grade(i) > 0 ? u / len(i) : grade(i) < 0 ? 1 - u / len(i) : 0)
  const done = (end: RideResult['end'], completed = false): RideResult =>
    ({ completed, ticks: tick, seconds: tick / 20, stoppedAt: ((i % n) + n) % n, end, minSpeed, minSpeedAt, maxMove, maxSpeed, entry, trace })
  for (; tick < maxTicks; tick++) {
    const r = at(i)
    const g = grade(i)
    const powered = r.kind === 'booster' || (r.kind === 'brake' && tick < button)
    if (g) v -= g * SLOPE
    if (v < 0) return done('rolled back')
    v = Math.min(v, cap)
    if (r.kind === 'brake' && !powered) v = v < BRAKE_STOP ? 0 : v * BRAKE
    const ds = Math.min(RIDDEN_MOVE * v, MAX_MOVE)
    maxMove = Math.max(maxMove, ds)
    const y0 = height()
    u += ds
    while (u >= len(i)) {
      u -= len(i)
      i++
      const j = ((i % n) + n) % n
      if (Number.isNaN(entry[j]!)) entry[j] = v
      if (at(i).kind !== 'brake') left = true
    }
    const y1 = height()
    v *= FRICTION
    v += (y0 - y1) * HEIGHT
    if (powered) { if (v > BOOST_MIN) v += BOOST } // a standing cart on a slope is left to gravity
    maxSpeed = Math.max(maxSpeed, v)
    const onBrake = at(i).kind === 'brake'
    if (left && !onBrake && v < minSpeed) { minSpeed = v; minSpeedAt = ((i % n) + n) % n }
    if (tick % 20 === 0) trace.push([tick, ((i % n) + n) % n, Math.round(v * 1000) / 1000])
    if (left && i - start >= n + 2 && !onBrake) return done('passed the station')
    if (v <= 0) return done(onBrake && left ? 'stopped at the station' : 'stuck', onBrake && left)
    if (left && !onBrake && v < 0.005) return done('stuck')
  }
  return done('timeout')
}
