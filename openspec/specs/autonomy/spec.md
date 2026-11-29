# autonomy Specification

## Purpose
TBD - created by archiving change instances-autonomy. Update Purpose after archive.

## Requirements

### Requirement: Detect problems worth fixing
With autonomy on, the bot SHALL look at its journal, status samples, crash markers and its own commits every `autonomy.checkIntervalS` and find death loops, many deaths of one cause, long stuck states, staying in one spot while it wants to work, the same action failing the same way, long idle with a blocker, crashes and regressions after an autonomy commit, each with a stable fingerprint.

#### Scenario: a death loop
- **WHEN** the bot dies three times within 30 minutes
- **THEN** a death_loop problem is found with the deaths as evidence

### Requirement: Rate-limited runs
A pure planner SHALL allow at most one run at a time and respect runs, agent minutes and cost per 24 hours, a gap between runs, a cooldown per fingerprint and a cap on attempts per problem. An owner's `autonomy run` SHALL skip caps and cooldowns but not a running run.

#### Scenario: the same problem again
- **WHEN** a problem was worked on an hour ago and the cooldown is 6 hours
- **THEN** no run starts for it; another new problem may go

### Requirement: Gated changes
A run SHALL work in a fresh git worktree of the instance repository, start the configured agent command with a brief (problem, evidence, recent commits, standing rules, no secrets) under a time limit, and commit only when the configured check passes. With `autonomy.push` it SHALL pull with rebase first and report a conflict without pushing. Commit messages SHALL carry no em dashes and no Co-Authored-By lines.

#### Scenario: a failing check
- **WHEN** the agent's change fails the check
- **THEN** nothing is committed or pushed and the worktree is kept for the owner

### Requirement: Framework fixes as pull requests
The agent SHALL change only the instance repository directly. A fix that belongs in golemkit SHALL become a proposal and, with `autonomy.frameworkPrs`, a golemkit branch and pull request; golemkit's main SHALL never be pushed.

#### Scenario: a proposal
- **WHEN** the agent writes a framework proposal and frameworkPrs is on
- **THEN** a branch with the proposal is pushed to golemkit and a PR opened against main

### Requirement: Owner control and records
Every run SHALL be recorded (problem, outcome, commit or PR, check result, time, cost). Owners SHALL control autonomy with `autonomy status|pause|resume|run`, which is never offered to an LLM brain. Agent and check commands SHALL be settable only in the profile.

#### Scenario: pause
- **WHEN** an owner says `!autonomy cmd=pause`
- **THEN** no new run starts, also after a restart, until `resume`
