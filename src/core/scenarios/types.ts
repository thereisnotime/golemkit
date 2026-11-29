// Scenario types (docs/guide/scenarios.md). Game-agnostic: a scenario's setup and goal are the
// game adapter's own data; the core only runs, measures and scores them.

/** The three problem categories the bot's planners own; every scenario belongs to one. */
export const CATEGORIES = ['movement', 'safety', 'needs'] as const
export type Category = typeof CATEGORIES[number]

export function isCategory (s: unknown): s is Category {
  return typeof s === 'string' && (CATEGORIES as readonly string[]).includes(s)
}

/**
 * One generated scenario: what to build, what the bot is asked to do, when it has made it.
 * `setup` and `goal` are game-specific data (Minecraft: commands, a start, a goal predicate).
 */
export interface ScenarioSpec<Setup = unknown, Goal = unknown> {
  /** `<category>/<kind>#<seed>`: with the seed it replays exactly. */
  id: string
  category: Category
  /** The generator: tree_top, flooded_shaft, mob_group, ... */
  kind: string
  seed: number
  /** One human line: what this instance of the generator is. */
  title: string
  /** Real seconds before it counts as a failure (survive goals pass at the limit instead). */
  timeLimitS: number
  /** reach: the goal predicate must hold; survive: alive at the time limit (the goal, if it holds earlier, ends it early). */
  pass: 'reach' | 'survive'
  setup: Setup
  goal: Goal
  /** survive only: must also hold at the time limit (still sheltered at dawn, ...). */
  endGoal?: Goal
}

/** What one scenario run measured. */
export interface ScenarioResult {
  id: string
  category: Category
  kind: string
  seed: number
  title: string
  passed: boolean
  /** Why it passed or failed, one line. */
  reason: string
  /** Seconds until the goal held; null when it never did. */
  timeToGoalS: number | null
  durationS: number
  /** Health lost over the run (sum of drops), deaths included. */
  damageTaken: number
  deaths: number
  /** Seconds spent within a small radius while the goal was still open (see ScenarioRunOptions.stuck). */
  stuckS: number
  /** Setup or harness failure: the run says nothing about the bot and is left out of the pass rate. */
  error?: string
  /** Anything else the game side wants on the record (start, goal, final position, ...). */
  details?: Record<string, unknown>
}

/** Per-category numbers over a set of results. */
export interface CategoryScore {
  category: Category
  /** Runs that measured the bot (harness errors excluded). */
  runs: number
  passed: number
  /** passed / runs, 0..1; null with no runs. */
  passRate: number | null
  /** Mean time to goal over the passed runs, seconds. */
  meanTimeS: number | null
  meanDamage: number | null
  deaths: number
  meanStuckS: number | null
  errors: number
  /** Kinds that failed, with how often. */
  failedKinds: Record<string, number>
}

export type Scorecard = Partial<Record<Category, CategoryScore>>

/** A stored reference to compare later runs against. */
export interface Baseline {
  version: 1
  createdAt: string
  /** The bot the numbers are for (a profile name or an instance). */
  bot: string
  /** Master seed and runs per category: rerunning with them gives the same scenarios. */
  seed: number
  runs: number
  /** Runs per category when they differ from `runs` (a category measured on its own). */
  runsBy?: Partial<Record<Category, number>>
  /** golemkit commit the baseline was measured on, when known. */
  commit?: string
  categories: Scorecard
  /** The scenario ids and outcomes, for a per-scenario diff. */
  results?: { id: string, passed: boolean }[]
}
