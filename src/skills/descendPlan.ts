// Getting down from a height like a player, pure parts (descend.ts reads the world and drives the
// body; test/descend-plan.test.ts).
//
// Pax respawned at world spawn on 29 Nov 2026 and ended up on top of a spruce at 547 76 33 with
// no tools or blocks. The pathfinder never plans a fall of more than 3 blocks and spawn protection
// refused every leaf it planned to break, so goto, go_home and recover_drops all ended with
// "stuck at ..., N blocks left", climb_out saw open sky and did nothing, and it asked the owner
// to dig the trunk out from under it. A player walks to the edge of the canopy and drops off, or
// punches through the leaves under their feet.
//
// Fall damage (vanilla): ceil((fall - 3) * multiplier), fall measured from where the fall starts
// to where the feet land. Landing in water takes none, a slime block none (not sneaking), hay and
// honey blocks a fifth, beds half. Leaves don't soften anything. Powder snow, lava, magma, cactus
// and the other hazards (hazardPlan.ts) are never a landing.

/** What a cell is, for these plans. 'hazard' covers hazardPlan's blocks (powder snow included, which has no collision box). */
export type CellKind = 'air' | 'solid' | 'leaves' | 'log' | 'water' | 'lava' | 'hazard' | 'unknown'

export interface DCell { kind: CellKind, name?: string }

export interface Rel { dx: number, dy: number, dz: number }

/** Falls up to this far hurt nothing (vanilla safe fall distance). */
export const SAFE_FALL = 3

/** Fall damage multiplier of the block landed on (1 for anything else). */
export function landingMultiplier (name: string | undefined): number {
  switch (name) {
    case 'slime_block': return 0
    case 'hay_block':
    case 'honey_block': return 0.2
    default: return name?.endsWith('_bed') ? 0.5 : 1
  }
}

/** Damage (half hearts) of a fall of `blocks` onto `landing`; water takes none. Pure. */
export function fallDamage (blocks: number, landing?: { kind?: CellKind, name?: string }): number {
  if (landing?.kind === 'water') return 0
  const over = blocks - SAFE_FALL
  if (over <= 0) return 0
  return Math.max(0, Math.ceil(over * landingMultiplier(landing?.name)))
}

/** A fall is safe when it leaves at least `margin` health. Pure. */
export function safeFall (damage: number, health: number, margin: number): boolean {
  return damage === 0 || health - damage >= margin
}

/**
 * The pathfinder's maxDropDown for the health it has now: the longest plain fall (no water or hay
 * under it) that leaves at least `margin` health, no more than `cap` blocks, never under the
 * library's default (a fall of 3, which hurts nothing). The pathfinder counts from the feet to the
 * block landed on, one more than the fall. Pure.
 */
export function dynamicMaxDropDown (health: number, margin: number, cap: number): number {
  let fall = SAFE_FALL
  for (let d = SAFE_FALL + 1; d <= Math.max(SAFE_FALL, Math.floor(cap)); d++) {
    if (safeFall(fallDamage(d), health, margin)) fall = d
    else break
  }
  return fall + 1
}

export interface DescendSettings {
  enabled: boolean
  /** Health a drop must leave. */
  healthMargin: number
  /** Longest fall the pathfinder may plan when health allows (blocks). */
  maxDrop: number
  /** How far across to look for a landing (blocks). */
  radius: number
}

export const DESCEND_DEFAULTS: DescendSettings = { enabled: true, healthMargin: 6, maxDrop: 10, radius: 5 }

/** settings.descend (enabled, healthMargin, maxDrop, radius). Pure. */
export function descendSettings (raw: unknown): DescendSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const num = (v: unknown, lo: number, hi: number, d: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d
  const d = DESCEND_DEFAULTS
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    healthMargin: num(r.healthMargin, 1, 20, d.healthMargin),
    maxDrop: Math.round(num(r.maxDrop, 3, 40, d.maxDrop)),
    radius: Math.round(num(r.radius, 1, 12, d.radius))
  }
}

// ---------------------------------------------------------------- spawn protection

export interface Square { x: number, z: number, radius: number }

/**
 * The vanilla spawn-protection square, inferred: once a refused break (a protected zone) has been
 * recorded within the square around world spawn (radius plus `slack`, since a zone is recorded
 * where the refusal was), the whole square is no-break. Null without a spawn, with radius 0, or
 * with no refusal near it. Pure.
 */
export function spawnSquare (zones: readonly { x: number, z: number }[], spawn: { x: number, z: number } | null | undefined, radius: number, slack = 4): Square | null {
  if (!spawn || radius <= 0) return null
  const sx = Math.floor(spawn.x)
  const sz = Math.floor(spawn.z)
  const near = zones.some(z => Math.max(Math.abs(Math.floor(z.x) - sx), Math.abs(Math.floor(z.z) - sz)) <= radius + slack)
  return near ? { x: sx, z: sz, radius } : null
}

/** Inside the square (both axes, as the server checks it). Pure. */
export function inSquare (p: { x: number, z: number }, s: Square | null | undefined): boolean {
  if (!s) return false
  return Math.max(Math.abs(Math.floor(p.x) - s.x), Math.abs(Math.floor(p.z) - s.z)) <= s.radius
}

// ---------------------------------------------------------------- the plan

export interface DescendView {
  /** The cell at an offset from the feet cell (0 0 0). */
  at (dx: number, dy: number, dz: number): DCell
  health: number
  margin: number
  canDig: boolean
  /** Digging here is refused or forbidden (protected area, spawn protection, refused before). */
  noBreak? (dx: number, dy: number, dz: number): boolean
  /** How far across to look. Default 5. */
  radius?: number
  /** How far down to look. Default 32. */
  depth?: number
}

export type DescendStep =
  | { act: 'done', why: string }
  | { act: 'drop', path: Rel[], edge: Rel, landing: Rel, fall: number, damage: number, water: boolean, ground: boolean }
  | { act: 'dig', at: Rel, landing: Rel, fall: number, damage: number, ground: boolean }
  | { act: 'none', why: string }

const SIDES: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const free = (c: DCell) => c.kind === 'air'
const walkable = (c: DCell) => c.kind === 'solid' || c.kind === 'leaves' || c.kind === 'log'
const isGround = (c: DCell) => c.kind === 'solid' || c.kind === 'water'
/** A fall onto leaves or a log is still up the tree: allowed, but only when nothing better. */
const TREE_LANDING_COST = 8
const DAMAGE_COST = 3
const DIG_COST: Partial<Record<CellKind, number>> = { leaves: 1, log: 6 }

/** Where a fall down column dx/dz starting below feet height `fromDy` ends: the landing feet cell, or why not. */
function fallDown (v: DescendView, dx: number, dz: number, fromDy: number, depth: number, skip?: Rel): { landing: Rel, cell: DCell, fall: number } | { bad: string } {
  for (let dy = fromDy - 1; dy >= -depth; dy--) {
    const c = skip && skip.dx === dx && skip.dy === dy && skip.dz === dz ? { kind: 'air' as const } : v.at(dx, dy, dz)
    if (c.kind === 'air') continue
    if (c.kind === 'water') return { landing: { dx, dy, dz }, cell: c, fall: fromDy - dy }
    if (c.kind === 'lava' || c.kind === 'hazard') return { bad: `${c.name ?? c.kind} below` }
    if (c.kind === 'unknown') return { bad: 'unloaded below' }
    return { landing: { dx, dy: dy + 1, dz }, cell: c, fall: fromDy - (dy + 1) }
  }
  return { bad: 'too far down' }
}

/** Lava or a hazard right next to where the feet land (lava runs, cactus pricks). */
function hazardBeside (v: DescendView, l: Rel): boolean {
  return SIDES.some(([sx, sz]) => [0, 1].some(h => { const k = v.at(l.dx + sx, l.dy + h, l.dz + sz).kind; return k === 'lava' || k === 'hazard' }))
}

/**
 * How far it would fall straight down from its feet to the ground (solid or water), going through
 * leaves and logs as if they were not there. Pure.
 */
export function groundBelow (v: DescendView, depth = 32): number | null {
  for (let dy = -1; dy >= -depth; dy--) {
    const c = v.at(0, dy, 0)
    if (c.kind === 'water') return -dy - 1
    if (c.kind === 'solid' || c.kind === 'lava' || c.kind === 'hazard') return -dy - 1
    if (c.kind === 'unknown') return null
  }
  return null
}

/**
 * Up somewhere it can't simply walk down from: standing on leaves or a log with the ground more
 * than a safe fall below (a tree top), or on a perch with a drop of more than that on every side
 * (a pillar). Pure.
 */
export function elevated (v: DescendView): boolean {
  const depth = v.depth ?? 32
  const under = v.at(0, -1, 0)
  const g = groundBelow(v, depth)
  if ((under.kind === 'leaves' || under.kind === 'log') && (g === null || g > SAFE_FALL)) return true
  if (!walkable(under)) return false
  return SIDES.every(([sx, sz]) => {
    if (!free(v.at(sx, 0, sz))) return false
    const f = fallDown(v, sx, sz, 0, depth)
    return 'bad' in f || f.fall > SAFE_FALL
  })
}

interface Node extends Rel { steps: number, prev: Node | null }

/**
 * The cheapest way down from here: walk across the perch (leaves, logs, any standable top, a step
 * up or down at a time) to an edge and drop off it onto ground or into water, or dig out the leaf
 * or log under the feet and fall. Every fall must leave `margin` health; hazards (lava, powder
 * snow, cactus, magma, fire) are never a landing nor next to one; a fall onto more leaves is a
 * last resort (another round from there). Digging needs `canDig` and a cell that isn't `noBreak`.
 * Cost: steps walked, 3 per point of damage, 1 per leaf or 6 per log dug, 8 for a landing that is
 * still in the tree. Pure.
 */
export function planDescent (v: DescendView): DescendStep {
  if (!elevated(v)) return { act: 'done', why: 'on the ground' }
  const R = v.radius ?? 5
  const depth = v.depth ?? 32
  let best: { cost: number, step: DescendStep } | null = null
  const consider = (cost: number, step: DescendStep) => { if (!best || cost < best.cost) best = { cost, step } }
  const refused: string[] = []

  // walk across the perch, breadth first
  const key = (n: Rel) => `${n.dx},${n.dy},${n.dz}`
  const start: Node = { dx: 0, dy: 0, dz: 0, steps: 0, prev: null }
  const seen = new Set([key(start)])
  const queue: Node[] = [start]
  while (queue.length) {
    const n = queue.shift()!
    for (const [sx, sz] of SIDES) {
      const cx = n.dx + sx
      const cz = n.dz + sz
      if (Math.abs(cx) > R || Math.abs(cz) > R) continue
      // walk on: level, a step up (head room above the current cell) or a step down
      for (const h of [0, 1, -1]) {
        const ny = n.dy + h
        if (h === 1 && !free(v.at(n.dx, n.dy + 2, n.dz))) continue
        if (h === -1 && !free(v.at(cx, n.dy + 1, cz))) continue
        if (!free(v.at(cx, ny, cz)) || !free(v.at(cx, ny + 1, cz)) || !walkable(v.at(cx, ny - 1, cz))) continue
        const m: Node = { dx: cx, dy: ny, dz: cz, steps: n.steps + 1, prev: n }
        if (seen.has(key(m))) break
        seen.add(key(m))
        queue.push(m)
        break
      }
      // or drop off the edge: feet and head free beside, nothing to stand on just below
      if (!free(v.at(cx, n.dy, cz)) || !free(v.at(cx, n.dy + 1, cz)) || !free(v.at(cx, n.dy - 1, cz))) continue
      const f = fallDown(v, cx, cz, n.dy, depth)
      if ('bad' in f) { refused.push(f.bad); continue }
      const damage = fallDamage(f.fall, f.cell)
      if (!safeFall(damage, v.health, v.margin)) { refused.push(`a ${f.fall} block fall (${damage} damage)`); continue }
      if (hazardBeside(v, f.landing)) { refused.push('a hazard by the landing'); continue }
      const ground = isGround(f.cell)
      const path: Rel[] = []
      for (let p: Node | null = n; p && p.prev; p = p.prev) path.unshift({ dx: p.dx, dy: p.dy, dz: p.dz })
      consider(n.steps + 1 + damage * DAMAGE_COST + (ground ? 0 : TREE_LANDING_COST),
        { act: 'drop', path, edge: { dx: cx, dy: n.dy, dz: cz }, landing: f.landing, fall: f.fall, damage, water: f.cell.kind === 'water', ground })
    }
  }

  // or dig through what it stands on
  const under = v.at(0, -1, 0)
  const digCost = DIG_COST[under.kind]
  if (digCost !== undefined) {
    if (!v.canDig) refused.push('digging is off')
    else if (v.noBreak?.(0, -1, 0)) refused.push(`can't break the ${under.name ?? under.kind} here (protected)`)
    else {
      const at = { dx: 0, dy: -1, dz: 0 }
      const f = fallDown(v, 0, 0, 0, depth, at)
      if ('bad' in f) refused.push(f.bad)
      else {
        const damage = fallDamage(f.fall, f.cell)
        if (safeFall(damage, v.health, v.margin) && !hazardBeside(v, f.landing)) {
          const ground = isGround(f.cell)
          consider(digCost + damage * DAMAGE_COST + (ground ? 0 : TREE_LANDING_COST), { act: 'dig', at, landing: f.landing, fall: f.fall, damage, ground })
        } else refused.push(`digging down means a ${f.fall} block fall`)
      }
    }
  }

  if (best) return (best as { step: DescendStep }).step
  const why = [...new Set(refused)].slice(0, 3).join(', ')
  return { act: 'none', why: `no safe way down within ${R} blocks${why ? ` (${why})` : ''}` }
}
