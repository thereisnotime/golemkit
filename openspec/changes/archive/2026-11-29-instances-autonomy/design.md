## Instance loading
`src/core/instance.ts` finds an instance (a dir with golem.yaml / golem.yml / profile.yaml) and composes `applyInstance(variant, instanceDef)` purely. `instanceLoader(variantFile, entry)` imports both with a generation tag; the CodeReloader takes a loader per agent (`manage(agent, key, load)`) instead of importing the variant file itself. Profiles parse with `{ contextDir, dataDir }` defaults for an instance.

## Generation tags outside the repo
The resolve hook keeps one golemkit root and a list of instance roots (`addReloadRoot`), checked first; an instance's `src/**.ts` is reloadable, everything else keeps one identity. Golemkit skills imported from instance code inherit the instance module's generation, so one reload is one consistent graph. The `golemkit` specifier is rewritten before resolution; the same hook is installed for instance tests through `--import src/core/reload/register.ts`.

## Autonomy
Stable layer (`src/core/autonomy/`), game-agnostic: it reads journal `death` and `action` events and the status file. Detection and planning are pure and unit tested; the runner is side effects only, with an injectable exec. Profile-only keys (agentCommand, check, rules, branch, remote, frameworkRepo) are not toggles, because an offline-mode server lets anyone pass for an owner in chat. Crash detection uses a process marker written on start, beaten every minute and marked clean on exit 0 or the reload restart code. Regression: deaths plus real failures in a window after an autonomy commit against the window before. The agent never commits; the runner moves its hand-back files (`.golem/`) out, cleans the message (no em dashes, no Co-Authored-By) and commits only after the check passes. Framework fixes go to a golemkit worktree branch, are checked with golemkit's checks, pushed as a branch and opened with `gh pr create`; golemkit main is never pushed.

## Trade-offs
- Autonomy runs in the bot process (one child at a time) rather than a separate service: it sees the agent's journal, settings and storage directly and follows its lifecycle; a long agent run doesn't block the bot.
- Fleets can run instances but only `run` attaches autonomy (one bot per instance).
