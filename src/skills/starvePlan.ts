// Starving at a poor home (pure, unit tested in test/starve-plan.test.ts). keep_fed's ladder keeps
// a starving bot near home: rings wider than riskyRingsFrom are not started at food 6 or less, and
// far food places are skipped for the closest sure food. At a home with no food around (a snowy
// grove: no grass for seeds, frozen water, few rabbits) that means sitting at home at food 0 until a
// mob finishes it off. After `widenMinutes` starving at home with nothing left on the ladder it
// widens the hunt (the food floor and gear rule are lifted, starvingRange too, and extraRings are
// added); after `relocateMinutes` it starts over somewhere else (start_over), unless crops are
// growing on its farm.
//
// Here: the settings (settings.starve, per-key fallback from the starve.* toggles), the clock
// (noteStarve) and the decision (starveStep). keep_fed feeds them and acts on the answer.

import { toggleSettings } from '../core/toggles.ts'

/** settings.starve. The type, range and description of every key live in the starve.* toggles. */
export interface StarveSettings {
  enabled: boolean
  /** Food at or below this counts as starving for the clock. */
  food: number
  /** Starving at home this long with nothing left to try: widen the hunt. */
  widenMinutes: number
  /** Rings added to keep_fed's rings while widened. */
  extraRings: number[]
  /** Start over somewhere else after relocateMinutes. */
  relocate: boolean
  /** Starving at home this long with nothing left to try: start over. */
  relocateMinutes: number
  /** At most one starvation start-over in this many hours. */
  relocateCooldownHours: number
  /** Within this many blocks of home counts as at home. */
  homeRadius: number
}

export const STARVE_DEFAULTS: StarveSettings = {
  enabled: true,
  food: 2,
  widenMinutes: 8,
  extraRings: [800, 1000],
  relocate: true,
  relocateMinutes: 30,
  relocateCooldownHours: 24,
  homeRadius: 64
}

/** settings.starve with per-key fallback. */
export function starveSettings (raw: unknown): StarveSettings {
  return toggleSettings('starve', raw, STARVE_DEFAULTS)
}

/** What keep_fed remembers about starving (in its ladder memory). */
export interface StarveState {
  /** Since when it has been starving at home with nothing left to try (epoch ms). */
  since?: number
  /** When it last started over because it was starving. */
  relocatedAt?: number
}

export interface StarveFacts {
  now: number
  food: number
  /** Within homeRadius of home (in its dimension). */
  atHome: boolean
  /** The food ladder has nothing left to try (no step, or only telling the owner). */
  ladderEmpty: boolean
}

/**
 * The clock: starts when it is starving (food at or below `food`) at home with an empty ladder,
 * keeps running while that holds, and stops as soon as it isn't (it ate, left home, or the ladder
 * found something to try). relocatedAt is kept. Pure.
 */
export function noteStarve (st: StarveState, f: StarveFacts, s: Pick<StarveSettings, 'enabled' | 'food'>): StarveState {
  const on = s.enabled && f.food <= s.food && f.atHome && f.ladderEmpty
  if (on) return st.since !== undefined ? st : { ...st, since: f.now }
  return st.since === undefined ? st : { ...(st.relocatedAt !== undefined ? { relocatedAt: st.relocatedAt } : {}) }
}

export interface StarveStepFacts {
  now: number
  /** Crops planted on its farm that are not ripe yet: food is coming, so no start-over. */
  growing: boolean
  /** A start-over is under way already. */
  startingOver: boolean
  /** The start_over behaviour is there to carry one out. */
  canRelocate: boolean
}

export type StarveStep =
  | { do: 'none', why: string }
  | { do: 'widen', why: string }
  | { do: 'relocate', why: string }

/**
 * What to do about starving at home: nothing while the clock is off or under widenMinutes; widen
 * the hunt from widenMinutes; start over from relocateMinutes (with relocate on, start_over there,
 * no crops growing, no start-over under way and none for starving in relocateCooldownHours). Pure.
 */
export function starveStep (st: StarveState, f: StarveStepFacts, s: StarveSettings): StarveStep {
  if (!s.enabled) return { do: 'none', why: 'off' }
  if (st.since === undefined) return { do: 'none', why: 'not starving at home' }
  if (f.startingOver) return { do: 'none', why: 'starting over already' }
  const min = (f.now - st.since) / 60_000
  const cooled = st.relocatedAt === undefined || f.now - st.relocatedAt >= s.relocateCooldownHours * 3_600_000
  if (s.relocate && min >= s.relocateMinutes && f.canRelocate && !f.growing && cooled) {
    return { do: 'relocate', why: `starving at home for ${Math.round(min)} minutes with no food to get around it` }
  }
  if (min >= s.widenMinutes) return { do: 'widen', why: `starving at home for ${Math.round(min)} minutes: hunting further out` }
  return { do: 'none', why: `starving at home for ${Math.round(min)} minutes` }
}

/** keep_fed's rings with the extra rings while widened, sorted, no duplicates. Pure. */
export function widenedRings (rings: readonly number[], extra: readonly number[]): number[] {
  return [...new Set([...rings, ...extra])].sort((a, b) => a - b)
}
