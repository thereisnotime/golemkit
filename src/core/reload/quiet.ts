// When hot reload may swap the code, and when the process may restart to free old generations:
// a pure decision on a snapshot (docs/guide/hot-reload.md#quiet-moments). A reload only stops
// brains for a moment and restarts follow/guard, but not mid-fight, mid-air or under water; a
// restart drops the connection, so it also waits for the current job to end.
import { PRIORITY } from '../action.ts'

/** Facts the game adapter reports about the bot's situation (GameAdapter.calm). */
export interface CalmFacts {
  /** Falling or jumping: not on the ground, not swimming or climbing. */
  airborne: boolean
  /** Head under water (or another liquid). */
  submerged: boolean
  /** On fire or in lava. */
  burning: boolean
  /** Hostile mobs within a short range (about 10 blocks). */
  hostilesNear: number
  /** Can't be hurt (Minecraft: creative or spectator). Flying, water, fire, mobs and health don't matter then. */
  invulnerable?: boolean
}

export interface QuietInput {
  /** In the world. Not connected is always quiet: there is nothing to interrupt. */
  connected: boolean
  /** The action holding the body, if any. */
  action: { name: string, priority: number, longRunning: boolean } | null
  health: number | null
  calm: CalmFacts | null
  /** Milliseconds since the bot was last hurt (null: not this session). */
  hurtAgoMs: number | null
}

export interface QuietOptions {
  /** 'reload' (default) or 'restart' (also waits for any job that isn't long-running). */
  mode?: 'reload' | 'restart'
  /** Health below this is not quiet. Default 8 (of 20). */
  minHealth?: number
  /** Hurt this recently is not quiet. Default 10 s. */
  hurtQuietMs?: number
}

export interface QuietVerdict {
  quiet: boolean
  /** Why not, for the log and the owner ("in the air", "fighting: defend"). */
  reason?: string
}

export const QUIET_DEFAULTS = { minHealth: 8, hurtQuietMs: 10_000 }

export function quietMoment (input: QuietInput, opts: QuietOptions = {}): QuietVerdict {
  if (!input.connected) return { quiet: true }
  const minHealth = opts.minHealth ?? QUIET_DEFAULTS.minHealth
  const hurtQuietMs = opts.hurtQuietMs ?? QUIET_DEFAULTS.hurtQuietMs
  const a = input.action
  if (a && a.priority >= PRIORITY.reflex) return { quiet: false, reason: `reflex running: ${a.name}` }
  const c = input.calm
  // a bot that can't be hurt (creative) is always calm enough: Gex flies all the time while building,
  // so 'in the air' held every reload back for good
  if (c?.invulnerable) return opts.mode === 'restart' && a && !a.longRunning ? { quiet: false, reason: `busy: ${a.name}` } : { quiet: true }
  if (c?.airborne) return { quiet: false, reason: 'in the air' }
  if (c?.submerged) return { quiet: false, reason: 'under water' }
  if (c?.burning) return { quiet: false, reason: 'on fire' }
  if (c && c.hostilesNear > 0) return { quiet: false, reason: `${c.hostilesNear} hostile mob${c.hostilesNear === 1 ? '' : 's'} close` }
  if (input.health !== null && input.health < minHealth) return { quiet: false, reason: `low health (${Math.round(input.health)})` }
  if (input.hurtAgoMs !== null && input.hurtAgoMs < hurtQuietMs) return { quiet: false, reason: `hurt ${Math.round(input.hurtAgoMs / 1000)} s ago` }
  if (opts.mode === 'restart' && a && !a.longRunning) return { quiet: false, reason: `busy: ${a.name}` }
  return { quiet: true }
}
