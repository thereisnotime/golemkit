---
scope: core
---

# Autonomy

Autonomy lets a bot improve its own code. It watches its [journal](/guide/journal) and status for problems worth
fixing, starts a coding agent (Claude Code by default) on its [instance repo](./instances) with a
brief, checks the result, commits and pushes it, and the running bot picks it up through
[hot reload](./hot-reload). Fixes that belong in golemkit become a pull request there, never a
push to golemkit's main.

It is off by default, works only for an [instance directory](./instances), and is configured per
instance in `golem.yaml`:

```yaml
autonomy:
  enabled: true
  git: true                 # commit what passed the check
  push: true                # push it to main (pull --rebase first)
  frameworkPrs: true        # golemkit fixes become PRs (needs gh)
  agentCommand: >-
    xxclaude-pr -p --permission-mode acceptEdits --output-format json --no-session-persistence
    --allowedTools "Read,Edit,Write,Glob,Grep,Bash(node:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*)"
  rules:
    - No test bots near world spawn 545 70 45.
reload: { git: true, gitIntervalS: 120 }   # so a push reaches the running bot
```

## The loop

```mermaid
flowchart LR
  J["journal · status.json<br/>crash markers"] --> D["detect<br/>(pure)"]
  D --> P{"plan: start a run?<br/>(pure)"}
  P -- no --> W["wait<br/>(checkIntervalS)"]
  P -- yes --> R["worktree of the instance repo<br/>coding agent + brief"]
  R --> C{"check<br/>(instance tests, typecheck,<br/>reload/adapter lint)"}
  C -- fail --> K["keep worktree,<br/>record"]
  C -- pass --> G["commit · pull --rebase · push"]
  G --> H["reload.git pulls it,<br/>hot reload"]
  R -. framework fix .-> PR["golemkit branch + PR (gh)"]
```

1. **Observe.** Every minute the supervisor samples `status.json`; every `autonomy.checkIntervalS`
   (300 s) the detector (`src/core/autonomy/detect.ts`, pure) looks at the journal and the samples:
   - death loops (`deathLoop.deaths` within `deathLoop.minutes`) and many deaths of one cause
     (`deathsPerCause` within `windowHours`);
   - stuck: status `stuck` for `stuckMinutes`; in one spot (`samePosRadius`) for `samePosMinutes`
     while it wants to work;
   - the same action failing with the same message `failures.count` times within
     `failures.minutes` (stopped or preempted actions don't count);
   - idle or stuck with a blocker for `idleBlockerMinutes`;
   - crashes: the process ended without a clean stop (a marker in `data/autonomy/process.json`
     that a clean exit, or the hot reload restart, marks clean);
   - regressions: after a commit autonomy pushed, more deaths and failures in the
     `regression.hours` after it than `regression.factor` times the hours before. The brief then
     names the commit and reverting it as a candidate fix.

   Each problem has a fingerprint (its kind and a normalized detail: numbers become `#`), so the
   same problem seen again is the same problem.
2. **Plan.** `planRun` (`src/core/autonomy/plan.ts`, pure) decides: one run at a time, at most
   `maxRunsPerDay` runs, `dailyMinutes` agent minutes and `maxCostUsdPerDay` (when the agent
   reports cost) per 24 h, `minGapMinutes` between runs, a fingerprint at most every
   `cooldownMinutes`, and `maxAttempts` per fingerprint within `attemptWindowHours` before it is
   left to the owner. The worst new problem goes first.
3. **Improve.** A fresh git worktree of the instance repo (`.worktrees/autonomy-<run>`, branch
   `autonomy/<run>`, from `origin/main` after a fetch). The brief (`data/autonomy/runs/<run>/brief.md`)
   has the problem, the evidence excerpts, recent commits, the check command and the standing
   rules. The agent runs as `sh -c <agentCommand>` in the worktree with the brief on stdin, killed
   with its process group after `runTimeoutMinutes`; its output goes to `agent.log` in the run dir.
   Placeholders in `agentCommand` (shell-quoted): `{promptFile}`, `{prompt}`, `{worktree}`,
   `{golemkit}`, `{runDir}`, `{maxBudgetUsd}`. With `--output-format json` Claude Code reports `total_cost_usd`, which the run records for `maxCostUsdPerDay`. It hands back a commit message in `.golem/commit-msg`
   and, for framework fixes, `.golem/FRAMEWORK_PROPOSAL.md`; those are moved to the run dir before
   anything is committed.
4. **Gate.** The change must pass `autonomy.check` (default `node <golemkit>/src/cli.ts check
   {worktree}`: golem.yaml loaded and validated as `run` does, the instance's tests, a typecheck
   against golemkit and golemkit's reload and adapter rules on instance code, see
   [the check](./instances#the-check)). A custom `check` runs after the [profile](/guide/profiles) step
   (`autonomy.checkProfile`), so a change that would stop the bot from starting never passes. A
   failure keeps the worktree and commits nothing.
   With `autonomy.scenarios.enabled` the run then plays the problem category's randomized
   scenarios on the local test server and refuses to commit (`scenarios_failed`) when that
   category's pass rate drops below the instance's baseline ([the autonomy gate](./scenarios#the-autonomy-gate)).
5. **Commit.** With `autonomy.git`, the change is committed with the agent's message cleaned up
   (one short subject, no em dashes, no Co-Authored-By or "Generated with" lines; a fallback from
   the problem otherwise). With `autonomy.push` it then runs `git pull --rebase` (a conflict aborts
   the rebase and is reported; the commit stays on its branch), checks again if new upstream
   commits came in, and pushes to `autonomy.branch` (main). Without `git` the change stays
   uncommitted in the worktree.
6. **Framework fixes.** The agent only edits the instance. With `autonomy.frameworkPrs` it also gets
   a golemkit worktree on a branch `autonomy/<instance>-<run>` from `origin/main`; what it changes
   there plus its proposal (as `openspec/changes/autonomy-<problem>/proposal.md`) is checked with
   golemkit's own checks (tsc, tests, adapter and reload lint; skipped for a proposal alone),
   committed, pushed as that branch and opened as a PR with `gh pr create --base main`. golemkit's
   main is never pushed. Without `frameworkPrs` the proposal stays in the run dir.
7. **Apply.** With `reload: { git: true }` the running bot pulls the instance repo (and golemkit)
   and hot-reloads; a reload that fails rolls back to the running code (see
   [rollback](./hot-reload#how-it-works)). A bad change that got through shows up as a
   regression and is a candidate for the next run to revert.

Every run is a line in `data/autonomy/runs.jsonl` (problem, outcome, detail, changed files, check
result and time, commit, PR, agent minutes, cost), with `brief.md`, `agent.log`, `check.log` and
`result.json` in `data/autonomy/runs/<run>/`.

## Owner command

```
!autonomy                    status: on/off, paused, the last run, problems seen, what it waits for
!autonomy cmd=pause          no new runs (a running one finishes); kept across restarts
!autonomy cmd=resume
!autonomy cmd=run            a run now on the worst problem, past caps and cooldowns
!autonomy run stop walking into the ravine at home   a run on what you name
```

Owners only, never offered to an [LLM brain](/guide/llm-brain) (like `reload`). The owner who starts a run hears how it
ended.

## Asking in chat

With an [LLM brain](./llm-brain) and `autonomy.llmRequests` on (the default), the brain knows its
code can be fixed: its system prompt has a short section on autonomy (so it never answers "I can't
change my own code"), and on an owner's chat turn the message carries a status line (automatic runs
on or off, paused, runs and agent minutes in the last 24 h against the caps, what is running, how
many requests wait, the last run). An owner can then just say "fix your code, this should not
happen" and the brain calls its one autonomy tool, `request_fix` (`src/llm/autonomy.ts`):

- Only for an owner talking to the bot in that turn (`agent.isOwner` on the speaker, like the
  `!` commands); goal, event and tick turns can't use it. It can't pause, resume or change
  anything; `autonomy` stays a noTool owner command and the commands stay profile-only.
- The problem is a `manual` one: the model's description of what went wrong, fingerprinted from
  that text, with recent chat and action lines from the brain plus the journal's deaths and
  failures and the status changes of the last hour as evidence.
- `planRequest` (`plan.ts`, pure) decides: past the daily caps (runs, minutes, cost), cooldowns,
  the attempt cap and `autonomy.enabled`, like `!autonomy cmd=run`; not past a pause (nothing is
  queued), a running run, or `minGapMinutes` unless the owner explicitly said to start now
  (`force`). What can't start now waits in a queue of at most 3 and starts by itself; the same
  request twice doesn't start two runs.
- The tool answers what happened (started, queued and what it waits for, paused) and the owner is
  whispered the result when the run ends: the commit, the golemkit PR, or why it failed
  (`runNotice`).

Queued requests live in memory: a process restart drops them (the owner can ask again).

## Safety

- Commands are profile-only: `agentCommand`, `check`, `checkProfile`, `rules`, `branch`, `remote` and
  `frameworkRepo` can't be changed with `!config_set` (on an offline-mode server anyone can log in
  with an owner's name). The numbers and switches can.
- A note given with `autonomy run` is marked in the brief as a chat request that can't override
  the rules.
- The brief, logs and PR texts go through a secret scrubber (known secrets, token shapes,
  `*_TOKEN=` / `*_PASSWORD=` assignments). The agent process inherits the bot's environment for its
  own login; restrict its tools in `agentCommand` (`--allowedTools`).
- The agent never commits or pushes itself; golemkit's main is never pushed.
- Standing rules in every brief (`STANDING_RULES` in `src/core/autonomy/brief.ts`), plus the
  instance's `autonomy.rules` and its AGENTS.md: classify the problem as movement, safety, needs
  or other (the brief carries a first guess), fix it inside that category's planner instead of
  adding a special-case behaviour, add or extend a randomized scenario generator for the
  category, and say in the commit how the fix covers the category ([scenarios](./scenarios)); don't overfit (knobs, pure planners, tests for the
  general rule); change only the instance repo; no game admin commands (gamerule, time, tp, op,
  gamemode, give, ...) except scenario setup on the local test server; bots never start fights with players; nothing against a live server;
  rootless podman only, never docker; never print tokens or `.env` contents; human commit messages
  without em dashes or Co-Authored-By.

## Settings

| key | default | |
|---|---|---|
| `enabled` | false | look for problems and start runs by itself (`autonomy run` works either way) |
| `agentCommand` | `claude -p --permission-mode acceptEdits --output-format json --no-session-persistence` | the coding agent (profile only) |
| `check` | golemkit's instance check | the gate (profile only) |
| `checkProfile` | true | run the profile step (`cli.ts check {worktree} --only profile`) before a custom `check` too (profile only) |
| `git`, `push`, `frameworkPrs` | false | commit, push to `branch`, golemkit PRs |
| `llmRequests` | true | the LLM brain knows about autonomy and offers owners `request_fix` ([asking in chat](#asking-in-chat)) |
| `branch`, `remote` | `main`, `origin` | where runs start from and push to (profile only) |
| `frameworkRepo` | golemkit's origin | `owner/repo` for `gh pr create --repo` (profile only) |
| `rules` | [] | extra standing rules (profile only) |
| `checkIntervalS` | 300 | seconds between looks |
| `minGapMinutes` | 30 | between runs |
| `cooldownMinutes` | 360 | per problem |
| `maxAttempts`, `attemptWindowHours` | 3, 72 | runs per problem before it is left to the owner |
| `maxRunsPerDay`, `dailyMinutes`, `maxCostUsdPerDay` | 4, 120, 0 (no limit) | per 24 h |
| `maxBudgetUsd` | 5 | `{maxBudgetUsd}` in the agent command (`--max-budget-usd {maxBudgetUsd}` for API-billed Claude Code) |
| `runTimeoutMinutes`, `checkTimeoutMinutes` | 30, 10 | time limits |
| `keepWorktrees` | false | keep worktrees of runs that committed or changed nothing |
| `windowHours` | 24 | journal look-back |
| `deathLoop` | `{ deaths: 3, minutes: 30 }` | |
| `deathsPerCause` | 6 | within `windowHours` |
| `stuckMinutes` | 30 | |
| `samePosMinutes`, `samePosRadius` | 90, 4 | |
| `failures` | `{ count: 6, minutes: 60 }` | |
| `idleBlockerMinutes` | 90 | |
| `crashes` | 1 | within `windowHours`; 0 ignores crashes |
| `regression` | `{ hours: 6, factor: 2, minEvents: 4 }` | |
| `scenarios` | `{ enabled: false, runs: 3, maxDrop: 0.2, timeoutMinutes: 45, requireServer: false }` | the [scenario gate](./scenarios#the-autonomy-gate) |

All but the profile-only ones are [live toggles](./live-config) (`autonomy.*`).
