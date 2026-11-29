// Runs one scenario and measures it (docs/guide/scenarios.md). Game-agnostic: the game side
// builds the world, starts the bot and answers the goal question through a ScenarioSession; this
// loop only samples health and position, counts deaths and stuck time, and decides pass or fail.
import type { Pos } from '../adapter.ts'
import type { ScenarioResult, ScenarioSpec } from './types.ts'

export interface ScenarioSample {
  alive: boolean
  health: number | null
  pos: Pos | null
}

/** One scenario in progress, from the game side. */
export interface ScenarioSession {
  /** The bot's state now; null while it isn't in the world (reconnecting). */
  sample (): ScenarioSample | null
  /** Does the goal hold now? */
  goal (): Promise<boolean> | boolean
  /** Survive scenarios with an end condition (spec.endGoal): does it hold at the time limit? */
  endGoal? (): Promise<boolean> | boolean
  /** A rule broken that fails the scenario at once (dug in a protected zone, ...), else null. */
  violation? (): string | null
  /** Called on every death. */
  onDeath (fn: () => void): void
  /** Extra facts for the record at the end. */
  details? (): Record<string, unknown>
  /** Stops the bot and cleans up the world. Always called, also after an error. */
  stop (): Promise<void>
}

export interface ScenarioDriver<S, G> {
  /** Builds the world, puts the bot in it and gives it the task. */
  start (spec: ScenarioSpec<S, G>): Promise<ScenarioSession>
}

export interface ScenarioRunOptions {
  tickMs: number
  /** Moving less than `radius` blocks for `windowS` seconds while the goal is open counts as stuck from then on. */
  stuck: { radius: number, windowS: number }
  now: () => number
  sleep: (ms: number) => Promise<void>
  /** Stop early (Ctrl-C): the result is a harness error. */
  signal?: AbortSignal
  log?: (line: string) => void
}

export const RUN_DEFAULTS: ScenarioRunOptions = {
  tickMs: 1000,
  stuck: { radius: 1.5, windowS: 15 },
  now: Date.now,
  sleep: ms => new Promise(r => setTimeout(r, ms))
}

/** Tracks damage and stuck time from samples. Pure state machine, exported for tests. */
export class ScenarioMeter {
  damage = 0
  stuckS = 0
  private lastHealth: number | null = null
  private anchor: { pos: Pos, t: number } | null = null
  private counted = false
  private lastT: number | null = null
  private readonly stuck: ScenarioRunOptions['stuck']

  constructor (stuck: ScenarioRunOptions['stuck']) { this.stuck = stuck }

  /** One sample at time `t` (ms); `open` = the goal doesn't hold yet. */
  add (s: ScenarioSample | null, t: number, open: boolean): void {
    const prevT = this.lastT
    this.lastT = t
    if (!s) { this.anchor = null; this.counted = false; return }
    if (s.health !== null) {
      if (this.lastHealth !== null && s.health < this.lastHealth) this.damage += this.lastHealth - s.health
      // after a respawn health comes back: start from there
      this.lastHealth = s.alive ? s.health : 0
    }
    if (!s.alive || !s.pos || !open) { this.anchor = null; this.counted = false; return }
    const p = s.pos
    if (!this.anchor || Math.hypot(p.x - this.anchor.pos.x, p.y - this.anchor.pos.y, p.z - this.anchor.pos.z) > this.stuck.radius) {
      this.anchor = { pos: p, t }
      this.counted = false
      return
    }
    if (this.counted) { if (prevT !== null) this.stuckS += (t - prevT) / 1000; return }
    const since = (t - this.anchor.t) / 1000
    if (since >= this.stuck.windowS) { this.stuckS += since; this.counted = true }
  }
}

export async function runScenario<S, G> (spec: ScenarioSpec<S, G>, driver: ScenarioDriver<S, G>, options: Partial<ScenarioRunOptions> = {}): Promise<ScenarioResult> {
  const o: ScenarioRunOptions = { ...RUN_DEFAULTS, ...options, stuck: { ...RUN_DEFAULTS.stuck, ...options.stuck } }
  const base = { id: spec.id, category: spec.category, kind: spec.kind, seed: spec.seed, title: spec.title }
  const t0 = o.now()
  const secs = () => Math.round((o.now() - t0) / 100) / 10
  let session: ScenarioSession
  try {
    session = await driver.start(spec)
  } catch (e) {
    return { ...base, passed: false, reason: 'setup failed', timeToGoalS: null, durationS: secs(), damageTaken: 0, deaths: 0, stuckS: 0, error: `setup: ${(e as Error).message}` }
  }
  const started = o.now()
  const elapsed = () => (o.now() - started) / 1000
  const meter = new ScenarioMeter(o.stuck)
  let deaths = 0
  session.onDeath(() => { deaths++ })
  let passed = false
  let reason = ''
  let timeToGoalS: number | null = null
  let error: string | undefined
  try {
    while (true) {
      if (o.signal?.aborted) { error = 'stopped'; reason = 'stopped'; break }
      const s = session.sample()
      let held = false
      try { held = !!s?.alive && await session.goal() } catch (e) { o.log?.(`goal check: ${(e as Error).message}`) }
      meter.add(s, o.now(), !held)
      const broke = session.violation?.() ?? null
      if (broke) { reason = broke; break }
      if (deaths > 0) { reason = `died after ${Math.round(elapsed())} s`; break }
      if (held) {
        timeToGoalS = Math.round(elapsed() * 10) / 10
        passed = true
        reason = spec.pass === 'survive' ? `goal reached early after ${Math.round(timeToGoalS)} s` : `goal reached after ${Math.round(timeToGoalS)} s`
        break
      }
      if (elapsed() >= spec.timeLimitS) {
        if (spec.pass === 'survive') {
          passed = !!s?.alive || s === null
          timeToGoalS = spec.timeLimitS
          reason = passed ? `survived ${spec.timeLimitS} s` : 'not alive at the end'
          if (passed && spec.endGoal !== undefined && session.endGoal) {
            let held = false
            try { held = !!await session.endGoal() } catch (e) { o.log?.(`end goal check: ${(e as Error).message}`) }
            if (!held) { passed = false; reason = `alive at ${spec.timeLimitS} s, but the end condition does not hold` }
          }
        } else reason = `time limit ${spec.timeLimitS} s`
        break
      }
      await o.sleep(o.tickMs)
    }
  } catch (e) {
    error = `run: ${(e as Error).message}`
    reason = 'harness error'
  }
  let details: Record<string, unknown> | undefined
  try { details = session.details?.() } catch {}
  try { await session.stop() } catch (e) { o.log?.(`cleanup: ${(e as Error).message}`) }
  return {
    ...base,
    passed: error ? false : passed,
    reason,
    timeToGoalS,
    durationS: secs(),
    damageTaken: Math.round(meter.damage * 10) / 10,
    deaths,
    stuckS: Math.round(meter.stuckS),
    ...(error ? { error } : {}),
    ...(details ? { details } : {})
  }
}
