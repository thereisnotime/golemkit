// Falls and spawn protection, pure parts (descend.ts sets the pathfinder up with them; the local
// planner, localPlan.ts, plans the way down; test/descend-plan.test.ts).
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

/** Natural regeneration needs this much food (vanilla); below it health lost to a fall stays lost. */
export const REGEN_FOOD = 18
/** Pathfinder cost per point of fall damage while health comes back. */
export const FALL_DAMAGE_COST = 4
/** ...and while it doesn't (food under REGEN_FOOD): a point lost for good is worth a long walk round. */
export const FALL_DAMAGE_COST_NO_REGEN = 16
/** Without regeneration, hurting drops stop this far above the health margin. */
export const NO_REGEN_RESERVE = 6

export interface DropPolicy {
  /** The pathfinder's maxDropDown (feet to the block landed on). */
  maxDropDown: number
  /** Pathfinder cost per point of fall damage. */
  damageCost: number
}

/**
 * How far the pathfinder may drop and what a point of fall damage costs it, for the health and
 * food it has now. With regeneration: dynamicMaxDropDown and a small cost. Without it (food under
 * 18) every point is gone for good, and a path is planned once with drops each checked against
 * the health at the start: Pax took 6 falls from 17 to 9 health on a hungry walk down a hill on
 * 10 Dec 2026 and walked into deep water at 9. So without regeneration a drop may cost one point
 * at most, only while health stays NO_REGEN_RESERVE above the margin, and each point costs four
 * times as much (the walk round wins). Pure.
 */
export function dropPolicy (health: number, food: number, s: DescendSettings): DropPolicy {
  if (!s.enabled) return { maxDropDown: SAFE_FALL + 1, damageCost: FALL_DAMAGE_COST }
  if (food >= REGEN_FOOD) return { maxDropDown: dynamicMaxDropDown(health, s.healthMargin, s.maxDrop), damageCost: FALL_DAMAGE_COST }
  const cap = Math.min(s.maxDrop, SAFE_FALL + 1)
  return { maxDropDown: dynamicMaxDropDown(health, s.healthMargin + NO_REGEN_RESERVE, cap), damageCost: FALL_DAMAGE_COST_NO_REGEN }
}

export interface DescendSettings {
  enabled: boolean
  /** Health a drop must leave. */
  healthMargin: number
  /** Longest fall the pathfinder may plan when health allows (blocks). */
  maxDrop: number
}

export const DESCEND_DEFAULTS: DescendSettings = { enabled: true, healthMargin: 6, maxDrop: 10 }

/** settings.descend (enabled, healthMargin, maxDrop). Pure. */
export function descendSettings (raw: unknown): DescendSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const num = (v: unknown, lo: number, hi: number, d: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d
  const d = DESCEND_DEFAULTS
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    healthMargin: num(r.healthMargin, 1, 20, d.healthMargin),
    maxDrop: Math.round(num(r.maxDrop, 3, 40, d.maxDrop))
  }
}

// ---------------------------------------------------------------- spawn protection

export interface Square { x: number, z: number, radius: number }

/**
 * The vanilla spawn-protection square, inferred: once a refused break (a protected zone) has been
 * recorded within the square around world spawn (radius plus `slack`, since a zone is recorded
 * where the refusal was), the whole square is no-break. Null without a spawn, with radius 0, or
 * with no refusal near it. A break the server let through inside the square (`allowed`) proves
 * the guess wrong (no spawn protection there, a smaller radius, a moved spawn, no operators on a
 * vanilla server): null then too. Pax took 543 84 67 for spawn protection from one refusal 16
 * blocks off the spawn and sat boxed in for 130 minutes in a pit the server had let it dig. Pure.
 */
export function spawnSquare (zones: readonly { x: number, z: number }[], spawn: { x: number, z: number } | null | undefined, radius: number, slack = 4, allowed: readonly { x: number, z: number }[] = []): Square | null {
  if (!spawn || radius <= 0) return null
  const sx = Math.floor(spawn.x)
  const sz = Math.floor(spawn.z)
  const near = zones.some(z => Math.max(Math.abs(Math.floor(z.x) - sx), Math.abs(Math.floor(z.z) - sz)) <= radius + slack)
  if (!near) return null
  const sq = { x: sx, z: sz, radius }
  return allowed.some(a => inSquare(a, sq)) ? null : sq
}

/** Inside the square (both axes, as the server checks it). Pure. */
export function inSquare (p: { x: number, z: number }, s: Square | null | undefined): boolean {
  if (!s) return false
  return Math.max(Math.abs(Math.floor(p.x) - s.x), Math.abs(Math.floor(p.z) - s.z)) <= s.radius
}
