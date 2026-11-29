## Context
Node ESM caches modules by URL and can't unload them. Skills, brains and the adapter attached about 130 listeners and timers straight to the bot, the adapter and the agent; a second import would have left the old ones running beside the new ones.

## Decisions
- **Boundary by import closure.** Stable is everything the core and the adapter session import (the closure from `src/core/index.ts` and `src/core/agent.ts`), listed as path prefixes. Reloadable is the rest of `src/` and `variants/`. The first load is untagged (generation 0); later loads use `?gen=N` from the reloader. A stable file asked for with a tag drops it, so identity holds even if someone imports it explicitly. Exceptions, documented: `src/cli.ts` validates behaviours with the generation 0 code at start; journal summaries lazily import the first generation's LLM providers.
- **Hook propagation, not a global counter.** The resolve hook tags a reloadable target with its importer's generation, so dynamic imports inside reloadable code stay in their own generation and a generation is never mixed.
- **Scopes over return-cleanups.** The existing cleanup functions stay valid (added to the scope), but the scope is what gets disposed, so nothing depends on every cleanup remembering every listener. Session scopes are children of the generation scope; actions make their own `new Scope(name, signal)`. Lazy per-bot installs use `clientScope(bot)` (the session scope bound to the game client). Disposed scopes drop late registrations so old async code can't re-attach.
- **Reload sequence in the agent.** The agent owns the action lock and the session, so the swap lives there: long-running actions are restarted by name on the new code; a job that isn't is waited for (`reload.actionWaitS`) then aborted. Install errors (strict mode) roll back to the old definition, still in memory.
- **Quiet moments as a pure function** over game-agnostic facts (`GameAdapter.calm()`: airborne, submerged, burning, hostiles near; health, last hurt, the current action's priority). Restart mode also waits for any job that isn't long-running.
- **Memory bound by restart.** Old generations can't be freed. After `reload.maxGenerations` (failed imports count) the process stops the agents and exits with `reload.restartExitCode` (75) at a quiet moment; the supervisor (`Restart=on-failure`) brings it back.
- **SIGHUP for the CLI trigger.** SIGUSR1 starts the inspector and SIGUSR2 is the heap snapshot signal in the deployment docs; `cli.ts reload` finds the pid in the status files.

## Risks
- Code that registers outside a scope leaks a listener per reload: the lint covers the textual forms, the log shows listener counts before and after, and a test checks that real reflexes and combat return to baseline.
- Reloading restarts the LLM brain's provider process and drops its conversation; module-level state in reloadable files starts over.
