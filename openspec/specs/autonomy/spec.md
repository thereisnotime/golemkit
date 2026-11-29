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

### Requirement: Owners ask for fixes in chat
When an autonomy supervisor is attached and `autonomy.llmRequests` is on, the LLM brain SHALL be told in its system prompt that its code can be fixed through autonomy, SHALL see an autonomy status line on an owner's chat turn, and SHALL have a `request_fix` tool that only works when the speaker of the current turn is an owner. The request SHALL become a `manual` problem fingerprinted from its text with recent evidence. It SHALL skip the daily caps, cooldowns and the off switch, but SHALL NOT start while autonomy is paused or another run is going, nor within `autonomy.minGapMinutes` of the last run unless the owner explicitly forces it; requests that can't start wait in a small queue and start by themselves. The owner SHALL be whispered the outcome (commit, PR or failure reason) when the run ends. The `autonomy` command SHALL stay unavailable to the LLM.

#### Scenario: fix your code
- **WHEN** an owner tells the bot "fix your code, this should not happen" and no run is going and the gap has passed
- **THEN** the brain calls request_fix, a run starts on the owner's description, and the owner hears the commit or the failure when it ends

#### Scenario: a non-owner asks
- **WHEN** a player who is not an owner asks the bot to fix its code
- **THEN** request_fix refuses and no run is queued

#### Scenario: right after a run
- **WHEN** an owner asks for a fix 10 minutes after the last run ended with a 30 minute gap
- **THEN** the request is queued, the tool says it waits 20 more minutes, and it starts by itself afterwards
