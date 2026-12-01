// Getting unstuck, pure parts: the reflexes' stuck watchdog runs the ladder, the local planner
// (localPlan.ts) does the moving, and a sealed pit at night is where it stays.
//
// Pax sat for four hours at 522 86 158 on 29 Nov 2026: a night bunker 3 blocks down by a pond,
// water above the lid. climb_out refused to dig into the water ("liquid above"), the box check saw
// no lid once the shaft was flooded (water is no block), and go_home handed the pathfinder a
// 1x1 water-filled shaft it can neither swim up (no move up in liquid) nor dig out of (it never
// breaks a block that touches water): 300 s, fail, again, for hours. Every other job (wood, a
// trip, seeds) failed from the same hole.

/** What a block cell is, for these plans. */
export type Cell = 'solid' | 'air' | 'water' | 'lava' | 'unknown'

// ---------------------------------------------------------------- sheltering at night

export interface PitView {
  /** The 4 cells beside the feet then the 4 beside the head. */
  sides: readonly Cell[]
  /** Straight up from the feet: [feet, head, head + 1, ...] (at least 5). */
  column: readonly Cell[]
  night: boolean
}

/**
 * Sealed in a pit at night (walls all round at the feet and head, a lid 1-3 above the head, not
 * flooded): the safest place there is, so it stays (Pax climbed out at night and was killed twice
 * in 10 minutes). Every other hole is the local planner's (localPlan.ts). Pure.
 */
export function sheltered (v: PitView): boolean {
  if (!v.night) return false
  const walled = v.sides.length >= 8 && v.sides.slice(0, 8).every(c => c === 'solid')
  if (!walled || v.column[0] === 'water' || v.column[1] === 'water') return false
  for (let dy = 2; dy <= 4; dy++) if (v.column[dy] === 'solid') return true
  return false
}

// ---------------------------------------------------------------- the stuck watchdog

export type UnstickStepName = 'move' | 'walk' | 'report'
export const UNSTICK_STEPS: readonly UnstickStepName[] = ['move', 'walk', 'report']

export interface UnstickSettings {
  enabled: boolean
  /** No move beyond `radius` for this long, ms. */
  stuckMs: number
  /** Blocks it may move and still count as in the same spot. */
  radius: number
  /** Failed actions in that time needed (and more failures than successes). */
  failures: number
  /** Gap between two steps of the ladder, ms. */
  stepMs: number
  /** Tell the owner at most this often, ms. */
  reportMs: number
  /**
   * The n-th success in a row of the same action with the same result in one spot, and every one
   * after it, counts as a failure: it did nothing (0 = off). Pax "fled" 4643 times from a sealed
   * pit, every run a success without a step, and the watchdog never fired.
   */
  noopRepeats: number
}

export const UNSTICK_DEFAULTS: UnstickSettings = { enabled: true, stuckMs: 10 * 60_000, radius: 3, failures: 3, stepMs: 30_000, reportMs: 60 * 60_000, noopRepeats: 3 }

/** settings.unstick (minutes, radius, failures, stepSeconds, reportMinutes, noopRepeats, enabled). */
export function unstickSettings (raw: unknown): UnstickSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const num = (v: unknown, lo: number, hi: number, d: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d
  const d = UNSTICK_DEFAULTS
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    stuckMs: num(r.minutes, 1, 240, d.stuckMs / 60_000) * 60_000,
    radius: num(r.radius, 1, 32, d.radius),
    failures: Math.round(num(r.failures, 0, 100, d.failures)),
    stepMs: num(r.stepSeconds, 5, 3600, d.stepMs / 1000) * 1000,
    reportMs: num(r.reportMinutes, 1, 1440, d.reportMs / 60_000) * 60_000,
    noopRepeats: Math.round(num(r.noopRepeats, 0, 1000, d.noopRepeats))
  }
}

export interface StuckWatch {
  /** Where it has been since `since`. */
  anchor: { x: number, y: number, z: number } | null
  since: number
  failures: number
  successes: number
  /** Next ladder step (index into the ladder). */
  level: number
  /** No step before this. */
  nextAt: number
  lastReportAt: number
  /** The last success ("action|message") and how many times in a row it came back the same. */
  lastOk?: string | null
  sameOk?: number
  /** Successes that changed nothing, counted with the failures. */
  noops?: number
}

export function newStuckWatch (): StuckWatch {
  return { anchor: null, since: 0, failures: 0, successes: 0, level: 0, nextAt: 0, lastReportAt: -Infinity, lastOk: null, sameOk: 0, noops: 0 }
}

/** A position sample: moving beyond the radius starts the watch over. Pure. */
export function noteStuckSample (w: StuckWatch, pos: { x: number, y: number, z: number }, now: number, s: UnstickSettings): StuckWatch {
  const a = w.anchor
  if (!a || Math.hypot(pos.x - a.x, pos.y - a.y, pos.z - a.z) > s.radius) {
    return { ...w, anchor: { x: pos.x, y: pos.y, z: pos.z }, since: now, failures: 0, successes: 0, level: 0, nextAt: 0, lastOk: null, sameOk: 0, noops: 0 }
  }
  return w
}

/**
 * An action ended (not the unstick ones). `key` ("action|message") tells a success that repeats
 * the one before it exactly: from the `noopRepeats`-th such success in a row (in this spot: moving
 * starts the watch over) each counts as a failure, since it changed nothing. Pure.
 */
export function noteStuckResult (w: StuckWatch, ok: boolean, key?: string, s: Pick<UnstickSettings, 'noopRepeats'> = UNSTICK_DEFAULTS): StuckWatch {
  if (!ok) return { ...w, failures: w.failures + 1, lastOk: null, sameOk: 0 }
  const same = key !== undefined && key === w.lastOk ? (w.sameOk ?? 1) + 1 : 1
  const next = { ...w, lastOk: key ?? null, sameOk: same }
  if (s.noopRepeats > 0 && key !== undefined && same >= s.noopRepeats) return { ...next, failures: w.failures + 1, noops: (w.noops ?? 0) + 1 }
  return { ...next, successes: w.successes + 1 }
}

/**
 * The ladder for now: the local planner (out of water, down from a perch, up to the sky), a short
 * walk, a report. A bot that can walk around freely (localPlan.situation: not in water, not up a
 * tree, room to walk) only walks: a planner run there would dig through a roof, and the status
 * alert already tells the owner.
 */
export function unstickLadder (free: boolean): UnstickStepName[] {
  return free ? ['walk'] : [...UNSTICK_STEPS]
}

export interface StuckNow {
  /** Sealed in at night on purpose (a bunker): not stuck. */
  sheltering: boolean
  /** Free to walk around: dry, not up a tree, room to walk (default false). */
  free?: boolean
  /** Sleeping, dead, or an unstick step running. */
  busy: boolean
}

/**
 * The step to run now, or null. Stuck: in the same spot (radius) for stuckMs with at least
 * `failures` failed actions and more failures than successes. Steps go up the ladder one per
 * stepMs; the report is skipped while one was sent within reportMs; after the last step it
 * starts over at the bottom. Pure.
 */
export function unstickDue (w: StuckWatch, now: number, s: UnstickSettings, n: StuckNow): UnstickStepName | null {
  if (!s.enabled || !w.anchor || n.busy || n.sheltering) return null
  if (now - w.since < s.stuckMs) return null
  if (w.failures < s.failures || w.failures <= w.successes) return null
  if (now < w.nextAt) return null
  const ladder = unstickLadder(n.free ?? false)
  for (let i = 0; i < ladder.length; i++) {
    const step = ladder[(w.level + i) % ladder.length]!
    if (step === 'report' && now - w.lastReportAt < s.reportMs) continue
    return step
  }
  return null
}

/** After running `step`: next one up the ladder after stepMs. Pure. */
export function afterUnstick (w: StuckWatch, step: UnstickStepName, now: number, s: UnstickSettings, free = false): StuckWatch {
  const ladder = unstickLadder(free)
  const i = ladder.indexOf(step)
  return {
    ...w,
    level: (i < 0 ? w.level : i + 1) % ladder.length,
    nextAt: now + s.stepMs,
    ...(step === 'report' ? { lastReportAt: now } : {})
  }
}

/** "stone stone dirt / ..." a compact picture of the cells around the feet, layer by layer from below. Pure. */
export function describeSurroundings (layers: readonly (readonly string[])[], from: number): string {
  return layers.map((row, i) => `y${from + i}: ${row.join(' ')}`).join(' | ')
}
