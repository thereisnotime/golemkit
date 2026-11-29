## Why
The owner wants Pax to improve itself on its own, with its improvements living in its own repo, and golemkit to provide that machinery for any bot. Today a bot is a profile and a context pack inside the golemkit repo, its data under golemkit's data/, and only golemkit code can change its behaviour.

## What Changes
- Instance directories: `golemkit run <dir>` (or its golem.yaml, or `GOLEM_INSTANCE`) loads a bot from a directory of its own: `golem.yaml` (the profile schema, paths relative to the dir, new `name` and `dataDir` keys), `context/`, `src/index.ts` (`defineInstance({ skills, brains, actions, behaviors, settings, extend })` composed onto the variant), `test/`, `data/`.
- A resolve hook maps `golemkit`, `golemkit/skills`, `golemkit/brains`, `golemkit/behaviors`, ... onto the running checkout, so instance code needs no node_modules.
- Hot reload covers instance code: its `src/` follows the code generations; `reload.watch` watches it and `reload.git` pulls the instance repo too.
- `cli.ts check <dir>`: golemkit's reload and adapter rules on instance code, a typecheck against the checkout, the instance's tests.
- Autonomy mode (`autonomy:` profile key, `autonomy.*` toggles, off by default, instances only): a pure detector over journal, status samples, crash markers and its own commits; a pure run planner (one at a time, daily caps, cooldown per problem fingerprint, attempts); a runner that briefs a configurable coding agent in a fresh worktree of the instance repo, gates the change with the check, commits and pushes, and opens golemkit PRs from a branch for framework fixes; a runs journal; owner-only `autonomy status|pause|resume|run`.
- The lint rules move to `src/core/lint.ts` so the scripts and the instance check share them.
- In-repo profiles keep working unchanged.
