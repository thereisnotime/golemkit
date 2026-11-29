## Why
Every merge needs a process restart: the bot disconnects, rejoins after about 15 s, loses what it held in memory and drops whatever it was doing. The owner wants a running bot to pick up new code without leaving the server, not a service manager.

## What Changes
- Two layers: a stable layer loaded once (CLI, core: agent lifecycle, action lock, chat queue, storage, journal, toggles, fleets; the Minecraft adapter's session plumbing and platforms) and a reloadable layer (skills and planners, brains, behaviour library, reflexes, needs, context, LLM runtime, variants). The boundary is `src/core/reload/layers.ts`; a test keeps the stable layer from importing reloadable code.
- Generation-tagged imports: a `module.registerHooks` resolve hook passes `?gen=N` from importer to every reloadable file, so a reload loads a fresh copy of the whole reloadable graph while stable modules keep one identity.
- Ownership of side effects: `Scope` (listeners, timers, cleanups, child scopes). Skill `setup`, brain `start` and `session` get a scope argument; every listener and timer in reloadable code goes through one. `scripts/reload-lint.ts` (in `just check`) fails on direct `x.on` / `setInterval` / `setTimeout` there.
- `Agent.reloadCode()`: wait for (or abort) the running job, stop the old brains, dispose the old generation, install the new one, restart long-running actions; roll back to the old generation on any error.
- `CodeReloader` per process: triggers (owner `reload` command, `cli.ts reload` / SIGHUP, `reload.watch`, `reload.git`), quiet-moment check, one log line per reload with listener and timer counts, and a quiet process restart after `reload.maxGenerations` or when stable files changed.
- New owner-only `reload` action (never an LLM tool, `noTool`), `reload.*` toggles and profile key, `GameAdapter.calm()` for the quiet-moment facts.
