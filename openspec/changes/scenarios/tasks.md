## 1. Test server
- [x] 1.1 config, RCON client, `testserver.ts` up/down/reset/status/rcon with rootless podman
- [x] 1.2 justfile `testserver`

## 2. Scenario framework
- [x] 2.1 core: rng, types, runner and meter, score and baseline, guard, classifier
- [x] 2.2 Minecraft: setup helpers, goals, driver, bot loader
- [x] 2.3 generators: movement, safety, needs
- [x] 2.4 `run.ts` and justfile `scenarios`; results and baselines
- [x] 2.5 unit tests

## 3. Autonomy
- [x] 3.1 standing rules and brief: category, planner, generator, commit explanation
- [x] 3.2 `autonomy.scenarios` settings, toggles, gate in the runner, `scenarios_failed`
- [x] 3.3 golemkit-mc-pax AGENTS.md and golem.yaml rules

## 4. Baseline
- [x] 4.1 smoke pass of each category on the local test server, recorded as pax's baseline
