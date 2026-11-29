// Scenarios (docs/guide/scenarios.md): randomized, seeded situations per problem category, run
// against a private local test server, scored per category and compared to a baseline.
export { CATEGORIES, isCategory, type Category, type ScenarioSpec, type ScenarioResult, type CategoryScore, type Scorecard, type Baseline } from './types.ts'
export { seededRng, hash32, deriveSeed, type Rng } from './rng.ts'
export { categoryScore, scorecard, compareToBaseline, formatScorecard, makeBaseline, mergeBaseline, scenarioDiff, COMPARE_DEFAULTS, type CompareOptions, type CategoryComparison } from './score.ts'
export { notTestServer, assertTestServer, type ServerAddress } from './guard.ts'
export { classifyProblem, type ProblemCategory, type Classification } from './classify.ts'
export { runScenario, ScenarioMeter, RUN_DEFAULTS, type ScenarioSession, type ScenarioDriver, type ScenarioSample, type ScenarioRunOptions } from './runner.ts'
