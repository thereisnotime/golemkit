// The scenario gate of an autonomy run (docs/guide/scenarios.md#the-autonomy-gate): which
// category to run, the command, and what its exit code means. Pure.
import { classifyProblem, type ProblemCategory } from '../scenarios/classify.ts'
import type { Problem } from './detect.ts'
import type { AutonomySettings } from './settings.ts'

/** Exit codes of scripts/scenarios/run.ts. */
export const SCENARIO_EXIT = { ok: 0, regressed: 1, usage: 2, noServer: 3 } as const

/** Run in the run's worktree; placeholders as in autonomy.check plus {category} {runs} {maxDrop}. */
export const SCENARIO_COMMAND = 'node {golemkit}/scripts/scenarios/run.ts {category} --bot {worktree} --runs {runs} --max-drop {maxDrop} --gate'

export interface ScenarioGateResult {
  category: ProblemCategory
  ok: boolean
  skipped: boolean
  detail: string
  ms?: number
}

/** The category whose scenarios the gate runs for a problem, or null to skip it. */
export function gateCategory (p: Problem): ProblemCategory {
  return classifyProblem(p).category
}

/** What the scenario command's exit means for the run. */
export function scenarioVerdict (category: ProblemCategory, r: { code: number | null, timedOut: boolean, output: string }, s: AutonomySettings['scenarios']): ScenarioGateResult {
  const last = r.output.trim().split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 300)
  if (r.timedOut) return { category, ok: false, skipped: false, detail: `the ${category} scenarios timed out after ${s.timeoutMinutes} min` }
  if (r.code === SCENARIO_EXIT.ok) return { category, ok: true, skipped: false, detail: `${category} scenarios held: ${last}` }
  if (r.code === SCENARIO_EXIT.noServer) {
    return s.requireServer
      ? { category, ok: false, skipped: false, detail: `no local test server for the ${category} scenarios (autonomy.scenarios.requireServer is on)` }
      : { category, ok: true, skipped: true, detail: `${category} scenarios skipped: no local test server running (just testserver up)` }
  }
  if (r.code === SCENARIO_EXIT.regressed) return { category, ok: false, skipped: false, detail: `the ${category} pass rate dropped below the baseline: ${last}` }
  return { category, ok: false, skipped: false, detail: `the ${category} scenarios failed to run (exit ${r.code}): ${last}` }
}
