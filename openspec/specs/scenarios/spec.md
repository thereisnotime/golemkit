# scenarios Specification

## Purpose
Randomized, seeded scenarios per problem category (movement, safety, needs) on a private local test server, scored per category against a stored baseline.

## Requirements

### Requirement: Private local test server
golemkit SHALL manage a local Minecraft test server for scenarios with rootless podman only (`just testserver up|down|reset|status`): a container named `golemkit-testserver` with a named volume, the production platform (NeoForge 1.21.1) unless configured otherwise, offline mode, a fixed seed, a flat world whose surface is above slime height, difficulty normal, spawn protection 16, and its game and RCON ports bound to 127.0.0.1 only. The RCON password SHALL be generated locally, stored with mode 600 outside version control and never printed. `down` SHALL remove the container and `down --purge` and `reset` its volume.

#### Scenario: Up on a fresh machine
- **WHEN** `just testserver up` runs with no container
- **THEN** the container is created, the runner waits until RCON answers and sets the gamerules, and prints the address

### Requirement: Scenarios only on the local test server
Scenario code SHALL refuse to run against any host other than localhost and any port other than the test server's own, SHALL build the bot's server address from the test server config and never from `.env` or a profile, and SHALL refuse to start unless the test server container is running and answers RCON with the local password.

#### Scenario: A tunnel to a real server
- **WHEN** the target is localhost:25565 and the test server port is 25570
- **THEN** the scenario refuses to run

### Requirement: Randomized, seeded scenarios per category
Each category (movement, safety, needs) SHALL have generators that turn a seed into a scenario that varies its specifics (sizes, depths, heights, species, mobs, kits, directions), with setup (terrain, bot start, kit, health, food, time, mobs), a task or none, a goal predicate, a time limit and pass mode (reach or survive). The same seed SHALL build the same scenario, every scenario id SHALL carry its seed so a failure replays with `--id`, and each scenario SHALL be built in its own cell far from the world spawn with the ground put back first.

#### Scenario: Replay a failure
- **WHEN** `movement/shaft#558940052` failed in a run
- **THEN** `just scenarios --id 'movement/shaft#558940052'` builds the same shaft and runs it again

### Requirement: Metrics and scorecard
A scenario run SHALL record passed, the reason, time to goal, damage taken, deaths and stuck time, and SHALL fail at a death or a broken scenario rule. The runner SHALL print a per-category scorecard (pass rate, mean time, damage, deaths, stuck time, harness errors), write the results as JSON under data/scenarios/, leave harness errors out of the pass rate, and list scenarios that newly fail or pass against the baseline.

#### Scenario: A death in a survive scenario
- **WHEN** the bot dies 40 seconds into a 120 second survive scenario
- **THEN** the scenario fails at once with "died after 40 s" and one death

### Requirement: Baseline comparison
The runner SHALL compare each category's pass rate with a stored baseline that holds its seed and runs (so a run without `--seed`/`--runs` replays the same scenarios), SHALL report a regression and exit 1 when a category falls more than `--max-drop` below it with at least `--min-runs` runs on both sides, and SHALL write the baseline on `--save-baseline` (or in gate mode when there is none or it improved), keeping categories not run.

#### Scenario: A regression
- **WHEN** movement passed 6 of 8 in the baseline and passes 3 of 8 now with max drop 0.2
- **THEN** the scorecard marks movement REGRESSED and the runner exits 1
