// The step guard, pure (test/step-guard.test.ts): is the next 1 or 2 blocks of travel in a
// direction safe to walk, sprint or jump into? steer.ts runs it every tick for every executor that
// holds movement keys (fight, pvp, dodge, creeper, escape, ...), so none of them walks into lava.
//
// Why: production Pax, 06 Dec 2026 near 557 66 3, fought a zombie beside a lava stream during
// `defend` (after a flee and a shelter attempt), walked through the stream, burned, and died to the
// zombie with fire damage in its last seconds. Only the pathfinder (hazardStepCost) and the local
// planner avoided hazards; the executors that steer with control states did not look at the cells
// they moved into, or only at the cell straight ahead (no lava beside it, no lava under a drop).
//
// Rules, for each block column the body (0.6 wide) passes through within `reach` blocks:
//   - unloaded cells: deny
//   - a wall (feet and head solid, or a step up with no room): fine, the collision stops it
//   - feet or head in a hazard block (hazardPlan: lava, fire, magma, campfire, powder snow,
//     cactus, berry bush, wither rose, cobweb): deny
//   - stepping up onto a hazard block (magma, a campfire): deny
//   - a drop: every cell fallen through and the ground landed on must not be a hazard (lava under a
//     1 block drop), no void, and the fall damage must leave `margin` health (or at most `maxFall`
//     blocks when the caller asks for less)
//   - lava within 1 block of the landing cell (feet-1 to head+1, all 8 sides): deny unless the bot is
//     already closer to more lava where it stands (moving away is always fine)
// Already in a hazard (feet or head in lava, fire, ...): every move is allowed, getting out comes
// first. `saferDirection` picks the allowed compass direction closest to the intended one.
import { hazardOf, type Wear } from './hazardPlan.ts'

export interface GuardBlock { name: string, solid: boolean }
/** The block at integer coordinates, null when unloaded or outside the world. */
export type BlockRead = (x: number, y: number, z: number) => GuardBlock | null

export interface V3 { x: number, y: number, z: number }
export interface V2 { x: number, z: number }

export interface GuardInput {
  /** The bot's position (feet). */
  pos: V3
  /** Horizontal direction of travel (any length). */
  dir: V2
  read: BlockRead
  health: number
  wear?: Wear
  /** Blocks of travel to look at: 1 walking, 2 sprinting or jumping. Default 1. */
  reach?: number
  /** Health a fall must leave. Default 6. */
  margin?: number
  /** Longest fall allowed, blocks (default: what the margin allows). */
  maxFall?: number
}

export interface GuardVerdict {
  allow: boolean
  /** Why it is denied. */
  why?: string
  /** Where it was denied (block column). */
  at?: V2
}

const DEEPEST = 48
const HALF = 0.3

/** Lava cells within 1 block of a feet cell: the 3x3 columns, from the floor (y-1) to above the head (y+2). */
export function lavaNear (read: BlockRead, x: number, y: number, z: number): number {
  let n = 0
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 2; dy++) if (read(x + dx, y + dy, z + dz)?.name === 'lava') n++
    }
  }
  return n
}

const unit = (d: V2): V2 => { const l = Math.hypot(d.x, d.z); return l < 1e-9 ? { x: 0, z: 0 } : { x: d.x / l, z: d.z / l } }

/** Columns the body passes through within `reach` along `dir`, nearest first, without its own. */
export function columnsAhead (pos: V3, dir: V2, reach: number): V2[] {
  const u = unit(dir)
  if (!u.x && !u.z) return []
  const own = `${Math.floor(pos.x)},${Math.floor(pos.z)}`
  const seen = new Set([own])
  const out: V2[] = []
  for (let d = 0.25; d <= reach + 1e-9; d += 0.25) {
    for (const s of [0, HALF, -HALF]) {
      // the hitbox edge reaches HALF further than the centre
      const f = d + HALF
      const x = Math.floor(pos.x + u.x * f - u.z * s)
      const z = Math.floor(pos.z + u.z * f + u.x * s)
      const k = `${x},${z}`
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ x, z })
    }
  }
  return out
}

/** Whether the bot is in a hazard block now (feet or head): then any move is allowed. */
export function inHazardAt (read: BlockRead, pos: V3, wear: Wear = {}): string | null {
  const x = Math.floor(pos.x)
  const y = Math.floor(pos.y + 0.01)
  const z = Math.floor(pos.z)
  return hazardOf(read(x, y, z)?.name, wear) ?? hazardOf(read(x, y + 1, z)?.name, wear)
}

/**
 * Why entering column (x, z) from feet level y is unsafe, or null. `here` is the lava count where
 * the bot stands (lavaNear).
 */
export function columnProblem (read: BlockRead, y: number, x: number, z: number, o: { health: number, wear?: Wear, margin?: number, maxFall?: number, here: number }): string | null {
  const wear = o.wear ?? {}
  const f = read(x, y, z)
  const h = read(x, y + 1, z)
  if (!f || !h) return 'unloaded'
  let fy = y
  if (f.solid) {
    const up = read(x, y + 2, z)
    if (h.solid || !up || up.solid) return null // a wall: the collision stops it
    const ground = hazardOf(f.name, wear)
    if (ground) return `a step up onto ${ground}`
    fy = y + 1
  }
  const feet = fy === y ? f : h
  const head = read(x, fy + 1, z)
  if (!head) return 'unloaded'
  const inside = hazardOf(feet.name, wear) ?? hazardOf(head.name, wear)
  if (inside) return inside
  let land = fy
  if (!feet.solid && fy === y) {
    // walking off: what is under it
    let ground: GuardBlock | null = null
    let dy = 1
    for (; dy <= DEEPEST; dy++) {
      const b = read(x, fy - dy, z)
      if (!b) return dy > 1 ? 'a drop into the void or unloaded ground' : 'unloaded'
      const hz = hazardOf(b.name, wear)
      if (hz) return dy === 1 ? `${hz} underfoot` : `${hz} below a ${dy - 1} block drop`
      if (b.solid || /water|bubble_column/.test(b.name)) { ground = b; break }
    }
    if (!ground) return `a drop deeper than ${DEEPEST}`
    const fall = dy - 1
    land = fy - fall
    if (!/water|bubble_column/.test(ground.name)) {
      if (o.maxFall !== undefined && fall > o.maxFall) return `a ${fall} block drop`
      const damage = Math.max(0, fall - 3)
      if (damage > 0 && o.health - damage < (o.margin ?? 6)) return `a ${fall} block drop (${damage} damage at ${Math.round(o.health)} health)`
    }
  }
  const near = lavaNear(read, x, land, z)
  if (near > 0 && near >= o.here) return 'lava within a block'
  return null
}

/** The step guard: may the bot move `reach` blocks along `dir` from `pos`? */
export function stepGuard (g: GuardInput): GuardVerdict {
  const wear = g.wear ?? {}
  if (inHazardAt(g.read, g.pos, wear)) return { allow: true }
  const cols = columnsAhead(g.pos, g.dir, g.reach ?? 1)
  if (!cols.length) return { allow: true }
  const y = Math.floor(g.pos.y + 0.01)
  const here = lavaNear(g.read, Math.floor(g.pos.x), y, Math.floor(g.pos.z))
  for (const c of cols) {
    const why = columnProblem(g.read, y, c.x, c.z, { health: g.health, wear, margin: g.margin, maxFall: g.maxFall, here })
    if (why) return { allow: false, why, at: c }
  }
  return { allow: true }
}

/** The 8 compass directions, ordered by how close they are to `dir`. */
export function directionsNear (dir: V2): { dir: V2, turn: number }[] {
  const base = Math.atan2(dir.z, dir.x)
  const out: { dir: V2, turn: number }[] = []
  for (let k = 0; k < 8; k++) {
    const a = k * Math.PI / 4
    let t = Math.abs(a - base) % (2 * Math.PI)
    if (t > Math.PI) t = 2 * Math.PI - t
    out.push({ dir: { x: Math.round(Math.cos(a) * 1e6) / 1e6, z: Math.round(Math.sin(a) * 1e6) / 1e6 }, turn: t })
  }
  return out.sort((a, b) => a.turn - b.turn)
}

/**
 * The allowed direction closest to `g.dir` within `maxTurn` radians (default 90 degrees), other
 * than `g.dir` itself, or null when every one of them is unsafe.
 */
export function saferDirection (g: GuardInput, maxTurn = Math.PI / 2): V2 | null {
  for (const c of directionsNear(g.dir)) {
    if (c.turn < 0.05 || c.turn > maxTurn + 1e-6) continue
    if (stepGuard({ ...g, dir: c.dir }).allow) return c.dir
  }
  return null
}

// ---- control keys <-> world directions (Mineflayer yaw: facing (-sin yaw, -cos yaw)) ----

export interface MoveKeys { forward?: boolean, back?: boolean, left?: boolean, right?: boolean }

/** The horizontal direction the held keys move the bot, facing `yaw` (zero vector: none). */
export function keysDirection (keys: MoveKeys, yaw: number): V2 {
  const f = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
  const l = { x: f.z, z: -f.x }
  const a = (keys.forward ? 1 : 0) - (keys.back ? 1 : 0)
  const b = (keys.left ? 1 : 0) - (keys.right ? 1 : 0)
  return unit({ x: f.x * a + l.x * b, z: f.z * a + l.z * b })
}

/** The keys that move the bot along `dir` (one of 8 directions), facing `yaw`. */
export function directionKeys (dir: V2, yaw: number): Required<MoveKeys> {
  const u = unit(dir)
  const f = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
  const l = { x: f.z, z: -f.x }
  const a = u.x * f.x + u.z * f.z
  const b = u.x * l.x + u.z * l.z
  const T = 0.38
  return { forward: a > T, back: a < -T, left: b > T, right: b < -T }
}

// ---- burning: where to go (the leave_hazard reflex) ----

const FIREY = new Set(['lava', 'fire', 'soul_fire', 'campfire', 'soul_campfire', 'magma_block'])

/** Fire, lava, magma or a campfire within `r` blocks of a feet cell (feet-1 to head+1). */
export function fireNear (read: BlockRead, x: number, y: number, z: number, r = 2): boolean {
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      for (let dy = -1; dy <= 2; dy++) if (FIREY.has(read(x + dx, y + dy, z + dz)?.name ?? '')) return true
    }
  }
  return false
}

/**
 * Burning: the cells to head for within `radius`, nearest first. Water to stand or swim in puts
 * the fire out; failing that, standable cells (solid ground, open feet and head) with no fire or
 * lava within 2 blocks, so it at least stops walking through it. `fireHere`: fire or lava within
 * 2 blocks of where it stands now (otherwise there is nothing to move away from).
 */
export function burnRefuge (read: BlockRead, feet: V3, radius = 4): { water: V3[], clear: V3[], fireHere: boolean } {
  const water: (V3 & { d: number })[] = []
  const clear: (V3 & { d: number })[] = []
  const fx = Math.floor(feet.x)
  const fy = Math.floor(feet.y + 0.01)
  const fz = Math.floor(feet.z)
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -2; dy <= 1; dy++) {
        const x = fx + dx
        const y = fy + dy
        const z = fz + dz
        const d = Math.hypot(dx, dy, dz)
        if (d > radius + 0.5) continue
        const c = read(x, y, z)
        if (!c) continue
        if (/^(water|bubble_column)$/.test(c.name)) { water.push({ x, y, z, d }); continue }
        if (c.solid || hazardOf(c.name)) continue
        const head = read(x, y + 1, z)
        const below = read(x, y - 1, z)
        if (!head || head.solid || hazardOf(head.name) || !below?.solid || hazardOf(below.name)) continue
        if (d >= 2 && !fireNear(read, x, y, z)) clear.push({ x, y, z, d })
      }
    }
  }
  const strip = (a: (V3 & { d: number })[]) => a.sort((p, q) => p.d - q.d).slice(0, 24).map(({ x, y, z }) => ({ x, y, z }))
  return { water: strip(water), clear: strip(clear), fireHere: fireNear(read, fx, fy, fz) }
}

/**
 * What the burn reflex does (null: nothing). A water bucket is the water_bucket reflex's;
 * otherwise water close by, or away from the fire or lava it stands by.
 */
export function burnMove (s: { burning: boolean, hasBucket: boolean, fireResistance?: boolean, water: number, clear: number, fireHere: boolean }): 'water' | 'away' | null {
  if (!s.burning || s.fireResistance || s.hasBucket) return null
  if (s.water > 0) return 'water'
  if (s.fireHere && s.clear > 0) return 'away'
  return null
}
