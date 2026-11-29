// Boxed in: solid on all four sides at the feet and at the head, with a lid a few blocks up. That is
// what a bunker leaves when something interrupts it before it climbs out: Pax sat sealed 3 blocks
// down for an hour while go_home timed out every 5 minutes (28 Nov 2026). A room in a house has an
// open side, so it doesn't count; travel climbs out of a box first.

/** sides: the 4 cells next to the feet then the 4 next to the head, true when solid. roofDy: blocks to the first solid block above the head, or null. */
export function boxedIn (sides: readonly boolean[], roofDy: number | null, maxRoof = 3): boolean {
  if (roofDy === null || roofDy > maxRoof) return false
  return sides.length >= 8 && sides.slice(0, 8).every(Boolean)
}

/** What to do about a box before walking: climb out by day; at night the sealed pit is the safest place (Pax climbed out at night and was killed twice in 10 minutes). */
export function pitAction (boxed: boolean, night: boolean): 'none' | 'climb' | 'stay' {
  if (!boxed) return 'none'
  return night ? 'stay' : 'climb'
}

export interface ClimbHomeSettings {
  /** Home this many blocks or more straight above (within `near` blocks across): climb first. 0 = never. */
  below: number
  /** Across distance that counts as straight below. */
  near: number
  /** Give up climbing after this many blocks. */
  max: number
}
export const CLIMB_HOME_DEFAULTS: ClimbHomeSettings = { below: 6, near: 8, max: 96 }

export function climbHomeSettings (raw: unknown): ClimbHomeSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const num = (v: unknown, lo: number, hi: number, d: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : d
  return { below: num(r.climbBelow, 0, 128, CLIMB_HOME_DEFAULTS.below), near: num(r.climbNear, 1, 32, CLIMB_HOME_DEFAULTS.near), max: num(r.climbMax, 8, 256, CLIMB_HOME_DEFAULTS.max) }
}

/**
 * Home straight above, out of the pathfinder's reach: climb up (dig and pillar to open sky) before
 * walking. Pax sat 54 blocks under its home in a flooded shaft for ten hours: every go_home
 * stopped "1 block away" (measured across, not up), and climb_out gave up at 32 blocks. Pure.
 */
export function climbForHome (pos: { x: number, y: number, z: number }, home: { x: number, y: number, z: number }, s: ClimbHomeSettings): boolean {
  if (s.below <= 0) return false
  return Math.hypot(home.x - pos.x, home.z - pos.z) <= s.near && home.y - pos.y >= s.below
}
