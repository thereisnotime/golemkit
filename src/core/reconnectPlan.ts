// Reconnect backoff: how long to wait after a session ends, and whether to come back at all.
// Pure (the agent passes the clock and the random source), game-agnostic.
//
//   retry:
//     reconnect:
//       enabled: true           # false = stay stopped after a disconnect
//       baseMs: 10000           # first wait after a disconnect
//       maxMs: 900000           # cap for disconnects while the server is up (15 min)
//       multiplier: 2           # growth per short session in a row
//       jitter: 0.25            # +-25 %
//       healthyMs: 300000       # a session this long starts the backoff over (5 min)
//       flapWindowMs: 1800000   # sliding window for reconnect counting (30 min)
//       flapLimit: 3            # more reconnects than this in the window = flapping
//       offlineBaseMs: 30000    # first wait when the server can't be reached
//       offlineMaxMs: 1800000   # cap for that (30 min)
//
// Three kinds of wait:
// - normal: the session was spawned. A healthy one (healthyMs or longer) starts over at baseMs;
//   a short one does NOT reset anything, the wait grows by `multiplier` per short session.
// - flapping: more than flapLimit reconnects in flapWindowMs. On top of the normal growth, every
//   reconnect over the limit adds one more step, so a server that drops the bot every minute gets
//   it back less and less often, up to maxMs. The wait never shrinks again until a healthy session.
// - offline: the session never spawned (refused, timeout, DNS, kicked at login). Its own streak,
//   from offlineBaseMs up to offlineMaxMs.
// See docs/guide/running.md#reconnecting.
import { z } from 'zod'

export const ReconnectSettingsSchema = z.object({
  enabled: z.boolean().optional().describe('reconnect after a disconnect (default on; off = stay stopped)'),
  baseMs: z.number().min(0).max(3_600_000).optional().describe('first wait after a disconnect, ms (default 10000)'),
  maxMs: z.number().min(0).max(86_400_000).optional().describe('longest wait while the server is up, ms (default 900000)'),
  multiplier: z.number().min(1).max(10).optional().describe('growth per short session in a row (default 2)'),
  jitter: z.number().min(0).max(1).optional().describe('random spread of a wait, fraction (default 0.25 = +-25 %)'),
  healthyMs: z.number().min(0).max(86_400_000).optional().describe('a session this long starts the backoff over, ms (default 300000)'),
  flapWindowMs: z.number().min(0).max(86_400_000).optional().describe('window for counting reconnects, ms (default 1800000)'),
  flapLimit: z.number().int().min(0).max(1000).optional().describe('more reconnects than this in the window counts as flapping (default 3)'),
  offlineBaseMs: z.number().min(0).max(3_600_000).optional().describe('first wait when the server cannot be reached, ms (default 30000)'),
  offlineMaxMs: z.number().min(0).max(86_400_000).optional().describe('longest wait while the server cannot be reached, ms (default 1800000)')
})

export interface ReconnectSettings {
  enabled: boolean
  baseMs: number
  maxMs: number
  multiplier: number
  jitter: number
  healthyMs: number
  flapWindowMs: number
  flapLimit: number
  offlineBaseMs: number
  offlineMaxMs: number
}

export const RECONNECT_DEFAULTS: ReconnectSettings = {
  enabled: true,
  baseMs: 10_000,
  maxMs: 900_000,
  multiplier: 2,
  jitter: 0.25,
  healthyMs: 300_000,
  flapWindowMs: 1_800_000,
  flapLimit: 3,
  offlineBaseMs: 30_000,
  offlineMaxMs: 1_800_000
}

/** settings.retry.reconnect, resolved: each bad or missing field falls back on its default. */
export function reconnectSettings (raw: unknown, fallback: ReconnectSettings = RECONNECT_DEFAULTS): ReconnectSettings {
  const out = { ...fallback }
  if (raw === false) return { ...out, enabled: false }
  if (!raw || typeof raw !== 'object') return out
  const shape = ReconnectSettingsSchema.shape
  for (const k of Object.keys(shape) as (keyof ReconnectSettings)[]) {
    const v = (raw as Record<string, unknown>)[k]
    if (v === undefined) continue
    const p = shape[k].safeParse(v)
    if (p.success && p.data !== undefined) (out as Record<string, unknown>)[k] = p.data
  }
  if (out.maxMs < out.baseMs) out.maxMs = out.baseMs
  if (out.offlineMaxMs < out.offlineBaseMs) out.offlineMaxMs = out.offlineBaseMs
  return out
}

export interface ReconnectState {
  /** Disconnects since the last healthy session (the one just planned included). */
  attempts: number
  /** Growth steps of the last wait while the server was up (-1 = none yet); never goes down until a healthy session. */
  steps: number
  /** Connection attempts in a row that never got into the world. */
  offline: number
  /** When spawned sessions ended, within flapWindowMs. */
  recent: number[]
}

export const RECONNECT_INITIAL: ReconnectState = { attempts: 0, steps: -1, offline: 0, recent: [] }

export interface SessionOutcome {
  /** When it got into the world, or null if it never did. */
  spawnedAt: number | null
  /** When the session ended. */
  endedAt: number
}

export type ReconnectKind = 'normal' | 'flapping' | 'offline'

export type ReconnectDecision =
  | { action: 'stop', state: ReconnectState }
  | { action: 'wait', waitMs: number, kind: ReconnectKind, attempt: number, recent: number, healthy: boolean, state: ReconnectState }

/** base * multiplier^steps, capped, then spread by +-jitter. */
export function growWait (base: number, max: number, multiplier: number, steps: number, jitter: number, rnd: () => number): number {
  const raw = Math.min(max, base * multiplier ** Math.max(0, steps))
  return Math.max(0, Math.round(raw * (1 + jitter * (2 * rnd() - 1))))
}

/** What to do after a session ended (not for 'learned' handshake rounds, which retry at once). */
export function planReconnect (state: ReconnectState, outcome: SessionOutcome, s: ReconnectSettings, rnd: () => number = Math.random): ReconnectDecision {
  const now = outcome.endedAt
  const recent = state.recent.filter(t => now - t < s.flapWindowMs)
  if (!s.enabled) return { action: 'stop', state: { ...state, recent } }

  if (outcome.spawnedAt === null) {
    const offline = state.offline + 1
    const next: ReconnectState = { ...state, offline, recent }
    const waitMs = growWait(s.offlineBaseMs, s.offlineMaxMs, s.multiplier, offline - 1, s.jitter, rnd)
    return { action: 'wait', waitMs, kind: 'offline', attempt: offline, recent: recent.length, healthy: false, state: next }
  }

  const healthy = now - outcome.spawnedAt >= s.healthyMs
  // a healthy session starts over: this disconnect is the first of a new streak
  const attempts = healthy ? 1 : state.attempts + 1
  const window = healthy ? [now] : [...recent, now]
  const over = window.length - s.flapLimit
  const flapping = !healthy && over > 0
  // one step per short session, plus one per reconnect over the limit; it never shrinks while the
  // window slides, only a healthy session brings it back to baseMs
  const steps = healthy ? 0 : Math.max(state.steps + 1, attempts - 1 + (flapping ? over : 0))
  const next: ReconnectState = { attempts, steps, offline: 0, recent: window }
  const waitMs = growWait(s.baseMs, s.maxMs, s.multiplier, steps, s.jitter, rnd)
  return { action: 'wait', waitMs, kind: flapping ? 'flapping' : 'normal', attempt: attempts, recent: window.length, healthy, state: next }
}

/** For the status snapshot: the reconnect wait in progress. */
export interface ReconnectStatus {
  kind: ReconnectKind
  attempt: number
  /** Reconnects in the flap window. */
  recent: number
  waitMs: number
  /** When it connects again, epoch ms. */
  until: number
}

/** The log line for a wait. */
export function reconnectLine (d: Extract<ReconnectDecision, { action: 'wait' }>, detail: string | undefined, s: ReconnectSettings): string {
  const why = d.kind === 'offline'
    ? `server unreachable (attempt ${d.attempt})`
    : d.kind === 'flapping'
      ? `flapping: ${d.recent} reconnects in ${Math.round(s.flapWindowMs / 60_000)} min (attempt ${d.attempt})`
      : d.healthy ? 'after a healthy session' : `short session (attempt ${d.attempt})`
  return `disconnected${detail ? ` (${detail})` : ''}, reconnecting in ${fmtWait(d.waitMs)}: ${why}`
}

function fmtWait (ms: number): string {
  const s = Math.round(ms / 1000)
  if (s < 120) return `${s}s`
  const m = Math.floor(s / 60)
  return s % 60 ? `${m}m${s % 60}s` : `${m}m`
}
