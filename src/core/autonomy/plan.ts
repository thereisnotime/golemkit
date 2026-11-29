// "Should autonomy start a run now, and on what?" Pure (docs/guide/autonomy.md): rate limits
// (one run at a time, runs and agent minutes per 24 h, cost, a gap between runs) and
// de-duplication (a cooldown per problem fingerprint, a cap on attempts per problem).
import type { Problem } from './detect.ts'
import type { AutonomySettings } from './settings.ts'

export type RunOutcome =
  | 'pushed' | 'committed' | 'uncommitted' | 'no_change' | 'check_failed' | 'push_conflict'
  | 'agent_failed' | 'timed_out' | 'skipped' | 'error'

/** One line of the runs journal (data/autonomy/runs.jsonl). */
export interface RunRecord {
  id: string
  startedAt: number
  endedAt: number
  fingerprint: string
  kind: string
  title: string
  manual: boolean
  outcome: RunOutcome
  /** Why it ended this way, one line. */
  detail: string
  durationMs: number
  costUsd?: number
  agentExit?: number | null
  changedFiles?: string[]
  check?: { ok: boolean, ms: number } | null
  commit?: string
  pushed?: boolean
  branch?: string
  worktree?: string
  proposal?: boolean
  pr?: string
  framework?: { branch?: string, check?: { ok: boolean, ms: number } | null, pr?: string, detail: string }
}

export interface PlanInput {
  now: number
  enabled: boolean
  paused: boolean
  running: boolean
  problems: Problem[]
  runs: RunRecord[]
  settings: AutonomySettings
  /** The owner asked (`autonomy run`): caps, cooldowns and the off switch don't apply. */
  manual?: boolean
}

export type PlanDecision =
  | { start: true, problem: Problem, why: string }
  | { start: false, reason: string }

const MIN = 60_000
const DAY = 86_400_000

/** Runs, agent minutes and cost in the 24 h before `now`. */
export function usage (runs: RunRecord[], now: number): { runs: number, minutes: number, costUsd: number } {
  const day = runs.filter(r => r.startedAt > now - DAY)
  return {
    runs: day.length,
    minutes: Math.round(day.reduce((n, r) => n + r.durationMs, 0) / MIN),
    costUsd: Math.round(day.reduce((n, r) => n + (r.costUsd ?? 0), 0) * 100) / 100
  }
}

export function planRun (input: PlanInput): PlanDecision {
  const { now, settings: s, runs, manual } = input
  if (input.running) return { start: false, reason: 'a run is going' }
  if (manual) {
    const p = input.problems[0]
    return p ? { start: true, problem: p, why: 'asked by an owner' } : { start: false, reason: 'no problem found and nothing named' }
  }
  if (!input.enabled) return { start: false, reason: 'autonomy is off (autonomy.enabled)' }
  if (input.paused) return { start: false, reason: 'paused by an owner' }
  const u = usage(runs, now)
  if (u.runs >= s.maxRunsPerDay) return { start: false, reason: `${u.runs} runs in the last 24 h (autonomy.maxRunsPerDay ${s.maxRunsPerDay})` }
  if (u.minutes >= s.dailyMinutes) return { start: false, reason: `${u.minutes} agent minutes in the last 24 h (autonomy.dailyMinutes ${s.dailyMinutes})` }
  if (s.maxCostUsdPerDay > 0 && u.costUsd >= s.maxCostUsdPerDay) return { start: false, reason: `$${u.costUsd} in the last 24 h (autonomy.maxCostUsdPerDay ${s.maxCostUsdPerDay})` }
  const lastEnd = Math.max(0, ...runs.map(r => r.endedAt))
  if (lastEnd && now - lastEnd < s.minGapMinutes * MIN) return { start: false, reason: `last run ended ${Math.round((now - lastEnd) / MIN)} min ago (autonomy.minGapMinutes ${s.minGapMinutes})` }
  if (!input.problems.length) return { start: false, reason: 'no problems found' }
  const held: string[] = []
  for (const p of [...input.problems].sort((a, b) => b.severity - a.severity)) {
    const mine = runs.filter(r => r.fingerprint === p.fingerprint)
    const recent = mine.filter(r => now - r.startedAt < s.cooldownMinutes * MIN)
    if (recent.length) { held.push(`${p.fingerprint} (cooldown)`); continue }
    const attempts = mine.filter(r => now - r.startedAt < s.attemptWindowHours * 60 * MIN && r.outcome !== 'skipped')
    if (attempts.length >= s.maxAttempts) { held.push(`${p.fingerprint} (${attempts.length} attempts, left to the owner)`); continue }
    return { start: true, problem: p, why: `${p.kind}, severity ${p.severity}${attempts.length ? `, attempt ${attempts.length + 1} of ${s.maxAttempts}` : ''}` }
  }
  return { start: false, reason: `nothing new to work on: ${held.join(', ')}` }
}
