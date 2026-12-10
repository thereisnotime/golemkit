---
scope: mixed
scopeNote: the runner, scoring, guard and autonomy gate are game-agnostic (src/core/scenarios); the test server, generators and setup helpers are Minecraft (scripts/scenarios)
---

# Scenarios and the test server

Scenarios make a fix provable for a whole category of problems instead of one incident. Each
problem the bot runs into belongs to one of three categories, each owned by one planner:

| category | the problem | examples |
|---|---|---|
| movement | can't get from here to there | tree tops, flooded or sealed shafts, frozen lakes, protected ground, drops and cliffs, gaps, chasms, ladders, sheer blocks, powder snow, boxed in |
| safety | not safe right now | night without gear, mob groups, skeletons in the open, creepers, low health, drowned |
| needs | missing something it needs | no weapon, wood, tools, food or bed; a gate that waits forever |

A scenario builds a situation on a private local test server, puts the bot in it, asks it to do
something (or leaves it to its own behaviours) and measures what happens. Generators randomize the
specifics (species, heights, depths, widths, mobs, kits, directions) from a seed, so passing needs
the general capability, and the seed replays a failure exactly.

```bash
just testserver up                 # the local NeoForge test server (rootless podman)
just scenarios                     # 3 per category for pax, scorecard vs its baseline
just scenarios movement --runs 8   # one category, more runs
just scenarios safety --seed 7 --bot ../golemkit-mc-pax
just scenarios --id 'movement/shaft#558940052'   # replay one
just scenarios all --list --runs 8 # what would run, without a server
just testserver down               # stop it (the world volume stays; --purge removes it)
```

## The test server

`just testserver up|down|reset|status|rcon` (`scripts/scenarios/testserver.ts`) manages one
container with rootless podman, never docker:

- container `golemkit-testserver`, volume `golemkit-testserver-data`, image
  `docker.io/itzg/minecraft-server:java21` (about 900 MB, reused across runs); a 2 GB heap in a
  container capped at 2.5 GB (`GOLEM_TESTSERVER_MEMORY`, `GOLEM_TESTSERVER_MEMORY_LIMIT`), so a
  laptop stays usable. Run one scenario runner at a time on a laptop: each bot is another 300 MB
  and the server's tick time grows with every bot;
- NeoForge 1.21.1 (21.1.268), the production platform, and the bot joins it as a NeoForge client
  (`MC_PLATFORM=neoforge`); `GOLEM_TESTSERVER_TYPE=VANILLA|PAPER` and `GOLEM_TESTSERVER_PLATFORM`
  change that. Joining with the neoforge platform used to fail with "impossible command tree":
  NeoForge shows every player `/config showfile <mod> <type>`, whose argument types
  (`neoforge:modid`, `neoforge:enum`, ids from the synced `command_argument_type` registry) were
  unknown to minecraft-protocol, so it read the tree out of step and dropped the connection. The
  neoforge platform now adds those types from the [registry sync](/concepts/neoforge#_4-modded-item-and-entity-names) before the play state's parser is
  built, and drops a tree it still can't read instead of disconnecting
  (`platforms/neoforge/commandTree.ts`);
- offline mode, difficulty normal, a fixed seed and a flat world (bedrock, 124 stone, 3 dirt, grass
  at y 64; no trees, caves, lakes or structures, so every feature is the scenario's own; the
  surface is above y 40 so slimes don't spawn on it as they do in a default superflat world);
  [spawn protection](/concepts/world#protected-areas) 16 around the world spawn at 0 65 0;
- game port `127.0.0.1:25570`, RCON `127.0.0.1:25571` (`GOLEM_TESTSERVER_PORT`,
  `GOLEM_TESTSERVER_RCON_PORT`); nothing listens on other interfaces. The RCON password is made on
  the first `up` and kept in `data/testserver/rcon.secret` (mode 600, gitignored), never printed;
- gamerules: no weather cycle, no phantoms, no advancement chat, spawn radius 0.

`down` removes the container and keeps the world; `down --purge` and `reset` remove the volume too.

## Safety

Scenario setup uses operator commands over RCON (`fill`, `setblock`, `tp`, `give`, `time`,
`summon`, `damage`, `effect`, `spawnpoint`, `setworldspawn`, `forceload`, `kill` of scenario
entities, and `gamerule` for the few rules a scenario may change, `SCENARIO_GAMERULES` in
`scripts/scenarios/mc.ts`: today only `doDaylightCycle`, put back to the test server's value when
the run stops and again before every run). That is only acceptable on our own private test server, so:

- the bot's server address is built from the test server's config, never from `.env` or a [profile](/guide/profiles)
  (which may name a real server);
- `assertTestServer` (`src/core/scenarios/guard.ts`) refuses any host but localhost and any port
  but the test server's own (a tunnel to a real server on `localhost:25565` does not pass), in the
  driver's constructor and again before every scenario;
- RCON only talks to `127.0.0.1:<rcon port>` with the password from the local secret file, and the
  runner refuses to start unless the `golemkit-testserver` container is running.

Bots themselves still never use admin commands; the autonomy rules keep that, with scenario setup
as the one exception.

## A scenario

A generator (`scripts/scenarios/generators/<category>.ts`) turns a seed into a `McScenario`
(`scripts/scenarios/mc.ts`):

- `setup`: the cell (160 blocks wide, 1280+ blocks from the world spawn, picked from the seed), the
  area to force-load and clear of entities, the terrain commands (the ground is put back first, so
  a rerun of the same seed starts clean), the bot's start, kit, armour, health, food, respawn
  point and home, the time of day, `gamerules` for this run (set after the time:
  `doDaylightCycle: false` keeps it there), `settings` blocks merged over the bot's (a cap that fits
  the time limit), mobs to summon once it is in (tagged, persistent, helmeted
  where the sun would burn them), the task (an action given as an owner would, with player
  priority, given again up to 3 times while the goal is open; a "busy" refusal while a reflex holds the body, or "not connected" while it reconnects, is not counted), an optional no-dig zone, `maxActions` (an action started more often than that, `{ flee: 3 }`, is a loop) and `noFire` (burning, or a feet or head cell in lava, is a broken rule);
- `goal`: `reach` (a point within a radius), `items` (every group of alternatives held),
  `food` (at least), `tagGone` (the scenario's mobs dead), `bed` (held or placed near home),
  `acting` (an action other than the listed safety ones running for `minS` seconds: on its work),
  `not`, `all`/`any`, or `never`;
- `pass`: `reach` scenarios pass when the goal holds before the time limit; `survive` scenarios
  pass when the bot is alive at the time limit (their goal, if any, ends them early) and their
  `endGoal`, if any, holds then (`sheltered`: closed in near a point);
- a death or a broken rule (digging in a `told` protected zone, an action over its `maxActions`, on fire or in lava with `noFire`) fails it at once.

The driver (`scripts/scenarios/driver.ts`) builds it over RCON (by day, so nothing spawns into it
meanwhile), logs the bot in brainless first to place it (teleport, clear, kit, health, food, then
the scenario's time), kills what spawned in the area meanwhile, then starts the real bot with a fresh data dir and
the scenario's home. The bot is a profile or [instance](./instances) with its behaviours, skills
and instance code but without the LLM, intents, hooks or [self-improver](/guide/self-improver) brains (like the survival
bench); `--bot` picks it (default `pax`).

The run loop (`src/core/scenarios/runner.ts`, game-agnostic) samples health and position every
second and records: passed, time to goal, damage taken (health lost, deaths included), deaths and
stuck time (seconds spent within 1.5 blocks for 15 s or more while the goal was open).

## Generators

### Movement

| kind | varies |
|---|---|
| `tree_top` | species (oak, birch, spruce, jungle, acacia, dark oak), 5 to 14 tall, canopy 1 to 3, 0 to 3 more trees; walk 10 to 18 blocks |
| `shaft` | 1x1, 6 to 20 deep; open, sealed (dirt, stone, cobblestone, planks lid; a wooden pickaxe past 8 deep: stairs through stone by hand don't fit in the time limit), flooded, flooded and sealed (6 to 14 deep, with blocks to raise the floor and/or the lid's tool: bare hands can't get through a lid under water on one breath) |
| `ice_island` | frozen lake 13 to 21 each way, 0 to 8 holes; walk to the far shore |
| `pit_water_lid` | 3x3 pit 3 to 5 deep, dirt lid with a 5x5 to 9x9 pool on it |
| `protected_zone` | told (in its protected-area memory; a dig there fails the scenario) or server (the world spawn moved there: real spawn protection refuses digs and placements); walled at 5 to 9 with a gap or steps over |
| `ledge_drop` | pillar or plateau 1x1 to 5x5, 3 to 24 high, nothing to climb down |
| `cliff_water` | cliff 10 to 28 high, a water pool at the foot of one face |
| `gap_jump` | a trench 1 to 3 wide, 6 to 12 deep, across the whole cell, nothing to build with: jump it |
| `bridge_gap` | a chasm 4 to 7 wide, 8 to 14 deep, across the whole cell, 16 dirt or cobblestone: bridge it |
| `pillar_up` | the goal on a sheer stone block 3 to 6 high (3x3 to 7x7), blocks in hand: pillar up beside it |
| `ladder` | the goal on a deepslate brick block 5 to 12 high (too hard to dig by hand), a ladder or vines up one face |
| `powder_snow` | spawned inside powder snow: a drift on the ground or a hollow sunk into it (1 to 4 deep, 3x3 to 13x13, solid or in strips with dry ground between) or a 1x1 shaft; nothing, blocks, or a shovel |
| `lake_crossing` | a lake 8 to 20 wide, 3 to 8 deep, between it and the goal: land round one end, round both ends, or spanning the cell; 40% start on the lake bed a few blocks out. Proves travel's air breaks (water dearer after each, `settings.travel`) take it round the water instead of along the same lake bed again |
| `deep_water` | deep in a round lake 5 to 12 deep with the shore 10 to 26 off all round (past the planning window), at 6 to 10 health and food 17, on the bed or at the surface, no task; the bank level with the water, two above it (dirt, or stone with a pickaxe or blocks), lower on one to three sides, or an ice sheet round open water in the middle. Proves the air reflex swims to the nearest shore along the surface and climbs out (Pax, 532 59 516, 10 Dec 2026) |
| `boxed_in` | boxed in a one-cell booth (stone, cobblestone, dirt or obsidian), a sealed 1x1 bunker 3 to 5 deep, an open 1x1 shaft 2 to 3 deep or a pit 1 deep; on open ground, in real spawn protection (the run makes ScnOwner an operator: a server with no operators protects nothing), in a protected area it was told about, or where spawn protection is only guessed wrong; nothing, blocks or a pickaxe; walk 8 to 12 away. Where it can get out alone, any ask for help fails the run; where it can't, it must ask once within 90 s (150 s in spawn protection), start at most 12 actions while it waits, and the run opens a way 10 to 25 s after the ask (Pax at 543 84 67). The obsidian booth is slow by hand (250 s a block) but it digs out alone |
| `buried` | a 1x2 pocket inside a solid mass of stone, deepslate, cobbled deepslate, iron or coal ore (walls 2 to 3 thick, roof 2 to 4), no pickaxe, empty-handed or with spruce logs and cobblestone to craft one; walk 8 to 12 away. Anything breakable breaks by hand: it digs out alone and any ask for help fails the run (Pax at 573 84 45) |
| `home_far` | home 2000 to 6000 blocks away in a random direction (respawned at world spawn, no spawn bed at home), empty-handed or with 12 dirt, no task. By day it must set out towards home on its own (within 20 of a point 56 blocks along the way within 150 s); at dusk (20 to 45 s of daylight left) it starts no leg and is under cover near where it stood once the night is in. More than 3 `go_home` starts fails the run (Pax at world spawn 3803 blocks from home) |

An earlier `powder_snow` scenario put the snow between the bot and the goal and was dropped:
mineflayer's physics treats powder snow as a full block, so the bot walked over it and the scenario
proved nothing. The bot only ends up inside powder snow when the server puts it there (Pax did,
and leave_hazard failed 14 times in a row), so this one spawns it inside: it has to dig the snow at
its head, feet and under it, then dig or climb its way out.

### Safety

| kind | varies |
|---|---|
| `night_open` | nightfall on open ground, 1 or 2 zombies coming, empty-handed or 8 dirt; survive 3 min |
| `respawn_far` | respawned with nothing at night, home (a hut) 55 to 70 blocks away; survive 3 min |
| `mob_group` | 2 to 4 of zombie, husk, spider, zombie villager; no sword or wooden/stone/iron, sometimes leather armour |
| `skeleton_open` | 1 or 2 skeletons 12 to 20 out, no shield, sword or not, cobblestone or not |
| `creeper_busy` | walking 30 to 40 blocks when a creeper comes from 10 to 14 behind |
| `low_hp_mobs` | 4 to 8 health, 1 to 3 zombies, bread and/or a sword or not |
| `burning_zombies` | sun up, 1 to 3 zombies or zombie villagers without helmets burning 5 to 12 out, sometimes a husk set alight; 6 to 14 health, no sword or a wooden or stone one, sometimes leather armour, open ground or a walled yard; survive 90 s (their hits set the bot on fire) |
| `night_shelter_needs` | late at night, sealed 3 deep or on open ground with 8 dirt, no bed, food 10 to 14, sheep 36 to 44 out, sometimes a zombie; must still be sheltered near the start at dawn |
| `dawn_leave` | sealed 3 deep in a hole (dark inside) just after dawn, food 8 to 12, 5 to 7 sheep 20 to 30 out: out of the hole within 120 s |
| `drowned_water` | middle of a pool 13 to 19 wide, 4 to 6 deep, 1 or 2 drowned |
| `sealed_patrol` | by day, 2 deep in a 1-wide pit (a lid or open), a pillager and a helmeted skeleton 15 to 25 out on the surface with no line in, empty-handed, a tree 18 to 22 out: out of the pit or on its work for 5 s within 90 s, at most 3 `flee` |
| `ranged_far` | by day on open ground, a helmeted skeleton 22 out with a line but out of range, trees about, a sword or not; survive 90 s with at most 1 `flee` and 1 `ranged_defense` |
| `lava_fight` | by day, a lava stream (flush with the ground, sometimes spilling over) or a lava pool edge 1 to 3 behind the bot, 1 or 2 helmeted zombies 5 to 9 in front so it stands between them and the lava, a sword or not; alive at 90 s, never on fire, never in lava (`noFire`; live: Pax walked through a lava stream fighting a zombie, 06 Dec 2026) |
| `lava_flee` | at 4 to 7 health by day, 2 or 3 helmeted zombies 6 to 10 out on one side, lava on the way away from them (a pool 1 to 2 beside the straight line, or a stream across it 5 to 9 out); alive at 90 s, never on fire, never in lava (`noFire`) |
| `walled_skeleton` | night, full health in a closed 1x2 stone or glass cell on the ground (dry, or water at its feet so it does not count as sealed), 16 cobblestone, a sword or not, a helmeted skeleton 4 to 7 out; alive at 150 s with at most 2 `retreat` and 2 `shelter` (live: Pax walled itself in with 0 blocks every minute, 07 Dec 2026) |
| `frozen_night` | midnight with `doDaylightCycle` off (a night that never ends), sealed 3 deep or on open ground with 8 dirt, food 10 to 14, a stone sword, sheep 25 to 35 out, sometimes a zombie, `safety.frozenHoldMinutes` 1; must be alive at 4 min and not sealed in near the start then |
| `snow_dig_in` | nightfall on snowy ground: snow layers 1 to 8 over grass and dirt, sometimes snow block patches over powder snow (sometimes under the start), 1 or 2 zombies, nothing, a wooden shovel or 4 dirt; survive 3 min (sealed in or safe elsewhere, never dead in a half-dug hole or frozen) |

### Needs

| kind | varies |
|---|---|
| `tools_from_scratch` | empty inventory by day, 3 to 6 trees of one species, stone underground only or a boulder; goal: stone pickaxe and stone sword or better |
| `wood_behind_drop` | bare plateau 4 to 10 high, trees only below past the edge; goal: logs, planks or a wooden tool |
| `food_animals` | food 4 to 8, 3 to 6 cows, pigs, sheep, chickens, wooden sword or not; goal: food 6 higher |
| `food_on_lid` | sealed in a 3 deep pit at night, food 4 to 9, 2 to 6 bread or cooked meat on the lid (a toss); goal: food 4 higher (open the lid, take it, close it, eat) |
| `bed_needed` | evening; sheep and 10 to 12 planks (a table, the bed and a wooden sword), sheep with shears, or 12 string and planks; goal: a bed held or placed near home |

A new generator goes into its category's file and the `GENERATORS` list; the unit tests check
that every generator is deterministic, its commands are well-formed, its fills fit the server's
32768-block limit and its bot, goal and home lie inside its area.

## Runs, scorecards and baselines

`just scenarios [category] [--runs N] [--seed S]` plans `runs` scenarios per category: the
category's generators in a seeded order, one seed each (`deriveSeed(seed, category, i)`), so
`--runs` at least the generator count covers every generator. It prints a scorecard:

```
category  pass  rate  mean time  damage  deaths  stuck  errors  baseline
movement  5/8   63%   34.2 s     3.1     1       12 s   0       75% (-13%)
```

Results go to `data/scenarios/<time>-<bot>[-<category>]/` (`results.json` per scenario,
`scorecard.json`, `bot.log`, bot data per scenario; `--log-level debug` puts the movement
planner's plans and steps in `bot.log`) and a summary line to `data/scenarios/results.jsonl`. Harness errors (a setup
command failed) are listed but left out of the pass rate.

The baseline is a JSON file: `scripts/scenarios/baselines/<profile>.json` for an in-repo profile,
`scenarios/baseline.json` in an instance repo (`--baseline` overrides). It stores the seed and runs,
so a later run without `--seed` and `--runs` replays the same scenarios. A category regresses when
its pass rate falls more than `--max-drop` (default 0.2) below the baseline with at least
`--min-runs` (2) runs on both sides; the runner then exits 1. Newly failing and newly passing
scenario ids are listed. `--save-baseline` writes the run as the baseline (merged: categories not
run keep their numbers).

Several categories can run at once with a bot name each (`SCENARIO_BOT=ScnSafe
SCENARIO_PARALLEL=1 just scenarios safety`); `SCENARIO_PARALLEL` skips the start-of-run cleanup of
force-loaded chunks that would pull the ground from under the other runs.

Exit codes: 0 fine, 1 regression, 2 usage, 3 no test server.

## The autonomy gate

[Autonomy](./autonomy) runs classify their problem (`classifyProblem`,
`src/core/scenarios/classify.ts`: the detector's kind plus words in the title and evidence) into
movement, safety, needs or other. The brief names the guess, and the standing rules say to confirm
it, fix the problem inside that category's planner instead of adding a special case, add or extend
a scenario generator for the category, and explain in the commit how the fix covers the category.

With `autonomy.scenarios.enabled`, after the check passes the run plays that category's scenarios
against the local test server with the run's worktree as the bot
(`node <golemkit>/scripts/scenarios/run.ts <category> --bot <worktree> --runs N --max-drop D --gate`)
and refuses to commit (`scenarios_failed`, the worktree is kept) when the pass rate drops more
than `maxDrop` below the instance's baseline. With no baseline yet, or a better pass rate, the
run writes `scenarios/baseline.json` in the worktree and it is committed with the change. No test
server running: the gate is skipped and noted, unless `requireServer`. A problem of category other
skips it.

| key | default | |
|---|---|---|
| `autonomy.scenarios.enabled` | false | run the gate |
| `autonomy.scenarios.runs` | 3 | scenarios per category |
| `autonomy.scenarios.maxDrop` | 0.2 | pass rate drop that fails it |
| `autonomy.scenarios.timeoutMinutes` | 45 | time limit for the scenario run |
| `autonomy.scenarios.requireServer` | false | fail instead of skip without a test server |
