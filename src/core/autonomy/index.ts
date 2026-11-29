// Autonomy mode (docs/guide/autonomy.md): detect problems, plan runs, brief a coding agent, gate and publish its change.
export { AUTONOMY_DEFAULTS, AutonomySettingsSchema, autonomySettings, type AutonomySettings } from './settings.ts'
export { detectProblems, manualProblem, normalize, isFailure, SEVERITY, type Problem, type ProblemKind, type StatusSample, type CrashRecord, type AutonomyCommit, type DetectInput } from './detect.ts'
export { planRun, usage, type RunRecord, type RunOutcome, type PlanDecision, type PlanInput } from './plan.ts'
export { buildBrief, cleanCommitMessage, fallbackSubject, scrubSecrets, STANDING_RULES, type BriefInput } from './brief.ts'
export { runOnce, defaultExec, fillCommand, parseCost, shq, DEFAULT_CHECK, COMMIT_MSG_FILE, PROPOSAL_FILE, type Exec, type ExecResult, type ExecOptions, type RunContext } from './runner.ts'
export { AutonomySupervisor, type SupervisorOptions } from './supervisor.ts'
