// Autonomy mode (docs/guide/autonomy.md): detect problems, plan runs, brief a coding agent, gate and publish its change.
export { AUTONOMY_DEFAULTS, AutonomySettingsSchema, autonomySettings, type AutonomySettings } from './settings.ts'
export { detectProblems, manualProblem, recentEvidence, normalize, isFailure, SEVERITY, type Problem, type ProblemKind, type StatusSample, type CrashRecord, type AutonomyCommit, type DetectInput } from './detect.ts'
export { planRun, planRequest, runNotice, statusLine, usage, type RunRecord, type RunOutcome, type PlanDecision, type PlanInput, type RequestDecision, type RequestInput, type StatusLineInput } from './plan.ts'
export { buildBrief, cleanCommitMessage, fallbackSubject, scrubSecrets, STANDING_RULES, type BriefInput } from './brief.ts'
export { runOnce, defaultExec, fillCommand, parseCost, shq, DEFAULT_CHECK, PROFILE_CHECK, gateCommand, COMMIT_MSG_FILE, PROPOSAL_FILE, type Exec, type ExecResult, type ExecOptions, type RunContext } from './runner.ts'
export { AutonomySupervisor, type SupervisorOptions } from './supervisor.ts'
export { gateCategory, scenarioVerdict, SCENARIO_COMMAND, SCENARIO_EXIT, type ScenarioGateResult } from './scenarioGate.ts'
