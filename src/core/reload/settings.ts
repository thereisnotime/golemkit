// settings.reload (profile `settings: reload:` or !config_set reload.*): the hot reload triggers
// and limits. docs/guide/hot-reload.md
import { z } from 'zod'

export const RELOAD_DEFAULTS = {
  /** Reload when a .ts file under src/ or variants/ changes (debounced). */
  watch: false,
  /** Run `git pull --ff-only` every gitIntervalS and reload when HEAD moves. */
  git: false,
  gitIntervalS: 300,
  /** Quiet period after the last file change before a watch reload, ms. */
  watchDebounceMs: 1500,
  /** Code generations to load before restarting the process once at a quiet moment (old ones stay in memory). */
  maxGenerations: 20,
  /** How long a reload lets the running job finish before aborting it, seconds. */
  actionWaitS: 20,
  /** Exit code of that restart: non-zero so `Restart=on-failure` and `--restart=on-failure` bring it back. */
  restartExitCode: 75
}

export type ReloadSettings = typeof RELOAD_DEFAULTS

export const ReloadSettingsSchema = z.object({
  watch: z.boolean(),
  git: z.boolean(),
  gitIntervalS: z.number().min(30).max(86_400),
  watchDebounceMs: z.number().min(100).max(60_000),
  maxGenerations: z.number().int().min(1).max(1000),
  actionWaitS: z.number().min(0).max(600),
  restartExitCode: z.number().int().min(1).max(255)
}).partial()

/** settings.reload with defaults; bad values fall back on the default. */
export function reloadSettings (settings: Record<string, unknown> | undefined): ReloadSettings {
  const raw = (settings?.reload ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = { ...RELOAD_DEFAULTS }
  const shape = ReloadSettingsSchema.shape as Record<string, z.ZodType>
  for (const k of Object.keys(RELOAD_DEFAULTS)) {
    if (raw[k] === undefined) continue
    const r = shape[k]!.safeParse(raw[k])
    if (r.success && r.data !== undefined) out[k] = r.data
  }
  return out as ReloadSettings
}
