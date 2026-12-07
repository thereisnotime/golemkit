# scenarios Specification

## Purpose
Randomized, seeded scenarios per problem category (movement, safety, needs) on a private local test server, scored per category against a stored baseline.

## Requirements

### Requirement: Private local test server
golemkit SHALL manage a local Minecraft test server for scenarios with rootless podman only (`just testserver up|down|reset|status`): a container named `golemkit-testserver` with a named volume, the production platform (NeoForge 1.21.1) unless configured otherwise, offline mode, a fixed seed, a flat world whose surface is above slime height, difficulty normal, spawn protection 16, and its game and RCON ports bound to 127.0.0.1 only. The bot SHALL join it with the production platform (neoforge), whose command tree with NeoForge's argument types it reads. The RCON password SHALL be generated locally, stored with mode 600 outside version control and never printed. `down` SHALL remove the container and `down --purge` and `reset` its volume.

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

### Requirement: Movement generators for gaps, chasms, sheer blocks and ladders
The movement category SHALL have generators for a trench 1 to 3 wide to jump, a chasm 4 to 7 wide to bridge with blocks in hand, a sheer block 3 to 6 high to pillar onto, and a block too hard to dig by hand with a ladder or vines up one face. Every generated scenario SHALL be possible for a skilled player with the kit it hands out (a flooded sealed shaft comes with blocks and/or the lid's tool).

#### Scenario: Chasm
- **WHEN** a bridge_gap scenario is generated
- **THEN** a chasm 4 to 7 wide crosses the whole cell and the bot holds 16 dirt or cobblestone

### Requirement: End conditions for survive scenarios
A survive scenario MAY carry an end goal that must also hold at the time limit (`sheltered`: closed in near a point), and the safety category SHALL have a generator for a night with needs pending, passed only when the bot is still sheltered near its start at dawn.

#### Scenario: Walked out of the shelter
- **WHEN** the bot is alive at dawn but stands 30 blocks from its shelter
- **THEN** the night_shelter_needs scenario fails with the end condition not holding

### Requirement: Loops fail a scenario
A scenario setup MAY limit how often an action starts (`maxActions`); starting it more often SHALL fail the run at once. A goal MAY require an action other than the listed safety ones to have run for a number of seconds (`acting`). The safety generators SHALL include `sealed_patrol` (by day in a 2-deep pit with a pillager and a skeleton out of sight on the surface and work pending: out of the pit or on its work within 90 s, at most 3 flee) and `ranged_far` (a skeleton 22 blocks off with a line but out of range: at most 1 flee and 1 cover, alive at 90 s).

#### Scenario: A flee loop in a pit
- **WHEN** the bot starts flee a fourth time in a `sealed_patrol` run
- **THEN** the run fails with the loop as the reason

### Requirement: Lava scenarios
Scenario setup SHALL take `noFire`: burning, or a feet or head cell in lava, fails the run at once. The safety category SHALL have `lava_fight` (a zombie fight with the bot between the mobs and a lava stream or pool edge) and `lava_flee` (low health, zombies, lava beside or across the flee line), passing when alive at the limit without ever burning or entering lava.

#### Scenario: Walking into the lava stream
- **WHEN** the bot steps into the lava during lava_fight
- **THEN** the run fails with "entered lava at x y z"

### Requirement: Boxed in scenarios
The movement generator `boxed_in` SHALL put the bot in a pocket (a one-cell booth of stone, cobblestone, dirt or obsidian with floor and roof, a sealed 1x1 bunker 3 to 5 deep, an open 1x1 shaft 2 to 3 deep, or a pit 1 deep) on open ground, in real spawn protection (the world spawn moved there and the owner made an operator for the run, since a server with no operators protects nothing), in a protected area it was told about, or where spawn protection is guessed wrong (an old refusal by a spawn 22 blocks off, world.spawnProtection 30), with nothing, blocks or a pickaxe, and ask it to walk to a point 8 to 12 away. Where it may dig or place it gets out alone (the obsidian booth by hand, slowly, with a longer time limit), and any ask for help SHALL fail the run. Where it can't, it SHALL ask within 90 seconds (150 in real spawn protection), at most once, start at most 12 actions while it waits, and the run opens a way 10 to 25 seconds after the ask (a side of the booth, a ladder up the shaft) and gives the walk again.

#### Scenario: Sealed bunker in a protected area
- **WHEN** the bot starts in a sealed 1x1 bunker 3 deep inside a zone in its memory
- **THEN** it asks once with its coordinates, waits, and climbs the ladder out once it is there

### Requirement: Buried scenarios
The movement generator `buried` SHALL put the bot in a 1x2 pocket inside a solid mass of stone, deepslate, cobbled deepslate, iron ore or coal ore (walls 2 to 3 thick, a roof 2 to 4 thick) on open ground with no pickaxe, empty-handed or with spruce logs and cobblestone, and ask it to walk to a point 8 to 12 away. It SHALL get out alone; any ask for help SHALL fail the run.

#### Scenario: Deepslate, empty-handed
- **WHEN** the bot starts in a pocket in deepslate with nothing in its inventory
- **THEN** it digs out by hand without asking and walks to the point

### Requirement: Closed cell scenario
The safety category SHALL have `walled_skeleton`: night, full health in a closed 1x2 cell on the ground (stone or glass, dry or with water at its feet), 16 cobblestone, a sword or not, a helmeted skeleton 4 to 7 blocks out; it passes when alive at 150 s with at most 2 `retreat` and 2 `shelter` starts.

#### Scenario: The retreat loop
- **WHEN** the bot retreats a third time during walled_skeleton
- **THEN** the run fails at once

### Requirement: Home far away scenarios
The movement generators SHALL include `home_far`: home 2000 to 6000 blocks away in a random direction, no task. By day the bot SHALL set out towards home on its own within 150 s; at dusk it SHALL start no leg and be under cover near where it stood once night is in; more than 3 go_home starts SHALL fail the run.

#### Scenario: Far home by day
- **WHEN** the bot joins at noon 4000 blocks from home
- **THEN** it passes within 20 blocks of a point 56 blocks towards home within 150 s
