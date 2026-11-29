// Scorecards and baseline comparison for scenario runs (docs/guide/scenarios.md). Pure.
import { CATEGORIES, type Baseline, type Category, type CategoryScore, type ScenarioResult, type Scorecard } from './types.ts'

const mean = (xs: number[]): number | null => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null
const round = (n: number | null, d = 1): number | null => n === null ? null : Math.round(n * 10 ** d) / 10 ** d

export function categoryScore (category: Category, results: readonly ScenarioResult[]): CategoryScore {
  const mine = results.filter(r => r.category === category)
  const measured = mine.filter(r => !r.error)
  const passed = measured.filter(r => r.passed)
  const failedKinds: Record<string, number> = {}
  for (const r of measured) if (!r.passed) failedKinds[r.kind] = (failedKinds[r.kind] ?? 0) + 1
  return {
    category,
    runs: measured.length,
    passed: passed.length,
    passRate: measured.length ? round(passed.length / measured.length, 3) : null,
    meanTimeS: round(mean(passed.map(r => r.timeToGoalS).filter((t): t is number => t !== null))),
    meanDamage: round(mean(measured.map(r => r.damageTaken))),
    deaths: measured.reduce((a, r) => a + r.deaths, 0),
    meanStuckS: round(mean(measured.map(r => r.stuckS))),
    errors: mine.length - measured.length,
    failedKinds
  }
}

/** One score per category that has results. */
export function scorecard (results: readonly ScenarioResult[]): Scorecard {
  const out: Scorecard = {}
  for (const c of CATEGORIES) if (results.some(r => r.category === c)) out[c] = categoryScore(c, results)
  return out
}

export interface CompareOptions {
  /** A category regresses when its pass rate falls by more than this (0..1). */
  maxDrop: number
  /** Fewer measured runs than this on either side: reported, never a regression (too noisy). */
  minRuns: number
}

export const COMPARE_DEFAULTS: CompareOptions = { maxDrop: 0.2, minRuns: 2 }

export interface CategoryComparison {
  category: Category
  baseline: number | null
  now: number | null
  /** now - baseline, pass rate; null when one side has no runs. */
  delta: number | null
  regressed: boolean
  improved: boolean
  note: string
}

/** Each category in `card` against the baseline's. */
export function compareToBaseline (card: Scorecard, baseline: Baseline | null, opts: Partial<CompareOptions> = {}): CategoryComparison[] {
  const o = { ...COMPARE_DEFAULTS, ...opts }
  const out: CategoryComparison[] = []
  for (const c of CATEGORIES) {
    const now = card[c]
    if (!now) continue
    const base = baseline?.categories[c]
    if (!base || base.passRate === null) {
      out.push({ category: c, baseline: null, now: now.passRate, delta: null, regressed: false, improved: false, note: 'no baseline' })
      continue
    }
    if (now.passRate === null) {
      out.push({ category: c, baseline: base.passRate, now: null, delta: null, regressed: false, improved: false, note: 'no measured runs (harness errors only)' })
      continue
    }
    const delta = round(now.passRate - base.passRate, 3)!
    const enough = now.runs >= o.minRuns && base.runs >= o.minRuns
    const regressed = enough && delta < -o.maxDrop - 1e-9
    const improved = enough && delta > 1e-9
    const note = !enough ? `too few runs to judge (${now.runs} now, ${base.runs} in the baseline, need ${o.minRuns})`
      : regressed ? `pass rate fell ${pct(-delta)} (more than the allowed ${pct(o.maxDrop)})`
        : delta < 0 ? `pass rate fell ${pct(-delta)}, within the allowed ${pct(o.maxDrop)}`
          : improved ? `pass rate rose ${pct(delta)}` : 'unchanged'
    out.push({ category: c, baseline: base.passRate, now: now.passRate, delta, regressed, improved, note })
  }
  return out
}

const pct = (x: number | null): string => x === null ? '-' : `${Math.round(x * 100)}%`
const num = (x: number | null, unit = ''): string => x === null ? '-' : `${x}${unit}`

/** A fixed-width table of a scorecard, with the baseline comparison when given. */
export function formatScorecard (card: Scorecard, comparison: readonly CategoryComparison[] = []): string {
  const head = ['category', 'pass', 'rate', 'mean time', 'damage', 'deaths', 'stuck', 'errors', 'baseline']
  const rows: string[][] = [head]
  for (const c of CATEGORIES) {
    const s = card[c]
    if (!s) continue
    const cmp = comparison.find(x => x.category === c)
    const base = !cmp ? '' : cmp.baseline === null ? 'none' : `${pct(cmp.baseline)} (${cmp.delta! >= 0 ? '+' : ''}${pct(cmp.delta)})${cmp.regressed ? ' REGRESSED' : ''}`
    rows.push([c, `${s.passed}/${s.runs}`, pct(s.passRate), num(s.meanTimeS, ' s'), num(s.meanDamage), String(s.deaths), num(s.meanStuckS, ' s'), String(s.errors), base])
  }
  const w = head.map((_, i) => Math.max(...rows.map(r => r[i]!.length)))
  const lines = rows.map(r => r.map((x, i) => x.padEnd(w[i]!)).join('  ').trimEnd())
  lines.splice(1, 0, w.map(n => '-'.repeat(n)).join('  '))
  const failed = CATEGORIES.flatMap(c => {
    const k = card[c]?.failedKinds ?? {}
    return Object.keys(k).length ? [`  ${c} failed: ${Object.entries(k).map(([n, v]) => `${n} x${v}`).join(', ')}`] : []
  })
  return [...lines, ...failed].join('\n')
}

/** A baseline from a run. */
export function makeBaseline (results: readonly ScenarioResult[], meta: { bot: string, seed: number, runs: number, commit?: string, now?: Date }): Baseline {
  return {
    version: 1,
    createdAt: (meta.now ?? new Date()).toISOString(),
    bot: meta.bot,
    seed: meta.seed,
    runs: meta.runs,
    ...(meta.commit ? { commit: meta.commit } : {}),
    categories: scorecard(results),
    results: results.filter(r => !r.error).map(r => ({ id: r.id, passed: r.passed }))
  }
}

/**
 * A baseline with the categories of `next` replaced (the ones measured now), the rest kept:
 * one category's run doesn't wipe the others' reference.
 */
export function mergeBaseline (prev: Baseline | null, next: Baseline): Baseline {
  if (!prev) return next
  const measured = new Set(Object.keys(next.categories))
  const runsBy: Partial<Record<Category, number>> = {}
  for (const c of CATEGORIES) {
    if (measured.has(c)) runsBy[c] = next.runsBy?.[c] ?? next.runs
    else if (prev.categories[c]) runsBy[c] = prev.runsBy?.[c] ?? prev.runs
  }
  return {
    ...next,
    runsBy,
    categories: { ...prev.categories, ...next.categories },
    results: [...(prev.results ?? []).filter(r => !measured.has(r.id.split('/')[0]!)), ...(next.results ?? [])]
  }
}

/** Scenario ids that passed in the baseline and fail now (and the other way round). */
export function scenarioDiff (baseline: Baseline | null, results: readonly ScenarioResult[]): { newlyFailing: string[], newlyPassing: string[] } {
  const before = new Map((baseline?.results ?? []).map(r => [r.id, r.passed]))
  const newlyFailing: string[] = []
  const newlyPassing: string[] = []
  for (const r of results) {
    if (r.error || !before.has(r.id)) continue
    if (before.get(r.id) && !r.passed) newlyFailing.push(r.id)
    if (!before.get(r.id) && r.passed) newlyPassing.push(r.id)
  }
  return { newlyFailing, newlyPassing }
}
