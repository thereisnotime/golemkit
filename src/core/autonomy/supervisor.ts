// Autonomy for one instance (docs/guide/autonomy.md): every minute a status sample, every
// autonomy.checkIntervalS a look at the journal, the samples, crash records and its own commits
// (detect.ts), the planner's word on whether to start a run (plan.ts), and at most one run at a
// time (runner.ts). Runs are recorded in data/autonomy/runs.jsonl. Process-level, like the
// CodeReloader: created by the CLI for an instance, attached to its agent (agent.autonomy).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from '../agent.ts'
import type { JournalEvent } from '../journal/types.ts'
import { dayKey } from '../journal/time.ts'
import { createLogger, type Logger } from '../log.ts'
import { detectProblems, manualProblem, recentEvidence, type AutonomyCommit, type CrashRecord, type Problem, type StatusSample } from './detect.ts'
import { planRequest, planRun, statusLine, usage, type PlanDecision, type RunRecord } from './plan.ts'
import { runOnce, type Exec } from './runner.ts'
import { autonomySettings, type AutonomySettings } from './settings.ts'

export interface SupervisorOptions {
  agent: Agent
  instance: { name: string, dir: string }
  golemkitRoot: string
  exec?: Exec
  now?: () => number
  log?: Logger
  /** Sample interval, ms (default 60000). */
  tickMs?: number
  /** Replaces runOnce (tests). */
  run?: typeof runOnce
}

const PAUSE_KEY = 'autonomy.paused'
const MAX_SAMPLES = 1500

/** An owner's request_fix waiting for its turn (one run at a time, the gap between runs). */
interface OwnerRequest { problem: Problem, who: string, force: boolean, at: number, done: Promise<RunRecord>, settle: (p: Promise<RunRecord>) => void }

/** What request_fix did: started a run, queued it, or nothing (paused, a full queue). */
export interface FixRequestResult {
  state: 'started' | 'queued' | 'paused' | 'refused'
  message: string
  /** Resolves when the run ends (started or queued). */
  done?: Promise<RunRecord>
}

/** Owner requests that may wait at once. */
const MAX_QUEUED = 3

/** The process marker: written on start, beat every tick, marked clean on exit. A start that finds an unclean one records a crash. */
interface ProcessMarker { pid: number, startedAt: number, beatAt: number, clean: boolean, code?: number | null, error?: string }

export class AutonomySupervisor {
  readonly dir: string
  private readonly agent: Agent
  private readonly instance: { name: string, dir: string }
  private readonly root: string
  private readonly exec: Exec | undefined
  private readonly now: () => number
  private readonly log: Logger
  private readonly tickMs: number
  private readonly runFn: typeof runOnce
  private timer: ReturnType<typeof setInterval> | null = null
  private samples: StatusSample[] = []
  private runs: RunRecord[] = []
  private crashes: CrashRecord[] = []
  private nextLook = 0
  private current: Promise<RunRecord> | null = null
  private currentFingerprint: string | null = null
  /** The owner a running request_fix run reports to. */
  private currentWho: string | null = null
  private requests: OwnerRequest[] = []
  private currentTitle: string | null = null
  lastDecision: PlanDecision | null = null
  lastProblems: Problem[] = []
  private lastError: string | null = null
  private onExit: ((code: number) => void) | null = null
  private onFatal: ((e: unknown) => void) | null = null

  constructor (opts: SupervisorOptions) {
    this.agent = opts.agent
    this.instance = opts.instance
    this.root = opts.golemkitRoot
    this.exec = opts.exec
    this.now = opts.now ?? Date.now
    this.log = opts.log ?? createLogger(`${opts.agent.username}/autonomy`)
    this.tickMs = opts.tickMs ?? 60_000
    this.runFn = opts.run ?? runOnce
    this.dir = join(opts.agent.dataDir, 'autonomy')
    this.runs = readJsonl<RunRecord>(join(this.dir, 'runs.jsonl')).slice(-500)
    this.crashes = readJsonl<CrashRecord>(join(this.dir, 'crashes.jsonl')).slice(-200)
    opts.agent.autonomy = this
  }

  get settings (): AutonomySettings {
    return autonomySettings(this.agent.settings)
  }

  get paused (): boolean {
    return this.agent.storage.get<boolean>(PAUSE_KEY) === true
  }

  get running (): boolean {
    return this.current !== null
  }

  /** Records a crash if the last process didn't stop cleanly, writes the marker, starts sampling. */
  start (): void {
    if (this.timer) return
    mkdirSync(this.dir, { recursive: true })
    const markerFile = join(this.dir, 'process.json')
    try {
      const prev = JSON.parse(readFileSync(markerFile, 'utf8')) as ProcessMarker
      if (!prev.clean) this.addCrash({ at: prev.beatAt || prev.startedAt, pid: prev.pid, code: prev.code ?? null, ...(prev.error ? { error: prev.error } : {}) })
    } catch {}
    const marker: ProcessMarker = { pid: process.pid, startedAt: this.now(), beatAt: this.now(), clean: false }
    const write = () => { try { writeFileSync(markerFile, JSON.stringify(marker) + '\n') } catch {} }
    write()
    // a normal stop (0) and the hot reload restart (reload.restartExitCode) are clean; a crash isn't
    this.onExit = (code: number) => {
      marker.code = code
      marker.clean = code === 0 || code === 75 || code === Number((this.agent.settings.reload as { restartExitCode?: number } | undefined)?.restartExitCode)
      write()
    }
    this.onFatal = (e: unknown) => { marker.error = String(e instanceof Error ? e.stack ?? e.message : e).slice(0, 2000); write() }
    process.on('exit', this.onExit)
    process.prependListener('uncaughtException', this.onFatal)
    this.timer = setInterval(() => {
      marker.beatAt = this.now()
      write()
      void this.tick()
    }, this.tickMs)
    this.timer.unref?.()
    this.nextLook = this.now() + Math.min(this.settings.checkIntervalS * 1000, 5 * 60_000)
    const s = this.settings
    this.log.info(`autonomy ${s.enabled ? 'on' : 'off'} for ${this.instance.name} (${this.instance.dir}): git ${s.git ? 'on' : 'off'}, push ${s.push ? 'on' : 'off'}, framework PRs ${s.frameworkPrs ? 'on' : 'off'}${this.paused ? ', paused' : ''}`)
  }

  /** A deliberate stop (shutdown): the marker is marked clean. */
  stop (): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.onExit) { this.onExit(0); process.off('exit', this.onExit) }
    if (this.onFatal) process.off('uncaughtException', this.onFatal)
  }

  private addCrash (c: CrashRecord): void {
    this.crashes.push(c)
    try { mkdirSync(this.dir, { recursive: true }); appendFileSync(join(this.dir, 'crashes.jsonl'), JSON.stringify(c) + '\n') } catch {}
    this.log.warn(`the last process (pid ${c.pid ?? '?'}) ended without a clean stop${c.error ? `: ${c.error.split('\n')[0]}` : ''}`)
  }

  /** One status sample from status.json. */
  sample (): void {
    try {
      const st = JSON.parse(readFileSync(join(this.agent.dataDir, 'status.json'), 'utf8')) as { updatedAt?: number, connected?: boolean, state?: string, blocker?: string | null, trying?: string | null, self?: { position?: StatusSample['pos'] } | null }
      if (!st.updatedAt || this.now() - st.updatedAt > 5 * 60_000) return
      this.samples.push({ at: this.now(), connected: !!st.connected, state: st.state ?? 'unknown', blocker: st.blocker ?? null, trying: st.trying ?? null, pos: st.self?.position ?? null })
      if (this.samples.length > MAX_SAMPLES) this.samples.splice(0, this.samples.length - MAX_SAMPLES)
    } catch {}
  }

  /** Journal events since `since` (the raw day files, plus what is still buffered). */
  private events (since: number): JournalEvent[] {
    const from = dayKey(since)
    const days = [...new Set([...this.agent.journal.rawDays().filter(d => d >= from), dayKey(this.now())])].sort()
    return days.flatMap(d => this.agent.journal.readDay(d)).filter(e => e.ts >= since && (e.type === 'death' || e.type === 'action'))
  }

  /** The commits autonomy pushed, for the regression check. */
  private commits (): AutonomyCommit[] {
    return this.runs.filter(r => r.pushed && r.commit).map(r => ({ at: r.endedAt, sha: r.commit!, fingerprint: r.fingerprint }))
  }

  /** What is wrong right now. */
  detect (): Problem[] {
    const s = this.settings
    const since = this.now() - (s.windowHours + s.regression.hours) * 3_600_000
    this.lastProblems = detectProblems({ now: this.now(), events: this.events(since), samples: this.samples, crashes: this.crashes, commits: this.commits(), settings: s })
    return this.lastProblems
  }

  async tick (): Promise<void> {
    this.sample()
    this.drainRequests()
    if (this.now() < this.nextLook) return
    const s = this.settings
    this.nextLook = this.now() + s.checkIntervalS * 1000
    if (!s.enabled || this.paused || this.running || this.requests.length) return
    try {
      const decision = planRun({ now: this.now(), enabled: s.enabled, paused: this.paused, running: this.running, problems: this.detect(), runs: this.runs, settings: s })
      if (decision.start || decision.reason !== this.lastReason()) this.log.debug(`autonomy: ${decision.start ? `start on ${decision.problem.fingerprint} (${decision.why})` : decision.reason}`)
      this.lastDecision = decision
      if (decision.start) this.begin(decision.problem, false)
    } catch (e) {
      this.lastError = (e as Error).message
      this.log.warn(`autonomy look failed: ${this.lastError}`)
    }
  }

  private lastReason (): string | null {
    return this.lastDecision && !this.lastDecision.start ? this.lastDecision.reason : null
  }

  /** Starts a run in the background; resolves with its record. */
  begin (problem: Problem, manual: boolean): Promise<RunRecord> {
    const t = new Date(this.now())
    const id = `${t.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}-${problem.kind.replace(/_/g, '')}`
    this.log.info(`autonomy run ${id} starting${manual ? ' (asked by an owner)' : ''}: ${problem.title}`)
    this.currentTitle = problem.title
    this.currentFingerprint = problem.fingerprint
    const p = this.runFn({ id, problem, manual, settings: this.settings, instance: this.instance, golemkitRoot: this.root, autonomyDir: this.dir, ...(this.exec ? { exec: this.exec } : {}), now: this.now, log: this.log })
      .catch((e: Error): RunRecord => ({ id, startedAt: this.now(), endedAt: this.now(), fingerprint: problem.fingerprint, kind: problem.kind, title: problem.title, manual, outcome: 'error', detail: e.message, durationMs: 0 }))
      .then(rec => {
        this.runs.push(rec)
        try { appendFileSync(join(this.dir, 'runs.jsonl'), JSON.stringify(rec) + '\n') } catch {}
        this.current = null
        this.currentTitle = null
        this.currentFingerprint = null
        this.currentWho = null
        this.drainRequests()
        return rec
      })
    this.current = p
    return p
  }

  /** The owner's `autonomy run [note]`: now, past the caps and cooldowns (not past a running one). */
  runNow (note?: string): { ok: boolean, message: string, done?: Promise<RunRecord> } {
    const problems = note?.trim() ? [manualProblem(note)] : this.detect()
    const d = planRun({ now: this.now(), enabled: true, paused: false, running: this.running, problems, runs: this.runs, settings: this.settings, manual: true })
    if (!d.start) return { ok: false, message: d.reason }
    return { ok: true, message: `started a run on: ${d.problem.title}`, done: this.begin(d.problem, true) }
  }

  /**
   * An owner's request_fix from the LLM brain: a run on what they describe, with `evidence` (what
   * happened lately, from the brain) plus the journal and status of the last hour. Past the daily
   * caps and autonomy.enabled; not past a pause or a running run, nor the gap between runs unless
   * `force` (planRequest). What can't start now waits in a small queue.
   */
  requestFix (note: string, opts: { who: string, force?: boolean, evidence?: string[] }): FixRequestResult {
    const text = note.replace(/\s+/g, ' ').trim()
    if (!text) return { state: 'refused', message: 'say what should be fixed' }
    const problem = manualProblem(text, [...(opts.evidence ?? []).slice(-14), ...this.recentEvidence(60)])
    const force = !!opts.force
    // the same request again: no second run, and a second notice only for another owner
    if (this.currentFingerprint === problem.fingerprint && this.current) {
      return { state: 'started', message: `already working on that: ${this.currentTitle}`, ...(this.currentWho !== opts.who ? { done: this.current } : {}) }
    }
    const queued = this.requests.find(r => r.problem.fingerprint === problem.fingerprint)
    if (queued) {
      if (force) queued.force = true
      return { state: 'queued', message: `already queued: waiting for ${this.waitReason(queued.force)}`, ...(queued.who !== opts.who ? { done: queued.done } : {}) }
    }
    const d = planRequest({ now: this.now(), paused: this.paused, running: this.running, runningTitle: this.currentTitle, runs: this.runs, settings: this.settings, force })
    if (d.state === 'paused') return { state: 'paused', message: `not started: ${d.reason}` }
    if (d.state === 'start' && !this.requests.length) {
      this.log.info(`autonomy: ${opts.who} asked for a fix (${d.why})`)
      const done = this.begin(problem, true)
      this.currentWho = opts.who
      return { state: 'started', message: `started a fix run on: ${text.slice(0, 120)}`, done }
    }
    if (this.requests.length >= MAX_QUEUED) return { state: 'refused', message: `not queued: ${this.requests.length} owner requests are already waiting` }
    let settle!: (p: Promise<RunRecord>) => void
    const done = new Promise<RunRecord>(resolve => { settle = p => { void p.then(resolve) } })
    this.requests.push({ problem, who: opts.who, force, at: this.now(), done, settle })
    this.log.info(`autonomy: ${opts.who} asked for a fix, queued (${d.state === 'wait' ? d.reason : 'behind other requests'})`)
    const ahead = this.requests.length - 1
    return { state: 'queued', message: `queued${ahead ? ` behind ${ahead} other request${ahead > 1 ? 's' : ''}` : ''}: waiting for ${d.state === 'wait' ? d.reason : 'the requests before it'}`, done }
  }

  /** Starts the oldest queued owner request when planRequest allows it. */
  private drainRequests (): void {
    const next = this.requests[0]
    if (!next || this.running) return
    const d = planRequest({ now: this.now(), paused: this.paused, running: this.running, runningTitle: this.currentTitle, runs: this.runs, settings: this.settings, force: next.force })
    if (d.state !== 'start') return
    this.requests.shift()
    this.log.info(`autonomy: starting ${next.who}'s queued fix request (${d.why})`)
    next.settle(this.begin(next.problem, true))
    this.currentWho = next.who
  }

  private waitReason (force: boolean): string {
    const d = planRequest({ now: this.now(), paused: this.paused, running: this.running, runningTitle: this.currentTitle, runs: this.runs, settings: this.settings, force })
    return d.state === 'start' ? 'its turn, within a minute' : d.reason
  }

  /** Deaths, failures and status changes of the last `minutes`, for a problem an owner names. */
  recentEvidence (minutes: number): string[] {
    try {
      return recentEvidence({ now: this.now(), events: this.events(this.now() - minutes * 60_000), samples: this.samples, minutes })
    } catch { return [] }
  }

  /** Owner requests waiting for their turn. */
  get queued (): number {
    return this.requests.length
  }

  /** The compact status line the LLM brain sees on owner turns. */
  llmStatus (): string {
    return statusLine({ now: this.now(), settings: this.settings, runs: this.runs, paused: this.paused, runningTitle: this.currentTitle, queued: this.requests.length })
  }

  pause (): void { this.agent.storage.set(PAUSE_KEY, true) }
  resume (): void { this.agent.storage.delete(PAUSE_KEY) }

  /** The recorded runs, oldest first. */
  history (): readonly RunRecord[] {
    return this.runs
  }

  /** A few lines for the owner. */
  describe (): string {
    const s = this.settings
    const u = usage(this.runs, this.now())
    const last = this.runs.at(-1)
    const parts = [
      `autonomy ${s.enabled ? 'on' : 'off'}${this.paused ? ' (paused)' : ''}; git ${s.git ? 'on' : 'off'}, push ${s.push ? 'on' : 'off'}, framework PRs ${s.frameworkPrs ? 'on' : 'off'}`,
      this.running ? `running: ${this.currentTitle}` : null,
      `last 24 h: ${u.runs}/${s.maxRunsPerDay} runs, ${u.minutes}/${s.dailyMinutes} min${u.costUsd ? `, $${u.costUsd}` : ''}`,
      last ? `last run ${last.id}: ${last.outcome}, ${last.detail.slice(0, 160)}` : 'no runs yet',
      this.lastProblems.length ? `problems: ${this.lastProblems.slice(0, 3).map(p => p.title.slice(0, 80)).join('; ')}` : null,
      this.lastDecision && !this.lastDecision.start ? `waiting: ${this.lastDecision.reason}` : null,
      this.lastError ? `last error: ${this.lastError}` : null
    ]
    return parts.filter(Boolean).join(' | ')
  }
}

function readJsonl<T> (file: string): T[] {
  if (!existsSync(file)) return []
  const out: T[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try { out.push(JSON.parse(line) as T) } catch {}
  }
  return out
}
