// settings.autonomy (profile `autonomy:`; the numbers and switches also via !config_set
// autonomy.*): when to look for problems, which coding agent fixes them, how the result is
// checked and published. docs/guide/autonomy.md
//
// agentCommand, check, frameworkRepo and rules are profile-only: they are shell commands and
// prompt text, so an in-game toggle (anyone who can pass for an owner on an offline server)
// can't change them.
import { z } from 'zod'
import { toggleSettings } from '../toggles.ts'

export const AUTONOMY_DEFAULTS = {
  /** Look for problems and start runs on its own. The owner's `autonomy run` works either way. */
  enabled: false,
  /**
   * The coding agent, run with `sh -c` in the run's worktree; the brief also comes on stdin.
   * Placeholders: {promptFile} {prompt} {worktree} {golemkit} {runDir} {maxBudgetUsd} (shell-quoted).
   */
  agentCommand: 'claude -p --permission-mode acceptEdits --output-format json --no-session-persistence',
  /** The gate, run in the worktree; '' = `node <golemkit>/src/cli.ts check {worktree}`. Same placeholders. */
  check: '',
  /**
   * Run the profile step (`cli.ts check {worktree} --only profile`: golem.yaml loaded and its
   * behaviour options validated the way `run` does) before a custom `check` too. The default
   * check includes it already.
   */
  checkProfile: true,
  /** Commit a change that passed the check (the instance must be a git repo). */
  git: false,
  /** Push that commit to `branch` (pull --rebase first; a conflict aborts and is reported). */
  push: false,
  /** Fixes that belong in golemkit: open a PR there from a branch with `gh` (never pushes golemkit's main). */
  frameworkPrs: false,
  /**
   * The LLM brain knows about autonomy (a short system prompt section and a status line on owner
   * chat turns) and offers owners the request_fix tool. Off: the brain doesn't mention it.
   */
  llmRequests: true,
  /** The instance branch runs start from and push to. */
  branch: 'main',
  remote: 'origin',
  /** owner/repo for framework PRs; '' = from golemkit's origin remote. */
  frameworkRepo: '',
  /** Extra standing rules for every brief (the instance's own: places to keep away from, ...). */
  rules: [] as string[],
  /** Seconds between two looks at the journal and status. */
  checkIntervalS: 300,
  /** Minutes between the end of one run and the start of the next. */
  minGapMinutes: 30,
  /** The same problem (fingerprint) is worked on at most this often, minutes. */
  cooldownMinutes: 360,
  /** Runs per problem within attemptWindowHours before it is left to the owner. */
  maxAttempts: 3,
  attemptWindowHours: 72,
  /** Runs a day at most (manual ones count too). */
  maxRunsPerDay: 4,
  /** Minutes of agent time a day at most. */
  dailyMinutes: 120,
  /** Agent cost a day at most, USD, when the agent reports it (0 = no limit). */
  maxCostUsdPerDay: 0,
  /** {maxBudgetUsd} in agentCommand: one run's spending limit for agents that take one (claude --max-budget-usd). */
  maxBudgetUsd: 5,
  /** One run's time limit, minutes: the agent is killed after it. */
  runTimeoutMinutes: 30,
  /** The check's time limit, minutes. */
  checkTimeoutMinutes: 10,
  /** Keep the worktree after a run that committed or found nothing (failed and uncommitted runs are always kept). */
  keepWorktrees: false,
  /** Journal look-back for the detector, hours. */
  windowHours: 24,
  /** This many deaths within that many minutes are a death loop. */
  deathLoop: { deaths: 3, minutes: 30 },
  /** This many deaths of the same cause within windowHours are a problem too. */
  deathsPerCause: 6,
  /** Status "stuck" for this long. */
  stuckMinutes: 30,
  /** In the same spot (samePosRadius blocks) for this long while it wants to work. */
  samePosMinutes: 90,
  samePosRadius: 4,
  /** The same action failing with the same message this often within that many minutes. */
  failures: { count: 6, minutes: 60 },
  /** Idle or stuck with a blocker for this long. */
  idleBlockerMinutes: 90,
  /** Crashes (the process ended without a clean stop) within windowHours. */
  crashes: 1,
  /** After an autonomy commit: deaths + failures in `hours` after it above `factor` x the hours before (and at least minEvents) = regression; reverting is a candidate fix. */
  regression: { hours: 6, factor: 2, minEvents: 4 },
  /**
   * The scenario gate (docs/guide/scenarios.md#the-autonomy-gate): after the check passes, run the
   * problem category's randomized scenarios against the local test server and refuse to commit
   * when that category's pass rate drops more than maxDrop below the instance's baseline
   * (scenarios/baseline.json in the instance repo; written on the first run, raised when a run
   * does better). No test server running: skipped unless requireServer.
   */
  scenarios: { enabled: false, runs: 3, maxDrop: 0.2, timeoutMinutes: 45, requireServer: false }
}

export type AutonomySettings = typeof AUTONOMY_DEFAULTS

const pos = (max: number) => z.number().min(0).max(max)
export const AutonomySettingsSchema = z.object({
  enabled: z.boolean(),
  agentCommand: z.string().min(1),
  check: z.string(),
  checkProfile: z.boolean(),
  git: z.boolean(),
  push: z.boolean(),
  frameworkPrs: z.boolean(),
  llmRequests: z.boolean(),
  branch: z.string().regex(/^[\w./-]+$/),
  remote: z.string().regex(/^[\w.-]+$/),
  frameworkRepo: z.string().regex(/^$|^[\w.-]+\/[\w.-]+$/),
  rules: z.array(z.string()),
  checkIntervalS: z.number().min(30).max(86_400),
  minGapMinutes: pos(10_080),
  cooldownMinutes: pos(100_000),
  maxAttempts: z.number().int().min(1).max(100),
  attemptWindowHours: z.number().min(1).max(10_000),
  maxRunsPerDay: z.number().int().min(0).max(100),
  dailyMinutes: pos(1440),
  maxCostUsdPerDay: pos(10_000),
  maxBudgetUsd: z.number().min(0.1).max(1000),
  runTimeoutMinutes: z.number().min(1).max(720),
  checkTimeoutMinutes: z.number().min(1).max(240),
  keepWorktrees: z.boolean(),
  windowHours: z.number().min(1).max(720),
  deathLoop: z.object({ deaths: z.number().int().min(2).max(100), minutes: z.number().min(1).max(1440) }).partial().strict(),
  deathsPerCause: z.number().int().min(1).max(1000),
  stuckMinutes: z.number().min(1).max(10_080),
  samePosMinutes: z.number().min(1).max(10_080),
  samePosRadius: z.number().min(0).max(1000),
  failures: z.object({ count: z.number().int().min(2).max(1000), minutes: z.number().min(1).max(10_080) }).partial().strict(),
  idleBlockerMinutes: z.number().min(1).max(10_080),
  crashes: z.number().int().min(0).max(100),
  regression: z.object({ hours: z.number().min(0.5).max(168), factor: z.number().min(1).max(100), minEvents: z.number().int().min(1).max(1000) }).partial().strict(),
  scenarios: z.object({ enabled: z.boolean(), runs: z.number().int().min(1).max(50), maxDrop: z.number().min(0).max(1), timeoutMinutes: z.number().min(1).max(600), requireServer: z.boolean() }).partial().strict()
}).partial()

/** Keys only a profile can set (commands and prompt text). */
export const AUTONOMY_PROFILE_ONLY = ['agentCommand', 'check', 'checkProfile', 'frameworkRepo', 'rules', 'branch', 'remote'] as const

/** settings.autonomy with defaults; the toggles' keys go through their schemas, the profile-only ones through this file's. */
export function autonomySettings (settings: Record<string, unknown> | undefined): AutonomySettings {
  const raw = (settings?.autonomy ?? {}) as Record<string, unknown>
  const out = toggleSettings('autonomy', raw, AUTONOMY_DEFAULTS)
  const shape = AutonomySettingsSchema.shape as Record<string, z.ZodType>
  for (const k of AUTONOMY_PROFILE_ONLY) {
    if (raw[k] === undefined) continue
    const r = shape[k]!.safeParse(raw[k])
    if (r.success && r.data !== undefined) (out as Record<string, unknown>)[k] = r.data
  }
  return out
}
