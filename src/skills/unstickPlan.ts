// Getting unstuck, pure parts (survival.ts climbs, the reflexes' stuck watchdog runs the ladder).
//
// Pax sat for four hours at 522 86 158 on 29 Nov 2026: a night bunker 3 blocks down by a pond,
// water above the lid. climb_out refused to dig into the water ("liquid above"), the box check saw
// no lid once the shaft was flooded (water is no block), and go_home handed the pathfinder a
// 1x1 water-filled shaft it can neither swim up (no move up in liquid) nor dig out of (it never
// breaks a block that touches water): 300 s, fail, again, for hours. Every other job (wood, a
// trip, seeds) failed from the same hole.

/** What a block cell is, for these plans. */
export type Cell = 'solid' | 'air' | 'water' | 'lava' | 'unknown'

const free = (c: Cell | undefined) => c === 'air' || c === 'unknown'
const wet = (c: Cell | undefined) => c === 'water'

// ---------------------------------------------------------------- pits and shafts

export interface PitView {
  /** The 4 cells beside the feet then the 4 beside the head. */
  sides: readonly Cell[]
  /** Straight up from the feet: [feet, head, head + 1, ...] (at least 5). */
  column: readonly Cell[]
  night: boolean
  /** Inside the bunker it dug itself (below its opening, bunkerMark). */
  inBunker?: boolean
}

export type PitSituation = { act: 'none' | 'climb' | 'stay', why: string }

/**
 * Whether to get out of a hole before walking. A flooded shaft (walls all round, water at the
 * feet or head) is no shelter: climb, day or night. A sealed box (lid 1-3 above the head) is the
 * safest place at night (stay), climb by day. A pit open to the sky that it can't step out of
 * (walls at the head too): climb. Its own bunker by day: climb, whatever the walls look like
 * now. Pure.
 */
export function pitSituation (v: PitView): PitSituation {
  const walled = v.sides.length >= 8 && v.sides.slice(0, 8).every(c => c === 'solid')
  const flooded = wet(v.column[0]) || wet(v.column[1])
  if (walled && flooded) return { act: 'climb', why: 'in a flooded shaft' }
  let lid: number | null = null
  for (let dy = 2; dy <= 4; dy++) if (v.column[dy] === 'solid') { lid = dy - 1; break }
  if (walled && lid !== null) return v.night ? { act: 'stay', why: 'sealed in a pit at night' } : { act: 'climb', why: 'sealed in a pit' }
  if (v.inBunker && !v.night) return { act: 'climb', why: 'still in my bunker' }
  if (walled && !flooded) {
    // walls beside the head too, nothing to step up onto: a hole the pathfinder may not get out of
    return { act: 'climb', why: 'in a pit I can\'t step out of' }
  }
  return { act: 'none', why: '' }
}

export interface BunkerMark {
  /** The cell it stood in before digging down (the opening). */
  x: number
  y: number
  z: number
  /** When it dug in, ms. */
  at: number
}

/** Older bunker marks are dropped (a night and then some). */
export const BUNKER_MARK_MS = 12 * 3_600_000

/** Whether a position is inside a bunker: the shaft under the opening, below it. Pure. */
export function inBunker (pos: { x: number, y: number, z: number }, mark: BunkerMark | null | undefined, now: number): boolean {
  if (!mark || now - mark.at > BUNKER_MARK_MS || now < mark.at - 60_000) return false
  return Math.floor(pos.x) === mark.x && Math.floor(pos.z) === mark.z && pos.y < mark.y - 0.5 && pos.y > mark.y - 8
}

// ---------------------------------------------------------------- climbing out

export interface SideView {
  /** The cell beside the feet, beside the head, and above that. */
  feet: Cell
  head: Cell
  above: Cell
}

/** Whether it can walk or step out sideways: a free side (feet and head), or a step (solid at the feet, free above it, and room above its own head). Pure. */
export function canStepOut (sides: readonly SideView[], aboveHead: Cell): boolean {
  return sides.some(s => (free(s.feet) && free(s.head)) || (s.feet === 'solid' && free(s.head) && free(s.above) && free(aboveHead)))
}

export interface ClimbView {
  /** Straight up from the feet: [feet, head, head + 1, ...]. */
  column: readonly Cell[]
  /** canStepOut. */
  stepOut: boolean
  /** Carries a block to pillar with. */
  blocks: boolean
  canDig: boolean
  /** The way up is in a protected area. */
  protectedAbove?: boolean
  /** Air left, of 20. */
  oxygen: number
  /** Dig into water above when there is no other way (climbOut.intoWater). */
  intoWater: boolean
  /** Air needed to dig into water (climbOut.intoWaterAir). */
  intoWaterAir?: number
}

export type ClimbStep =
  | { act: 'done' }
  | { act: 'swim', why: string }
  | { act: 'dig', dy: number, intoWater?: true }
  | { act: 'stair', why: string }
  | { act: 'pillar' }
  | { act: 'fail', why: string }

/**
 * One step of climb_out. In water: swim up and out (never "out in the open" from the bottom of a
 * flooded shaft). Sky open above, out of liquid, and a side to step out to: done. A block in the
 * way above: dig it, unless lava is above it (carve a stair sideways instead) or water is (dig
 * into it with enough air when intoWater, else a stair); then pillar with a block, or carve a
 * stair without one. Pure.
 */
export function climbStep (v: ClimbView): ClimbStep {
  const c = v.column
  if (wet(c[0]) || wet(c[1])) return { act: 'swim', why: 'in water' }
  if (c[0] === 'lava' || c[1] === 'lava') return { act: 'stair', why: 'lava here' }
  const roofed = c.slice(2).some(x => x === 'solid')
  const block = [1, 2].find(dy => c[dy] === 'solid')
  if (!roofed && block === undefined && v.stepOut) return { act: 'done' }
  if (block !== undefined) {
    if (!v.canDig) return { act: 'fail', why: 'a block is in the way above and I may not dig' }
    if (v.protectedAbove) return { act: 'fail', why: 'the way up is in a protected area' }
    const over = c[block + 1]
    if (over === 'lava') return { act: 'stair', why: 'lava above' }
    if (wet(over)) {
      if (v.intoWater && v.oxygen >= (v.intoWaterAir ?? 15)) return { act: 'dig', dy: block, intoWater: true }
      return { act: 'stair', why: 'water above' }
    }
    return { act: 'dig', dy: block }
  }
  return v.blocks ? { act: 'pillar' } : { act: 'stair', why: 'no blocks to pillar with' }
}

// ---------------------------------------------------------------- digging out sideways

/**
 * The side to tunnel out of: the one with the most free cells (feet and head, nearest first,
 * weighted) before water or lava, solid cells cost a dig each. Null when every side has liquid
 * right next to it. `rays[i][d]` is the view `d + 1` blocks out on side i. Pure.
 */
export function openSide (rays: readonly (readonly { feet: Cell, head: Cell }[])[]): number | null {
  let best: number | null = null
  let bestScore = -Infinity
  rays.forEach((ray, i) => {
    let score = 0
    for (let d = 0; d < ray.length; d++) {
      const r = ray[d]!
      if (r.feet === 'lava' || r.head === 'lava' || wet(r.feet) || wet(r.head)) { if (d === 0) score = -Infinity; break }
      const w = 1 / (d + 1)
      score += (free(r.feet) ? 2 : -1) * w + (free(r.head) ? 2 : -1) * w
    }
    if (score > bestScore) { bestScore = score; best = i }
  })
  return bestScore === -Infinity ? null : best
}

// ---------------------------------------------------------------- the stuck watchdog

export type UnstickStepName = 'get_down' | 'climb_out' | 'dig_out' | 'swim_up' | 'walk' | 'report'
export const UNSTICK_STEPS: readonly UnstickStepName[] = ['climb_out', 'dig_out', 'swim_up', 'walk', 'report']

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
}

export const UNSTICK_DEFAULTS: UnstickSettings = { enabled: true, stuckMs: 10 * 60_000, radius: 3, failures: 3, stepMs: 30_000, reportMs: 60 * 60_000 }

/** settings.unstick (minutes, radius, failures, stepSeconds, reportMinutes, enabled). */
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
    reportMs: num(r.reportMinutes, 1, 1440, d.reportMs / 60_000) * 60_000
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
}

export function newStuckWatch (): StuckWatch {
  return { anchor: null, since: 0, failures: 0, successes: 0, level: 0, nextAt: 0, lastReportAt: -Infinity }
}

/** A position sample: moving beyond the radius starts the watch over. Pure. */
export function noteStuckSample (w: StuckWatch, pos: { x: number, y: number, z: number }, now: number, s: UnstickSettings): StuckWatch {
  const a = w.anchor
  if (!a || Math.hypot(pos.x - a.x, pos.y - a.y, pos.z - a.z) > s.radius) {
    return { ...w, anchor: { x: pos.x, y: pos.y, z: pos.z }, since: now, failures: 0, successes: 0, level: 0, nextAt: 0 }
  }
  return w
}

/** An action ended (not the unstick ones). Pure. */
export function noteStuckResult (w: StuckWatch, ok: boolean): StuckWatch {
  return ok ? { ...w, successes: w.successes + 1 } : { ...w, failures: w.failures + 1 }
}

/**
 * The ladder for now: in water, swimming up comes first. Not confined (it could step out, no pit,
 * no water: a bot standing at home while its chores fail) only the short walk: climbing out
 * there would dig through a roof, and the status alert already tells the owner. Up a tree or on
 * a perch (descendPlan.elevated), getting down comes first: climbing out to the sky does nothing
 * on a tree top (Pax, spawn spruce, 29 Nov 2026).
 */
export function unstickLadder (inWater: boolean, confined = true, elevated = false): UnstickStepName[] {
  const base: UnstickStepName[] = !confined && !inWater
    ? ['walk']
    : inWater ? ['swim_up', ...UNSTICK_STEPS.filter(s => s !== 'swim_up')] : [...UNSTICK_STEPS]
  return elevated && !inWater ? ['get_down', ...base] : base
}

export interface StuckNow {
  /** Sealed in at night on purpose (a bunker): not stuck. */
  sheltering: boolean
  inWater: boolean
  /** In a hole or shaft, or boxed in so it can't step out (default true). */
  confined?: boolean
  /** Up a tree or on a perch it can't walk down from (default false). */
  elevated?: boolean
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
  const ladder = unstickLadder(n.inWater, n.confined ?? true, n.elevated ?? false)
  for (let i = 0; i < ladder.length; i++) {
    const step = ladder[(w.level + i) % ladder.length]!
    if (step === 'report' && now - w.lastReportAt < s.reportMs) continue
    return step
  }
  return null
}

/** After running `step`: next one up the ladder after stepMs. Pure. */
export function afterUnstick (w: StuckWatch, step: UnstickStepName, now: number, s: UnstickSettings, inWater: boolean, confined = true, elevated = false): StuckWatch {
  const ladder = unstickLadder(inWater, confined, elevated)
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
