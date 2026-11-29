// Hot reload for a running process (docs/guide/hot-reload.md). One CodeReloader per process
// (run or fleet): it imports the variants again as a new code generation (`?gen=N`, see
// hooks.ts), hands each agent its new definition (Agent.reloadCode), and decides when: on the
// owner's `reload` command, SIGHUP, file changes (reload.watch) or a moved git HEAD (reload.git),
// always at a quiet moment (quiet.ts). Old generations stay in memory (Node can't unload a
// module), so after reload.maxGenerations it restarts the process once, at a quiet moment.
import { readdirSync, statSync, watch as fsWatch } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { execFile } from 'node:child_process'
import type { Agent, CodeReloadOutcome } from '../agent.ts'
import type { BotDefinition } from '../definition.ts'
import { createLogger, type Logger } from '../log.ts'
import { installReloadHooks, generationUrl } from './hooks.ts'
import { isReloadablePath, isStablePath, RELOADABLE_ROOTS } from './layers.ts'
import { quietMoment, type QuietVerdict } from './quiet.ts'
import { reloadSettings, type ReloadSettings } from './settings.ts'
import { fmtCounts } from './scope.ts'

export interface ReloaderOptions {
  /** The repo root (holds src/ and variants/). */
  root: string
  /** The agents of this process (a fleet's, or one). */
  agents: () => Agent[]
  log?: Logger
  /** Loads a module URL (tests pass their own). Default: dynamic import(). */
  importer?: (url: string) => Promise<unknown>
  /** Runs git with these arguments in root and returns stdout (tests pass their own). */
  git?: (args: string[]) => Promise<string>
  /** Watches root/src and root/variants; calls back with changed paths relative to root. Returns a closer. */
  watch?: (root: string, onChange: (rel: string) => void) => () => void
  /** Ends the process for the memory restart. Default: stop every agent, then process.exit(code). */
  exit?: (code: number, reason: string) => void | Promise<void>
  /** How often pending work is checked, ms. Default 1000. */
  tickMs?: number
  now?: () => number
  /** Install the module resolve hook (default true; tests that inject an importer pass false). */
  hooks?: boolean
}

export interface ReloadRequest {
  reason: string
  /** Skip the quiet-moment wait (still waits for or aborts the running job). */
  force?: boolean
  /** Told how a deferred reload went (the owner who asked, by whisper). */
  notify?: (message: string) => void
}

export interface ReloadReport {
  ok: boolean
  generation: number
  ms: number
  head: string | null
  filesChanged: number
  /** Changed files in the stable layer: they need the process restart. */
  stableChanged: string[]
  agents: { name: string, outcome: CodeReloadOutcome }[]
  error?: string
}

interface Pending { reason: string, force: boolean, since: number, notify: ((m: string) => void)[] }

const defaultGit = (root: string) => (args: string[]): Promise<string> => new Promise((resolve, reject) => {
  execFile('git', ['-C', root, ...args], { timeout: 60_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
    if (err) reject(new Error((stderr || err.message).trim().split('\n')[0]))
    else resolve(stdout.trim())
  })
})

const defaultWatch = (root: string, onChange: (rel: string) => void): (() => void) => {
  const watchers = RELOADABLE_ROOTS.map(dir => {
    try {
      return fsWatch(join(root, dir), { recursive: true }, (_ev, file) => {
        if (file) onChange(`${dir}${String(file).split(sep).join('/')}`)
      })
    } catch { return null }
  })
  return () => { for (const w of watchers) w?.close() }
}

/** Every .ts file under root/src and root/variants with its mtime. */
function scanSources (root: string): Map<string, number> {
  const out = new Map<string, number>()
  const walk = (dir: string) => {
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const n of names) {
      if (n === 'node_modules' || n.startsWith('.')) continue
      const p = join(dir, n)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) walk(p)
      else if (n.endsWith('.ts')) out.set(relative(root, p).split(sep).join('/'), st.mtimeMs)
    }
  }
  for (const d of RELOADABLE_ROOTS) walk(join(root, d))
  return out
}

export class CodeReloader {
  readonly root: string
  /** The generation the agents run (0 = as first loaded). */
  generation = 0
  /** Generations imported so far, failed ones included: each stays in memory. */
  loaded = 0
  /** Why the process will restart at the next quiet moment, if it will. */
  restartReason: string | null = null
  private nextGen = 1
  private readonly files = new Map<Agent, string>()
  private pending: Pending | null = null
  private running = false
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly log: Logger
  private readonly importer: (url: string) => Promise<unknown>
  private readonly git: (args: string[]) => Promise<string>
  private readonly watchFn: (root: string, onChange: (rel: string) => void) => () => void
  private readonly exitFn: (code: number, reason: string) => void | Promise<void>
  private readonly now: () => number
  private readonly tickMs: number
  private closeWatch: (() => void) | null = null
  private watchTimer: ReturnType<typeof setTimeout> | null = null
  private readonly changed = new Set<string>()
  private gitBusy = false
  private gitNext = 0
  private head: string | null = null
  private mtimes: Map<string, number>
  private lastWhy: string | undefined
  private exiting = false
  private readonly agents: () => Agent[]

  constructor (opts: ReloaderOptions) {
    this.root = opts.root
    this.log = opts.log ?? createLogger('reload')
    this.importer = opts.importer ?? (url => import(url))
    this.git = opts.git ?? defaultGit(opts.root)
    this.watchFn = opts.watch ?? defaultWatch
    this.now = opts.now ?? Date.now
    this.tickMs = opts.tickMs ?? 1000
    this.exitFn = opts.exit ?? (async (code) => {
      for (const a of this.agentList()) { try { await a.stop() } catch {} }
      setTimeout(() => process.exit(code), 300)
    })
    this.agents = opts.agents
    if (opts.hooks !== false) installReloadHooks(opts.root)
    this.mtimes = scanSources(opts.root)
  }

  private agentList (): Agent[] {
    return this.agents().filter(a => this.files.has(a))
  }

  /** Puts an agent under hot reload; `variantFile` is the file its definition came from. */
  manage (agent: Agent, variantFile: string): void {
    this.files.set(agent, variantFile)
    agent.reloader = this
  }

  /** Starts the background check (pending reloads, the watch and git triggers, the memory restart). */
  start (): void {
    if (this.timer) return
    this.timer = setInterval(() => { void this.tick() }, this.tickMs)
    this.timer.unref?.()
    void this.git(['rev-parse', 'HEAD']).then(h => { this.head = h }, () => {})
  }

  stop (): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.closeWatch?.()
    this.closeWatch = null
    if (this.watchTimer) clearTimeout(this.watchTimer)
  }

  /** The settings that turn triggers on: any agent with it on turns it on for the process. */
  private settings (): ReloadSettings & { anyWatch: boolean, anyGit: boolean } {
    const all = this.agentList().map(a => reloadSettings(a.settings))
    const base = all[0] ?? reloadSettings({})
    return {
      ...base,
      gitIntervalS: Math.min(...all.filter(s => s.git).map(s => s.gitIntervalS), base.gitIntervalS),
      maxGenerations: Math.min(...all.map(s => s.maxGenerations), base.maxGenerations),
      anyWatch: all.some(s => s.watch),
      anyGit: all.some(s => s.git)
    }
  }

  /** Is now a quiet moment for this agent? */
  verdict (agent: Agent, mode: 'reload' | 'restart' = 'reload'): QuietVerdict {
    const cur = agent.currentAction
    const now = this.now()
    let health: number | null = null
    try { health = agent.inSession ? agent.adapter.self()?.health ?? null : null } catch {}
    let calm = null
    try { calm = agent.inSession ? agent.adapter.calm?.() ?? null : null } catch {}
    return quietMoment({
      connected: agent.inSession,
      action: cur ? { name: cur.name, priority: cur.priority, longRunning: !!agent.getAction(cur.name)?.longRunning } : null,
      health,
      calm,
      hurtAgoMs: agent.lastHurtAt ? now - agent.lastHurtAt : null
    }, { mode })
  }

  /** The first agent that isn't at a quiet moment, and why; null when all are. */
  private notQuiet (mode: 'reload' | 'restart'): string | null {
    for (const a of this.agentList()) {
      const v = this.verdict(a, mode)
      if (!v.quiet) return `${a.username}: ${v.reason}`
    }
    return null
  }

  /** One line for the owner: generation, what is pending, which triggers are on. */
  describe (): string {
    const s = this.settings()
    const parts = [`code generation ${this.generation} (${this.loaded} of ${s.maxGenerations} reloads before a restart)`]
    if (this.running) parts.push('reloading now')
    if (this.pending) parts.push(`reload pending (${this.pending.reason})${this.lastWhy ? `, waiting: ${this.lastWhy}` : ''}`)
    if (this.restartReason) parts.push(`restart pending: ${this.restartReason}`)
    parts.push(`watch ${s.anyWatch ? 'on' : 'off'}, git ${s.anyGit ? `every ${s.gitIntervalS} s` : 'off'}`)
    return parts.join('; ')
  }

  /**
   * Asks for a reload. Runs it now when forced or when every agent is at a quiet moment,
   * otherwise queues it for the next one (requests merge) and says what it waits for.
   */
  async request (req: ReloadRequest): Promise<{ ok: boolean, message: string }> {
    if (this.running) return { ok: false, message: 'a reload is already running' }
    if (this.pending) {
      this.pending.force ||= !!req.force
      this.pending.reason = `${this.pending.reason}; ${req.reason}`
    } else {
      this.pending = { reason: req.reason, force: !!req.force, since: this.now(), notify: [] }
    }
    const why = this.pending.force ? null : this.notQuiet('reload')
    if (why) {
      // told once it ran; a reload that runs right away answers through the return value
      if (req.notify) this.pending.notify.push(req.notify)
      this.lastWhy = why
      this.log.info(`reload queued (${req.reason}), waiting for a quiet moment: ${why}`)
      return { ok: true, message: `reloading at the next quiet moment (now: ${why})` }
    }
    const r = await this.runPending()
    return { ok: !!r?.ok, message: r ? summary(r) : 'nothing to reload' }
  }

  private async runPending (): Promise<ReloadReport | null> {
    const p = this.pending
    if (!p || this.running) return null
    this.pending = null
    this.lastWhy = undefined
    const r = await this.reloadNow(p.reason)
    for (const n of p.notify) { try { n(summary(r)) } catch {} }
    return r
  }

  /** Imports a new generation and hands it to every agent now (no quiet check). */
  async reloadNow (reason: string): Promise<ReloadReport> {
    const t0 = this.now()
    this.running = true
    const gen = this.nextGen++
    const report: ReloadReport = { ok: false, generation: this.generation, ms: 0, head: null, filesChanged: 0, stableChanged: [], agents: [] }
    try {
      report.head = await this.git(['rev-parse', 'HEAD']).catch(() => null)
      const changes = this.scanChanges()
      report.filesChanged = changes.reloadable + changes.stable.length
      report.stableChanged = changes.stable
      const defs = new Map<string, BotDefinition>()
      this.loaded++
      try {
        for (const file of new Set(this.files.values())) {
          const mod = await this.importer(generationUrl(file, gen)) as { default?: BotDefinition }
          const def = mod?.default
          if (!def?.name || !Array.isArray(def.skills) || !Array.isArray(def.brains)) throw new Error(`${relative(this.root, file)} has no default defineVariant({...}) export`)
          defs.set(file, def)
        }
      } catch (e) {
        report.error = `loading generation ${gen}: ${(e as Error).message}`
        return report
      }
      for (const agent of this.agentList()) {
        const def = defs.get(this.files.get(agent)!)!
        const outcome = await agent.reloadCode(def, { generation: gen, actionWaitMs: reloadSettings(agent.settings).actionWaitS * 1000 })
        report.agents.push({ name: agent.username, outcome })
      }
      report.ok = report.agents.length > 0 && report.agents.every(a => a.outcome.ok)
      if (report.agents.some(a => a.outcome.ok)) this.generation = gen
      if (!report.ok) report.error = report.agents.filter(a => !a.outcome.ok).map(a => `${a.name}: ${a.outcome.error}`).join('; ') || 'no agents'
      if (changes.stable.length) this.scheduleRestart(`stable files changed (${changes.stable.slice(0, 3).join(', ')}${changes.stable.length > 3 ? ', ...' : ''}); they load only on a restart`)
      return report
    } finally {
      report.generation = this.generation
      report.ms = this.now() - t0
      this.running = false
      this.logReport(reason, gen, report)
      const max = this.settings().maxGenerations
      if (this.loaded >= max) this.scheduleRestart(`${this.loaded} code generations in memory (reload.maxGenerations ${max})`)
    }
  }

  private logReport (reason: string, gen: number, r: ReloadReport): void {
    const head = r.head ? r.head.slice(0, 7) : 'no git'
    for (const { name, outcome: o } of r.agents) {
      const keys = ['botListeners', 'clientListeners', 'codeListeners', 'codeTimers']
      const counts = keys.filter(k => k in o.before || k in o.after).map(k => `${k} ${o.before[k] ?? '?'} -> ${o.after[k] ?? '?'}`).join(', ')
      const line = `${name}: code reload to generation ${gen} ${o.ok ? 'done' : `rolled back (${o.error})`} in ${o.ms} ms (${reason}; HEAD ${head}, ${r.filesChanged} files changed): disposed ${fmtCounts(o.disposed)}; ${counts}${o.resumed.length ? `; resumed ${o.resumed.join(', ')}` : ''}${o.aborted ? `; aborted ${o.aborted}` : ''}`
      if (o.ok) this.log.info(line, { generation: gen, head: r.head, filesChanged: r.filesChanged, ms: o.ms, disposed: o.disposed, before: o.before, after: o.after })
      else this.log.warn(line)
    }
    if (!r.agents.length && r.error) this.log.warn(`code reload to generation ${gen} failed in ${r.ms} ms, still on generation ${r.generation} (${reason}; HEAD ${head}): ${r.error}`)
  }

  /** Files changed on disk since the last scan: reloadable count and the stable ones by name. */
  private scanChanges (): { reloadable: number, stable: string[] } {
    const now = scanSources(this.root)
    let reloadable = 0
    const stable: string[] = []
    for (const [f, m] of now) {
      if (this.mtimes.get(f) === m) continue
      if (isStablePath(f)) stable.push(f)
      else if (isReloadablePath(f)) reloadable++
    }
    for (const f of this.mtimes.keys()) if (!now.has(f) && isReloadablePath(f)) reloadable++
    this.mtimes = now
    return { reloadable, stable }
  }

  /** Restart the process at the next quiet moment (the supervisor starts it again). */
  scheduleRestart (reason: string): void {
    if (this.restartReason) return
    this.restartReason = reason
    this.log.info(`restarting at the next quiet moment: ${reason}`)
  }

  /** One check: the triggers, a pending reload, a pending restart. */
  async tick (): Promise<void> {
    if (this.exiting) return
    const s = this.settings()
    // reload.watch
    if (s.anyWatch && !this.closeWatch) {
      this.closeWatch = this.watchFn(this.root, rel => this.onFileChange(rel, s.watchDebounceMs))
      this.log.info('watching src/ and variants/ for changes (reload.watch)')
    } else if (!s.anyWatch && this.closeWatch) {
      this.closeWatch()
      this.closeWatch = null
    }
    // reload.git
    if (s.anyGit && !this.gitBusy && this.now() >= this.gitNext) {
      this.gitNext = this.now() + s.gitIntervalS * 1000
      void this.pullOnce()
    }
    if (this.running) return
    if (this.pending) {
      const why = this.pending.force ? null : this.notQuiet('reload')
      if (why) {
        if (why !== this.lastWhy) this.log.debug(`reload waiting: ${why}`)
        this.lastWhy = why
      } else {
        await this.runPending()
      }
      return
    }
    if (this.restartReason && !this.notQuiet('restart')) {
      this.exiting = true
      const code = s.restartExitCode
      this.log.info(`restarting the process now (exit ${code}): ${this.restartReason}`)
      this.stop()
      await this.exitFn(code, this.restartReason)
    }
  }

  private onFileChange (rel: string, debounceMs: number): void {
    if (!rel.endsWith('.ts') || (!isReloadablePath(rel) && !isStablePath(rel))) return
    this.changed.add(rel)
    if (this.watchTimer) clearTimeout(this.watchTimer)
    this.watchTimer = setTimeout(() => {
      this.watchTimer = null
      const files = [...this.changed]
      this.changed.clear()
      void this.request({ reason: `${files.length} file${files.length === 1 ? '' : 's'} changed (${files.slice(0, 2).join(', ')}${files.length > 2 ? ', ...' : ''})` })
    }, debounceMs)
    this.watchTimer.unref?.()
  }

  /** git pull --ff-only; queues a reload when HEAD moved. */
  async pullOnce (): Promise<boolean> {
    if (this.gitBusy) return false
    this.gitBusy = true
    try {
      const before = this.head ?? await this.git(['rev-parse', 'HEAD'])
      await this.git(['pull', '--ff-only', '--quiet'])
      const after = await this.git(['rev-parse', 'HEAD'])
      this.head = after
      if (after === before) return false
      this.log.info(`git: HEAD moved ${before.slice(0, 7)} -> ${after.slice(0, 7)}`)
      void this.request({ reason: `git ${before.slice(0, 7)}..${after.slice(0, 7)}` })
      return true
    } catch (e) {
      this.log.warn(`git pull failed: ${(e as Error).message}`)
      return false
    } finally {
      this.gitBusy = false
    }
  }
}

/** One line for chat: what the reload did. */
export function summary (r: ReloadReport): string {
  if (!r.ok) return `reload failed, still on code generation ${r.generation}: ${r.error ?? 'unknown error'}`
  const d = r.agents.reduce((n, a) => n + a.outcome.disposed.listeners + a.outcome.disposed.timers, 0)
  return `reloaded: code generation ${r.generation}${r.head ? ` (${r.head.slice(0, 7)})` : ''}, ${r.filesChanged} files changed, ${r.ms} ms, ${d} old listeners and timers removed${r.stableChanged.length ? '; core files changed too, restarting at a quiet moment' : ''}`
}
