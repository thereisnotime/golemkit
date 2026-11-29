// "Should autonomy start a run now, and on what?" Pure (docs/guide/autonomy.md): rate limits
// (one run at a time, runs and agent minutes per 24 h, cost, a gap between runs) and
// de-duplication (a cooldown per problem fingerprint, a cap on attempts per problem).
import type { Problem } from './detect.ts'
import type { AutonomySettings } from './settings.ts'

export type RunOutcome =
  | 'pushed' | 'committed' | 'uncommitted' | 'no_change' | 'check_failed' | 'push_conflict'
  | 'agent_failed' | 'timed_out' | 'skipped' | 'error' | 'scenarios_failed'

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
  /** The scenario gate (autonomy.scenarios): the category it ran and what came of it. */
  scenarios?: { category: string, ok: boolean, skipped: boolean, detail: string, ms?: number }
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

// ------------------------------------------------------------------ owner requests (LLM brain)

export interface RequestInput {
  now: number
  paused: boolean
  running: boolean
  /** Title of the run that is going, if any. */
  runningTitle?: string | null
  runs: RunRecord[]
  settings: AutonomySettings
  /** The owner said to start now: skips the gap between runs (never a pause or a running run). */
  force?: boolean
}

export type RequestDecision =
  | { state: 'start', why: string }
  | { state: 'wait', reason: string, /** When the gap ends (ms), if that is what it waits for. */ until?: number }
  | { state: 'paused', reason: string }

/**
 * An owner asked for a fix through the LLM brain (request_fix): start now, wait in the queue, or
 * not at all while autonomy is paused. Past the daily caps (runs, minutes, cost), the cooldowns,
 * the attempt cap and autonomy.enabled, like `!autonomy cmd=run`; not past a pause, a running
 * run or, unless `force`, autonomy.minGapMinutes. Pure.
 */
export function planRequest (input: RequestInput): RequestDecision {
  const { now, settings: s, runs } = input
  if (input.paused) return { state: 'paused', reason: 'autonomy is paused by an owner (!autonomy cmd=resume)' }
  if (input.running) return { state: 'wait', reason: `the run going now${input.runningTitle ? ` (${input.runningTitle.slice(0, 80)})` : ''} has to finish first` }
  if (!input.force) {
    const lastEnd = Math.max(0, ...runs.map(r => r.endedAt))
    const until = lastEnd + s.minGapMinutes * MIN
    if (lastEnd && now < until) return { state: 'wait', reason: `the gap between runs: ${Math.ceil((until - now) / MIN)} more min (autonomy.minGapMinutes ${s.minGapMinutes})`, until }
  }
  return { state: 'start', why: input.force ? 'asked by an owner, forced' : 'asked by an owner' }
}

/** One line for the owner when a run ends: the commit, the PR, or why it failed. Pure. */
export function runNotice (rec: RunRecord): string {
  const sha = rec.commit ? rec.commit.slice(0, 10) : null
  const pr = rec.pr ?? rec.framework?.pr
  const what = rec.title.replace(/^asked by an owner: /, '').slice(0, 70)
  let result: string
  switch (rec.outcome) {
    case 'pushed': result = `pushed commit ${sha ?? '?'}, I pick it up with the next reload`; break
    case 'committed': result = `committed ${sha ?? '?'} (not pushed: autonomy.push is off)`; break
    case 'uncommitted': result = 'changed code that passed the check, left uncommitted (autonomy.git is off)'; break
    case 'no_change': result = `no change: ${rec.detail.slice(0, 120)}`; break
    default: result = `failed (${rec.outcome.replace(/_/g, ' ')}): ${rec.detail.slice(0, 140)}`
  }
  return `fix run ${rec.id} on "${what}": ${result}${pr ? `; golemkit PR ${pr}` : ''}`
}

export interface StatusLineInput {
  now: number
  settings: AutonomySettings
  runs: RunRecord[]
  paused: boolean
  runningTitle: string | null
  /** Owner requests waiting for their turn. */
  queued: number
}

/** A compact status line for the LLM brain: on/off, today's runs against the caps, what is going, the last run. Pure. */
export function statusLine (input: StatusLineInput): string {
  const { now, settings: s } = input
  const u = usage(input.runs, now)
  const last = input.runs.at(-1)
  const ago = (t: number) => { const m = Math.round((now - t) / MIN); return m < 90 ? `${m} min ago` : `${Math.round(m / 60)} h ago` }
  return [
    `automatic runs ${s.enabled ? 'on' : 'off'}${input.paused ? ', PAUSED by an owner' : ''}; publishing: ${s.push ? 'commit and push' : s.git ? 'commit only' : 'left uncommitted'}${s.frameworkPrs ? ', golemkit PRs' : ''}`,
    `last 24 h: ${u.runs}/${s.maxRunsPerDay} runs, ${u.minutes}/${s.dailyMinutes} agent min${s.maxCostUsdPerDay > 0 ? `, $${u.costUsd}/${s.maxCostUsdPerDay}` : ''} (owner requests may go past these)`,
    input.runningTitle ? `running now: ${input.runningTitle.slice(0, 100)}` : null,
    input.queued ? `${input.queued} owner request${input.queued > 1 ? 's' : ''} queued` : null,
    last ? `last run ${ago(last.endedAt)}: ${last.outcome}${last.commit ? ` ${last.commit.slice(0, 10)}` : ''}, ${last.title.slice(0, 80)}` : 'no runs yet'
  ].filter(Boolean).join('; ')
}
