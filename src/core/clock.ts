// A stopped day/night cycle. On a server with the cycle off (Minecraft: gamerule doDaylightCycle
// false) everything that waits for the morning waits forever: production Pax held its shelter
// for 18 hours at a night that never ended. The adapter says so when it knows (WorldTime.frozen);
// otherwise the clock is watched: samples of the world time that stop moving for `frozenAfterS`
// seconds mean it is stopped. Game-agnostic; clockStalled is pure (test/clock.test.ts).
import type { WorldTime } from './adapter.ts'

/** One look at the world clock: wall time (ms) and game ticks (day * 24000 + time of day). */
export interface ClockSample { at: number, ticks: number }

/** Game ticks a second when the clock runs. */
export const TICKS_PER_S = 20
/** A sample at most this often (ms), kept this long (ms). */
const SAMPLE_MS = 5000
const KEEP_MS = 10 * 60_000

export interface ClockSettings {
  /** Look for a stopped clock at all (the adapter's flag and the samples). Default true. */
  detectFrozen: boolean
  /** Seconds the time of day must stand still before it counts as stopped. Default 90. */
  frozenAfterS: number
}
export const CLOCK_DEFAULTS: ClockSettings = { detectFrozen: true, frozenAfterS: 90 }

/** settings.clock over the defaults; a wrong value keeps the default. */
export function clockSettings (raw: unknown): ClockSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  return {
    detectFrozen: typeof o.detectFrozen === 'boolean' ? o.detectFrozen : CLOCK_DEFAULTS.detectFrozen,
    frozenAfterS: typeof o.frozenAfterS === 'number' && o.frozenAfterS >= 10 && o.frozenAfterS <= 3600 ? o.frozenAfterS : CLOCK_DEFAULTS.frozenAfterS
  }
}

/**
 * True when the samples cover at least `windowS` seconds (default 90) up to `now` and the clock
 * moved less than `minRate` (default 0.1) of the 20 ticks a second it should. Only the samples
 * after the last jump count: a step backwards or forwards by much more than the time passed (a
 * /time set, a sleep to morning) starts the window again. A lagging server that runs the clock
 * slowly is not stopped. Pure.
 */
export function clockStalled (samples: readonly ClockSample[], now: number, o: { windowS?: number, minRate?: number } = {}): boolean {
  const windowMs = (o.windowS ?? 90) * 1000
  const minRate = o.minRate ?? 0.1
  if (samples.length < 2) return false
  const last = samples[samples.length - 1]!
  // the newest look must be recent: an old run of samples says nothing about now
  if (now - last.at > Math.max(windowMs, 30_000)) return false
  let first = samples.length - 1
  for (let i = samples.length - 1; i > 0; i--) {
    const a = samples[i - 1]!
    const b = samples[i]!
    const dt = Math.max(0, b.at - a.at) / 1000
    const dTicks = b.ticks - a.ticks
    if (dTicks < 0 || dTicks > TICKS_PER_S * dt * 2 + 200) break
    first = i - 1
  }
  const start = samples[first]!
  const span = last.at - start.at
  if (span < windowMs) return false
  const rate = (last.ticks - start.ticks) / (span / 1000)
  return rate < TICKS_PER_S * minRate
}

/** What timeFrozen needs from an agent. */
export interface ClockAgent {
  adapter: { time? (): WorldTime | null }
  settings?: Record<string, unknown>
}

const seen = new WeakMap<object, ClockSample[]>()

/** Records a sample of the agent's clock (at most every 5 s, the last 10 minutes); the samples. */
export function sampleClock (agent: ClockAgent, now = Date.now()): readonly ClockSample[] {
  let list = seen.get(agent)
  if (!list) { list = []; seen.set(agent, list) }
  let t: WorldTime | null | undefined
  try { t = agent.adapter.time?.() } catch { t = null }
  if (!t) return list
  const last = list[list.length - 1]
  if (!last || now - last.at >= SAMPLE_MS) {
    list.push({ at: now, ticks: t.day * 24_000 + (((t.timeOfDay % 24_000) + 24_000) % 24_000) })
    while (list.length && now - list[0]!.at > KEEP_MS) list.shift()
  }
  return list
}

/**
 * The world's day/night cycle is stopped: the adapter says so (WorldTime.frozen), or the clock
 * has not moved for clock.frozenAfterS seconds of samples taken here. False with
 * clock.detectFrozen off or a game without a clock.
 */
export function timeFrozen (agent: ClockAgent, now = Date.now()): boolean {
  const s = clockSettings(agent.settings?.clock)
  if (!s.detectFrozen) return false
  let t: WorldTime | null | undefined
  try { t = agent.adapter.time?.() } catch { t = null }
  if (!t) return false
  if (t.frozen === true) return true
  return clockStalled(sampleClock(agent, now), now, { windowS: s.frozenAfterS })
}

/** Morning will come: false when the clock is stopped, so waiting for the day is not an option. */
export function dawnComes (agent: ClockAgent, now = Date.now()): boolean {
  return !timeFrozen(agent, now)
}
