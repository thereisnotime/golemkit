// The autonomy detector (docs/guide/autonomy.md): pure, over the journal, status samples, crash
// records and the commits autonomy made. It finds problems worth a coding agent's time and gives
// each a fingerprint, so the planner can rate-limit and de-duplicate runs. Game-agnostic: it reads
// journal `death` and `action` events and the status file's state, blocker and position.
import type { JournalEvent } from '../journal/types.ts'
import type { AutonomySettings } from './settings.ts'

export type ProblemKind = 'crash' | 'regression' | 'death_loop' | 'deaths' | 'stuck' | 'same_spot' | 'failures' | 'idle_blocked' | 'manual'

export interface Problem {
  kind: ProblemKind
  /** Stable id of this problem across looks: kind plus a normalized detail. */
  fingerprint: string
  /** One line for chat and the brief. */
  title: string
  /** Higher goes first. */
  severity: number
  /** Excerpts for the brief (already short, no secrets expected; the brief scrubs anyway). */
  evidence: string[]
  /** For a regression: the commit suspected. */
  commit?: string
}

/** One look at status.json (the supervisor samples it every minute). */
export interface StatusSample {
  at: number
  connected: boolean
  state: string
  blocker: string | null
  trying?: string | null
  pos: { x: number, y: number, z: number } | null
}

/** The process ended without a clean stop (found at the next start). */
export interface CrashRecord {
  at: number
  pid?: number
  code?: number | null
  error?: string
}

/** A commit autonomy pushed, for the regression check. */
export interface AutonomyCommit {
  at: number
  sha: string
  fingerprint: string
}

export interface DetectInput {
  now: number
  events: JournalEvent[]
  samples: StatusSample[]
  crashes: CrashRecord[]
  commits: AutonomyCommit[]
  settings: AutonomySettings
}

export const SEVERITY: Record<ProblemKind, number> = {
  manual: 100, crash: 90, regression: 85, death_loop: 80, deaths: 60, stuck: 50, same_spot: 40, failures: 35, idle_blocked: 30
}

const MIN = 60_000
const HOUR = 3_600_000
/** Samples further apart than this break a run of samples (the bot was down). */
const SAMPLE_GAP_MS = 15 * MIN

/** Lower case, numbers as #, one space, at most 80 characters: the same message twice looks the same. */
export function normalize (s: string | null | undefined): string {
  return String(s ?? '').toLowerCase().replace(/-?\d+(\.\d+)?/g, '#').replace(/[^\w#:./ -]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'unknown'
}

/** Failures that say an action was stopped from outside, not that it went wrong. */
const NOT_A_FAILURE = /\b(aborted|preempted|interrupted|cancell?ed|stopped|busy:|superseded|replaced by)\b/i

/**
 * Whole messages the agent and the behaviours brain end an action with when something else took
 * the body: "replaced" (Agent.act when a new action starts, including the behaviours brain's
 * interrupt on a switch), "yield", "suspended", "session ended". The status tracker and retry
 * already skip these.
 */
const OUTSIDE_STOP = /^(replaced|yield|suspended|session ended)\b/i

export const isFailure = (e: JournalEvent): boolean => {
  if (e.type !== 'action' || e.data?.ok !== false) return false
  const msg = String(e.data?.message ?? '').trim()
  return !NOT_A_FAILURE.test(msg) && !OUTSIDE_STOP.test(msg)
}

const clock = (ts: number): string => new Date(ts).toISOString().slice(5, 16).replace('T', ' ')
const at = (p: JournalEvent['pos']): string => p ? ` at ${p.x} ${p.y} ${p.z}` : ''

function deathLine (e: JournalEvent): string {
  const d = e.data ?? {}
  return `${clock(e.ts)} died: ${d.cause ?? 'unknown'}${d.killer ? ` (${d.killer})` : ''}${at(e.pos)}${d.action ? ` while ${d.action}` : ''}${d.message ? `; "${String(d.message).slice(0, 120)}"` : ''}`
}

function failureLine (e: JournalEvent): string {
  const d = e.data ?? {}
  return `${clock(e.ts)} ${d.name} failed (${d.caller ?? '?'}): ${String(d.message ?? '').slice(0, 160)}${at(e.pos)}`
}

function sampleLine (x: StatusSample): string {
  return `${clock(x.at)} ${x.state}${x.trying ? `, trying ${x.trying}` : ''}${x.blocker ? `, blocked: ${x.blocker.slice(0, 160)}` : ''}${x.pos ? ` at ${Math.round(x.pos.x)} ${Math.round(x.pos.y)} ${Math.round(x.pos.z)}` : ''}`
}

/** The most events within any `windowMs` (sorted by ts), with that window's events. */
function densest (events: JournalEvent[], windowMs: number): JournalEvent[] {
  let best: JournalEvent[] = []
  let j = 0
  for (let i = 0; i < events.length; i++) {
    while (events[i]!.ts - events[j]!.ts > windowMs) j++
    if (i - j + 1 > best.length) best = events.slice(j, i + 1)
  }
  return best
}

/** The trailing run of samples that match `keep`, unbroken by gaps; its duration in ms. */
function trailing (samples: StatusSample[], keep: (s: StatusSample) => boolean): { run: StatusSample[], ms: number } {
  const run: StatusSample[] = []
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!
    if (!keep(s)) break
    if (run.length && run[0]!.at - s.at > SAMPLE_GAP_MS) break
    run.unshift(s)
  }
  return { run, ms: run.length ? run.at(-1)!.at - run[0]!.at : 0 }
}

const most = (xs: string[]): string => {
  const n = new Map<string, number>()
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1)
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown'
}

/** Every problem found now, worst first. */
export function detectProblems (input: DetectInput): Problem[] {
  const { now, settings: s } = input
  const since = now - s.windowHours * HOUR
  const events = input.events.filter(e => e.ts >= since && e.ts <= now).sort((a, b) => a.ts - b.ts)
  const out: Problem[] = []

  // crashes
  if (s.crashes > 0) {
    const crashes = input.crashes.filter(c => c.at >= since)
    if (crashes.length >= s.crashes) {
      const last = crashes.at(-1)!
      const err = (last.error ?? '').split('\n')[0] ?? ''
      out.push({
        kind: 'crash',
        fingerprint: `crash:${normalize(err || `exit ${last.code ?? 'killed'}`)}`,
        title: `the process crashed ${crashes.length} time${crashes.length === 1 ? '' : 's'} in ${s.windowHours} h${err ? `: ${err.slice(0, 100)}` : ''}`,
        severity: SEVERITY.crash,
        evidence: crashes.slice(-5).map(c => `${clock(c.at)} pid ${c.pid ?? '?'} ended without a clean stop (exit ${c.code ?? 'unknown, killed or lost power'})${c.error ? `: ${c.error.slice(0, 400)}` : ''}`)
      })
    }
  }

  // regressions after an autonomy commit
  const bad = input.events.filter(e => e.type === 'death' || isFailure(e))
  for (const c of input.commits) {
    const h = s.regression.hours * HOUR
    if (c.at + h > now || c.at < now - s.windowHours * HOUR - h) continue
    const before = bad.filter(e => e.ts >= c.at - h && e.ts < c.at).length
    const after = bad.filter(e => e.ts >= c.at && e.ts < c.at + h)
    if (after.length >= s.regression.minEvents && after.length > s.regression.factor * Math.max(1, before)) {
      out.push({
        kind: 'regression',
        fingerprint: `regression:${c.sha.slice(0, 12)}`,
        title: `${after.length} deaths and failures in the ${s.regression.hours} h after autonomy commit ${c.sha.slice(0, 7)}, ${before} in the ${s.regression.hours} h before`,
        severity: SEVERITY.regression,
        commit: c.sha,
        evidence: [`commit ${c.sha} (fixing ${c.fingerprint}) at ${clock(c.at)}`, ...after.slice(-8).map(e => e.type === 'death' ? deathLine(e) : failureLine(e))]
      })
    }
  }

  // deaths: a loop (many close together), or many of one cause
  const deaths = events.filter(e => e.type === 'death')
  const loop = densest(deaths, s.deathLoop.minutes * MIN)
  const loopCause = loop.length >= s.deathLoop.deaths ? normalize(most(loop.map(e => String(e.data?.cause ?? 'unknown')))) : null
  if (loopCause) {
    out.push({
      kind: 'death_loop',
      fingerprint: `death_loop:${loopCause}`,
      title: `${loop.length} deaths within ${s.deathLoop.minutes} min (mostly ${loopCause})`,
      severity: SEVERITY.death_loop,
      evidence: loop.slice(-10).map(deathLine)
    })
  }
  const byCause = new Map<string, JournalEvent[]>()
  for (const d of deaths) {
    const k = normalize(String(d.data?.cause ?? 'unknown'))
    byCause.set(k, [...byCause.get(k) ?? [], d])
  }
  for (const [cause, list] of byCause) {
    if (list.length < s.deathsPerCause || cause === loopCause) continue
    out.push({
      kind: 'deaths',
      fingerprint: `deaths:${cause}`,
      title: `${list.length} deaths from ${cause} in ${s.windowHours} h`,
      severity: SEVERITY.deaths,
      evidence: list.slice(-10).map(deathLine)
    })
  }

  // the same action failing the same way
  const byFailure = new Map<string, JournalEvent[]>()
  for (const e of events.filter(isFailure)) {
    const k = `${e.data?.name}:${normalize(String(e.data?.message ?? ''))}`
    byFailure.set(k, [...byFailure.get(k) ?? [], e])
  }
  for (const [k, list] of byFailure) {
    const dense = densest(list, s.failures.minutes * MIN)
    if (dense.length < s.failures.count) continue
    out.push({
      kind: 'failures',
      fingerprint: `failures:${k}`,
      title: `${dense[0]!.data?.name} failed ${dense.length} times within ${s.failures.minutes} min: ${String(dense.at(-1)!.data?.message ?? '').slice(0, 100)}`,
      severity: SEVERITY.failures,
      evidence: [`${list.length} such failures in ${s.windowHours} h`, ...dense.slice(-6).map(failureLine)]
    })
  }

  // status: stuck, one spot, idle with a blocker
  const samples = input.samples.filter(x => x.at <= now).sort((a, b) => a.at - b.at)
  const evidenceOf = (run: StatusSample[]) => [run[0]!, ...run.slice(1, -1).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 4)) === 0), run.at(-1)!].map(sampleLine)
  const stuck = trailing(samples, x => x.connected && x.state === 'stuck')
  let stuckBlocker: string | null = null
  if (stuck.run.length > 1 && stuck.ms >= s.stuckMinutes * MIN) {
    stuckBlocker = normalize(most(stuck.run.map(x => x.blocker ?? x.trying ?? 'unknown')))
    out.push({
      kind: 'stuck',
      fingerprint: `stuck:${stuckBlocker}`,
      title: `stuck for ${Math.round(stuck.ms / MIN)} min: ${stuck.run.at(-1)!.blocker ?? stuck.run.at(-1)!.trying ?? 'no progress'}`,
      severity: SEVERITY.stuck,
      evidence: evidenceOf(stuck.run)
    })
  }
  const last = samples.at(-1)
  if (last?.pos) {
    const r = s.samePosRadius
    const near = (x: StatusSample) => !!x.pos && Math.abs(x.pos.x - last.pos!.x) <= r && Math.abs(x.pos.y - last.pos!.y) <= r && Math.abs(x.pos.z - last.pos!.z) <= r
    const spot = trailing(samples, x => x.connected && (x.state === 'working' || x.state === 'stuck') && near(x))
    if (spot.run.length > 1 && spot.ms >= s.samePosMinutes * MIN && !stuckBlocker) {
      const p = last.pos
      out.push({
        kind: 'same_spot',
        fingerprint: `same_spot:${Math.round(p.x / 16)},${Math.round(p.y / 16)},${Math.round(p.z / 16)}`,
        title: `in the same spot (${Math.round(p.x)} ${Math.round(p.y)} ${Math.round(p.z)}) for ${Math.round(spot.ms / MIN)} min while it wants to work`,
        severity: SEVERITY.same_spot,
        evidence: evidenceOf(spot.run)
      })
    }
  }
  const idle = trailing(samples, x => x.connected && (x.state === 'idle' || x.state === 'stuck') && !!x.blocker)
  if (idle.run.length > 1 && idle.ms >= s.idleBlockerMinutes * MIN) {
    const blocker = normalize(most(idle.run.map(x => x.blocker!)))
    if (blocker !== stuckBlocker) {
      out.push({
        kind: 'idle_blocked',
        fingerprint: `idle_blocked:${blocker}`,
        title: `idle for ${Math.round(idle.ms / MIN)} min, blocked: ${idle.run.at(-1)!.blocker}`,
        severity: SEVERITY.idle_blocked,
        evidence: evidenceOf(idle.run)
      })
    }
  }

  return out.sort((a, b) => b.severity - a.severity)
}

/**
 * A problem the owner names (`autonomy run <note>`, or the LLM brain's request_fix). The
 * fingerprint comes from the note alone; `evidence` (what happened lately) goes into the brief.
 */
export function manualProblem (note: string, evidence: string[] = []): Problem {
  const text = note.replace(/\s+/g, ' ').trim().slice(0, 300)
  return { kind: 'manual', fingerprint: `manual:${normalize(text)}`, title: `asked by an owner: ${text}`, severity: SEVERITY.manual, evidence: evidence.slice(0, 30) }
}

/**
 * Recent evidence for a problem an owner names: deaths and failures from the journal and the
 * status samples of the last `minutes` before `now`, newest last, at most `max` lines. Pure.
 */
export function recentEvidence (input: { now: number, events: JournalEvent[], samples: StatusSample[], minutes: number, max?: number }): string[] {
  const since = input.now - input.minutes * MIN
  const max = input.max ?? 16
  const journal = input.events.filter(e => e.ts >= since && e.ts <= input.now && (e.type === 'death' || isFailure(e)))
    .sort((a, b) => a.ts - b.ts).map(e => e.type === 'death' ? deathLine(e) : failureLine(e))
  const samples = input.samples.filter(x => x.at >= since && x.at <= input.now).sort((a, b) => a.at - b.at)
  // status: the state changes only, the last one always
  const status = samples.filter((x, i) => i === samples.length - 1 || i === 0 || sampleLine(x).slice(12) !== sampleLine(samples[i - 1]!).slice(12)).map(x => `status ${sampleLine(x)}`)
  const half = Math.ceil(max / 2)
  const st = status.slice(-Math.max(max - Math.min(journal.length, half), half))
  return [...journal.slice(-(max - Math.min(st.length, max - Math.min(journal.length, half)))), ...st].slice(-max)
}
