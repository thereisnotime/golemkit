---
scope: mixed
scopeNote: "LLM, logging and storage settings are game-agnostic; MC_* connection settings are Minecraft."
---

# Configuration

Precedence, lowest to highest: environment (`.env`) → [variant](/concepts/variants-profiles) (bot definition) → [profile](/guide/profiles) →
[fleet](/concepts/architecture#fleets-and-multiple-servers) `defaults` → fleet bot entry → CLI flags
(see [Precedence](/concepts/variants-profiles#precedence)). In-game changes to
[feature toggles](../guide/live-config) win over all of these until reset.

Connection settings (`host`, `port`, `auth`, `version`, `platform`) layer differently. With
`run`: environment < the profile's `server:` < `--host`/`--port`. In a fleet: environment < the
profile's `server:` < the fleet's `servers:` entry < `--host`/`--port`, so the fleet decides where
its bots connect, a profile only fills the keys the fleet leaves out, and the command-line flags
win in both.

`.env` in the working directory is loaded on start when it exists (no `--env-file` needed);
copy it from `.env.example`. Profiles, context packs, fleet and [scene](/guide/scenes) files expand `${NAME}` and
`${NAME:-default}` from the environment (see [Profiles](../guide/profiles#personal-values-from-the-environment)).

## Environment

| variable | default | |
|---|---|---|
| `MC_HOST` | `localhost` | server host |
| `MC_PORT` | `25565` | server port |
| `MC_AUTH` | `offline` | `offline` or `microsoft` (device-code login, cached in `.auth/`) |
| `MC_VERSION` | `1.21.1` | protocol version |
| `MC_PLATFORM` | `neoforge` | server platform: `neoforge`, `vanilla` or `paper` (also `server.platform` in a profile); NeoForge also works on vanilla servers |
| `MC_OWNERS` | (everyone) | comma-separated players allowed to command bots |
| `MC_OWNER` | | your Minecraft name, used by the stock profiles as `${MC_OWNER:-Robin}` and by the live test scripts as the player to keep away from |
| `MC_CLAUDE_OAUTH_TOKEN_VAR` | `CLAUDE_CODE_OAUTH_TOKEN` | variable holding the Claude subscription token (every `claude-subscription` bot; the pax and [apprentice](/guide/self-improver) profiles default to it) |
| `MC_CLAUDE_OAUTH_TOKEN_FILE` | `~/.config/golemkit/secrets.env` in pax and apprentice | dotenv file to read only that variable from |
| `MC_PREFIX` | `!` | chat command prefix |
| `MC_CAN_DIG` | `false` | let bots break blocks |
| `MC_RECONNECT` | `true` | `false` = don't reconnect after a disconnect ([reconnecting](../guide/running#reconnecting)) |
| `MC_RECONNECT_DELAY_MS` | `10000` | first wait before reconnecting (`retry.reconnect.baseMs`) |
| `MC_RETRY_ACTIONS` | `*=0` | action [retries](/guide/profiles#retries), e.g. `*=0,goto=2` ([profiles](../guide/profiles#retries)) |
| `MC_RETRY_LLM` | `2` | retries for transient LLM provider errors |
| `MC_RECONNECT_MAX_MS` | `900000` | reconnect backoff cap while the server is up (`retry.reconnect.maxMs`) |
| `MC_LLM_PROXY` | | `caveman`, `none` or a gateway URL |
| `MC_CAVEMAN_BIN` | auto | path to the [caveman](/guide/profiles#llm-proxy-caveman-or-a-gateway) CLI |
| `MC_MODDED_HOSTILE` | | extra hostile modded mobs, comma-separated globs (`somemod:*_zombie`); NeoForge platform |
| `MC_JOURNAL` | `true` | `false` turns the [journal](../guide/journal) off |
| `MC_JOURNAL_TYPES` | all | comma-separated event types to record |
| `MC_JOURNAL_RETENTION_DAYS` | `14` | keep raw [journal](/guide/journal) files this long (rollups much longer) |
| `MC_JOURNAL_SUMMARIZE` | | LLM provider for daily summaries (off when unset) |
| `MC_LOG_LEVEL` | `info` | [level spec](/guide/logging#levels), e.g. `info,McBuddy=debug,*/neoforge=trace` ([logging](../guide/logging)); the old `MC_DEBUG=true` still means `debug` |
| `MC_LOG_FORMAT` | `pretty` | `pretty`, `plain`, `json` |
| `MC_LOG_COLOR` | `auto` | `auto`, `always`, `never` (`NO_COLOR` also works) |
| `MC_LOG_TIME` | `time` | `time`, `iso`, `none` |
| `MC_LOG_FILE` | | combined log file |
| `MC_LOG_DIR` | | directory for per-bot log files |
| `MC_LOG_FILE_FORMAT` | `plain` | `plain` or `json` inside files |
| `MC_LOG_MAX_SIZE_MB` | `20` | rotate files at this size (0 = never) |
| `MC_LOG_MAX_FILES` | `5` | rotated files to keep |
| `MC_LOG_BUFFER` | `1000` | entries kept in memory (`recentLogs()`) |
| `GOLEM_MEMLOG` | | seconds between [memory log](../guide/deployment#memory) lines (RSS, heap, swap, child processes, chunks, entities, store sizes, GC count and time); off when unset |
| `GOLEM_NODE_FLAGS` | `--max-semi-space-size=8` | Node/V8 flags `just run`, `just dev` and `just fleet` start the bot process with; empty for V8's defaults ([memory](../guide/deployment#memory)) |
| `GOLEM_MALLOC` | `auto` | Malloc for `just run`, `just dev` and `just fleet`: `auto` preloads jemalloc when installed, `system` keeps glibc, or a path to a `.so` ([memory](../guide/deployment#memory)) |
| `GOLEM_INSTANCE` | | an [instance directory](../guide/instances): `just run`, `node src/cli.ts run`, `check` and `actions` without a name use it; `status` and `reload` include its `data/status.json` |
| `NODE_COMPILE_CACHE` | `node_modules/.cache/node-compile` (justfile), `/app/.cache/node-compile` (image) | Node's compile cache: type-stripped source kept between starts, so a start skips the TypeScript stripper; empty or `NODE_DISABLE_COMPILE_CACHE=1` turns it off |

`MC_USERNAME` in `.env.example` is only read by `scripts/probe.ts` and `scripts/skill-test.ts`;
bots take their name from the profile, `--username` or the variant. The LLM variables
(`MC_LLM_*`, `MC_CLAUDE_*`, `MC_CODEX_*`, `MC_OPENCODE_*`, `MC_OPENAI_*`, `ANTHROPIC_API_KEY`,
`CLAUDE_CODE_OAUTH_TOKEN`) are listed in `.env.example` and described in the
[LLM brain](../guide/llm-brain) guide. The login directory variables are `MC_CLAUDE_LOGIN`,
`MC_CODEX_LOGIN` and `MC_OPENCODE_LOGIN`. `MC_CLAUDE_OAUTH_TOKEN_VAR` and
`MC_CLAUDE_OAUTH_TOKEN_FILE` set the subscription token source for every bot that runs
`claude-subscription` (a profile's `llm.oauthTokenVar` / `llm.oauthTokenFile` win over them).

Renamed variables still work under their old names, with a warning once per process (the
warning names the variable, never its value):

| current | old name |
|---|---|
| `MC_CLAUDE_OAUTH_TOKEN_VAR` | `MC_OAUTH_TOKEN_VAR` |
| `MC_CLAUDE_OAUTH_TOKEN_FILE` | `MC_OAUTH_TOKEN_FILE` |
| `MC_CLAUDE_LOGIN` | `MC_CLAUDE_PROFILE` |
| `MC_CODEX_LOGIN` | `MC_CODEX_PROFILE` |
| `MC_OPENCODE_LOGIN` | `MC_OPENCODE_PROFILE` |

## Profile keys

Some of these can also be changed in game without a restart: see [Feature toggles](../guide/live-config).

All optional except `variant`; see [Profiles](../guide/profiles).

| key | what | guide |
|---|---|---|
| `variant` | which variant to run | [Variants, profiles, fleets](../concepts/variants-profiles) |
| `username`, `description`, `persona`, `owners`, `canDig`, `server` | identity, permissions, server override (`host`, `port`, `auth`, `version`, `platform`; in a fleet only for keys the fleet's server leaves out; `--host`/`--port` beat it) | [Profiles](../guide/profiles) |
| `respectBuilds`, `selfAware` | leave player-made blocks alone (default off); show the bot its own setup each turn (default on) | [Feature toggles](../guide/live-config) |
| `npcMode` | behaviours to arm while the LLM is paused, or `false` | [NPC mode](../guide/behaviors#npc-mode-when-the-llm-can-t-think) |
| `askHelp` | `true`/`false` or `{ enabled, failures, minutes, forgetMinutes, perReasonMinutes, maxPerHour, tell, llm, thanks, quietHours, observeMinutes }`; lands in `settings.askHelp`. Default off; an options map turns it on unless it says `enabled: false` | [Asking for help](../guide/behaviors#asking-for-help) |
| `reload` | `{ watch, git, gitIntervalS, watchDebounceMs, maxGenerations, actionWaitS, restartExitCode }`; lands in `settings.reload`. Default: only the owner's `reload` command; no file watch, no git pulls, a process restart after 20 reloads (exit 75) | [Hot reload](../guide/hot-reload) |
| `name`, `dataDir` | the instance name (default the profile file or instance directory name); where the bot keeps storage, journal, status and autonomy runs, relative to the profile file (default `data/bots/<username>`, `data/` in an instance) | [Instance directories](../guide/instances) |
| `autonomy` | `{ enabled, agentCommand, check, checkProfile, git, push, frameworkPrs, branch, remote, frameworkRepo, rules, checkIntervalS, minGapMinutes, cooldownMinutes, maxAttempts, attemptWindowHours, maxRunsPerDay, dailyMinutes, maxCostUsdPerDay, maxBudgetUsd, runTimeoutMinutes, checkTimeoutMinutes, keepWorktrees, windowHours, deathLoop, deathsPerCause, stuckMinutes, samePosMinutes, samePosRadius, failures, idleBlockerMinutes, crashes, regression }`; lands in `settings.autonomy`. Default off; only for an instance directory | [Autonomy](../guide/autonomy) |
| `status` | `true`/`false` or `{ file, intervalMs, alert, stuckAlertMs, alertMaxMs }`; lands in `settings.status`. Default on: `status.json` every 5 s, stuck alert after 10 min without progress, repeats back off up to 2 h; `false` turns off file and alert | [Status and stuck alerts](../guide/status) |
| `needs` | `false` or `{ enabled, boost, search: { enabled, radius, minutes, cooldownMinutes, retryMinutes, perDay, holdScore, startBelow, resumes, atNight }, safety, food, gear, supplies, rest }`, each need `true`/`false` or `{ enabled, threshold, boost, search, radius, minutes }`; lands in `settings.needs`. Default on: boost 15, threshold 0.5, search 160 blocks / 6 min, 30 min apart (5 after one cut short in its first minute, at once up to 3 times after one the body was taken from), 6 a day, by day, a search starts while other work scores 30 or less and a running one holds against work below 40; a need is on when a behaviour serving it is armed | [Needs and idle modes](../guide/needs-and-idle#needs) |
| `idle` | a mode (`off`, `passive`, `idle`, `active`, `explore`) or `{ mode, radius, exploreRadius, exploreMinutes, chores }`, each chore `true`/`false` or `{ enabled, radius, when, hours, cooldownMinutes }`; lands in `settings.idle`. Default `idle`, radius 24, explore 200 blocks / 8 min | [Idle modes](../guide/needs-and-idle#idle-modes) |
| `sites` | `false` or `{ enabled, failures, checkMinutes, recheckHours, replace, tell }`; lands in `settings.sites`. Default on: 3 bad checks in a row, a site checked every 5 min at most, bad ones re-checked after 6 h, replace and tell on | [Site health](../guide/needs-and-idle#site-health) |
| `projects` | `false` or `{ enabled, policy, askAbove, askTimeoutMinutes, onTimeout, reaskHours, paused, sessionMinutes, gatherMinutes, carry, minHealth, minFood, night, template, base, order, skip }`; lands in `settings.projects`. Default on: policy `auto` (an ok needed above 150 blocks), 30 min for an answer then wait, 10 min sessions with 6 min of gathering, base [blueprint](/guide/goals-and-building#blueprint-format) `fortress` found from what stands | [Base projects](../guide/base-projects#settings) |
| `fortress` | under `settings:`: `{ clearance, clearanceAbove }`; lands in `settings.fortress`. Default: the stock fortress keeps air 2 blocks out from its walls, up to 2 above the wall top (0 turns it off) | [Base projects](../guide/base-projects#the-air-gap-round-the-walls) |
| `baseSafety` | `false` or `{ enabled, margin, depth, techniques, fillMax, sealMax, lightSpacing, capWith, keepOutDepth, mineClearance, minePlacement, mineHatch, mineKeepClear, retireCloseMines, useOutsideMines, floorHoles, clearFixtures }`; lands in `settings.baseSafety`. Default on: 4 blocks around the footprint and 8 below the floor checked, techniques `cap, fill, seal, light`, cavities up to 48 blocks filled, up to 24 openings sealed, torches 7 apart, mine entrances capped with a trapdoor, no stone digging under the base down to 8 blocks except its own mine, which starts inside the walls (2 from the gate) under a trapdoor hatch, an old mine hugging the walls capped and retired, no trips down a mine outside the walls while its own belongs inside (`useOutsideMines` off), holes in the floor surface filled (a torch or flower standing in one broken first) | [Base safety](../guide/base-safety#settings) |
| `materials` | `{ sources, retryMinutes, mineMinutes, farDistance, farTries }`; lands in `settings.materials`. Default: sources `chests, substitutes, craft, nearby, mine, far` in that order, a source that gave nothing of an item skipped for it 30 min, mine trips for build blocks at most 6 min, stone further out dug 32 blocks past the base's keep-out, 3 spots tried | [Base projects](../guide/base-projects#where-materials-come-from) |
| `deathSpots` | `false` or `{ enabled, minutes, radius, yRange, stepCost }`; lands in `settings.deathSpots`. Default on: 10 min, 6 blocks around and 4 above or below the death spot, 8 extra path cost per block inside | [Base safety](../guide/base-safety#death-spots) |
| `respawn` | `false` or `{ enabled, retrySeconds, maxTries }`; lands in `settings.respawn`. Default on: asks to respawn as soon as health reads 0 (also at login), again every 5 s, reconnects after 6 asks | [Base safety](../guide/base-safety#respawning) |
| `behaviors` | [armed behaviours](/guide/behaviors) and their options | [Behaviours](../guide/behaviors) |
| `intents` | [plain-language commands](/guide/intents) without the LLM: mode, layers, strategy | [Plain-language commands](../guide/intents) |
| `worldedit` | `true`/`false` or `{ enabled, maxBlocks, ownersOnly, replyMs }` | [WorldEdit](../guide/worldedit) |
| `building` | library, creative, ask | [Blueprint libraries](../guide/blueprints#building-policy) |
| `blueprints` | extra blueprint folders | [Blueprint libraries](../guide/blueprints#libraries) |
| `llm` | provider, model, effort, login, token source, proxy, listen, immersive, aliases, budget | [LLM brain](../guide/llm-brain) |
| `context` | [context pack](/guide/context-pack) directory (default `profiles/<name>/`) | [Context pack](../guide/context-pack) |
| `humanize` | reaction/typing delays, stand still while typing, typos, fidgeting | [Profiles](../guide/profiles#humanize-player-like-timing) |
| `reflexes` | `selfDefense` (on), `autoEat` (on), `eatBelow` (15), `rangedDefense` (on), `air` (on), `airBelow` (10), `airShoreRadius` (48); a variant's own reflex defaults sit under the profile's | [Movement, protection, combat](../concepts/world#reflexes) |
| `retry` | action, LLM and reconnect retries; `retry.reconnect`: `false` or `{ enabled, baseMs, maxMs, multiplier, jitter, healthyMs, flapWindowMs, flapLimit, offlineBaseMs, offlineMaxMs }` (defaults `true`, 10000, 900000, 2, 0.25, 300000, 1800000, 3, 30000, 1800000), all live toggles | [Profiles](../guide/profiles#retries), [Reconnecting](../guide/running#reconnecting) |
| `journal` | journal on/off, types, retention, summaries | [Journal](../guide/journal) |
| `settings` | free-form values for skills and brains; the common ones are listed below | [Writing a variant](../guide/writing-a-bot) |
| `logging` | level spec, format, files | [Logging](../guide/logging) |

### Settings the skills read

Each group's keys, ranges and defaults are in the [feature toggles](../guide/live-config#what-can-be-changed)
table; the same keys work in the profile under `settings:` and live with `!config_set`.

| key | what | default |
|---|---|---|
| `settings.combat` | the `combat.*` toggles: mob fight techniques (all on, `maxChase` 16), the [dodge layer](../concepts/world#dodging) under `dodge:` (`false` or `{ enabled, draws, arrows, meleeTiming, creeperLeap, latencyMs, ... }`, all on but `creeperLeap`), the [creeper watch](../concepts/world#creepers) under `creeper:` (`false` or `{ enabled, technique: auto, range: 6, baitDistance: 6.4, baseRadius: 24 }`), `eatBeforeFight` (on), [phantoms](../concepts/world#phantoms) under `phantoms:` (`false` or `{ enabled, sleep, insomniaMinutes: 30, bedRange: 16, engageRange: 16, groundClear: 8, retrySeconds: 60, recentMinutes: 5 }`) and [PvP](../concepts/world#pvp) (`pvp: off`, `friends`, `targets`, `revengeMinutes`, `pvpEngage`, ...) | PvP `off` |
| `settings.mining` | the `mining.*` toggles: [safe mining](../guide/progression#safe-mining) readiness depth, weapon, food, gear, climb-out thresholds, torches | `safe: true`, `safeDepth: 8`, `minFood: 3`, `gear: none`, `retreatBelow: 10`, `retreatHostiles: 2`, `hostileRadius: 8`, `surfaceHostiles: false`, `hostileClose: 4`, `torchEvery: 8`, `firstTorchAt: 4` |
| `settings.mine` | the `mine.*` toggles: [the staircase mine](../guide/progression#the-staircase-mine) near home: depth, where the entrance goes, trip length, branches, cooldown, night trips, gear, ores | `enabled: true`, `depthY: 16`, `radius: 32`, `minFromHome: 8`, `minutes: 15`, `branchLength: 12`, `branchSpacing: 3`, `maxBranches: 6`, `minFreeSlots: 3`, `cooldownMinutes: 20`, `atNight: true`, `startAtNight: true`, `relight: true`, `gear: none`, `minHealth: 14`, `keepCobble: 64`, `ores: [iron, coal, copper, diamond]` |
| `settings.trips` | the `trips.*` toggles: [trips](../guide/behaviors#trips) top-up and turn-back rules | `enabled: true`, `food: 8`, `minFood: 4`, `minHealth: 12`, `foodMinHealth: 6`, `turnBackAt: 0.5`, `homeLeg: 256` |
| `settings.storage.chests` | chests the bot may take from as its own, as `[x, y, z]`, `{ x, y, z }`, `"x y z"` or `{ at: [x, y, z], role: pantry \| storage \| gear }`; without roles the first is the pantry (food only) and the others storage ([chest roles](/guide/search#chest-roles)) | none |
| `settings.storage.anyContainer` | every container it remembers near home counts as its own: chests, barrels, shulker boxes, furnaces, smokers, hoppers, droppers, dispensers, brewing stands (taken from, looked into, counted for materials and food; it still only stores things in chests, barrels and shulker boxes); protected areas still apply | off |
| `settings.inventoryMemory` | [container memory](../guide/search#container-memory): `true`/`false` or `{ enabled, maxAgeHours, refreshMinutes, indexOwn, radius, lowFood, grumble, grumbleTo, grumbleHours }` | `enabled: false`, `maxAgeHours: 24`, `indexOwn: false` |
| `settings.status` | the `status.*` toggles, same as the top-level `status:` key: [status file and stuck alert](../guide/status#settings) | `file: true`, `intervalMs: 5000`, `alert: true`, `stuckAlertMs: 600000`, `alertMaxMs: 7200000` |
| `settings.farming` | the `farming.*` toggles: [farming on cold ground](../guide/needs-and-idle#farming-on-cold-ground) without a bucket (`iceWater`) and keeping a farm's water from freezing (`protectWater: auto \| cover \| torch \| off`); [bad farms](../guide/food-sources#bad-farms-repair-or-move) (`badFarm: auto \| repair \| relocate \| off`, `repairMaxBlocks`, `repairTries`); [own builds](../guide/food-sources#somebody-s-build) (`ownBuilds`, `ownBaseRadius`); [the base's farm plot](../guide/food-sources#the-base-s-farm-plot) (`plot`, `plotWater: auto \| water \| dry`, `plotSwap`, `plotSize`, `plotMin`, `plotSeedRadius`); `false` turns the cold-ground tricks and the plot off | `iceWater: true`, `protectWater: auto`, `badFarm: auto`, `repairMaxBlocks: 16`, `repairTries: 2`, `ownBuilds: true`, `ownBaseRadius: 12`, `plot: true`, `plotWater: auto`, `plotSwap: true`, `plotSize: 7`, `plotMin: 3`, `plotSeedRadius: 32` |
| `settings.food` | the `food.*` toggles: [food sources](../guide/food-sources) in order (`sources`), the stock below which animals, fishing and foraging run (`stock`), the pause after a failed source (`retryMinutes`), seeds to start a field farm (`minSeeds`); `false` = no sources (farm_setup's old start_farm rule) | `sources: [repair, farm, plot, animals, fish, forage]`, `stock: 12`, `retryMinutes: 60`, `minSeeds: 8` |
| `settings.travel` | the `travel.*` toggles: long trips across water ([goto](../concepts/world#goto)): after each air break water costs the pathfinder `waterCostFactor` times more for the rest of the trip (at most `maxWaterCost`); trips starting within `rememberRadius` blocks of air breaks in the last `rememberMinutes` start that way; a trip gives up after `maxAirBreaks` | `maxAirBreaks: 4`, `waterCostFactor: 4`, `maxWaterCost: 80`, `rememberMinutes: 30`, `rememberRadius: 48` |
| `settings.pickup` | the `pickup.*` toggles: [drops it can't reach](../guide/behaviors#collect-drops): after running out of air `maxAirBreaks` times going for a drop (items on the bottom of a lake), pickup_items, collect_drops and recover_items skip that drop and any within `matchRadius` blocks of it for `unreachableMinutes` | `maxAirBreaks: 2` (0 = never give up), `unreachableMinutes: 10`, `matchRadius: 2` |
| `settings.descend` | the `descend.*` toggles: the health-based pathfinder drop limit and fall cost; with food under 18 (no healing) a drop may cost one point at most, only while health is 6 above `healthMargin`, at four times the cost, and the path is planned again after a hurting fall | `enabled: true`, `healthMargin: 6`, `maxDrop: 10` |
| `settings.localMove` | the `localMove.*` toggles: the [local movement planner](../concepts/world#local-movement-planner) (the pathfinder's fallback, climb_out, get_down, leave_hazard, the air reflex, the stuck watchdog) | `enabled: true`, `radius: 8`, `height: 24`, `maxNodes: 50000`, `maxMs: 30`, `healthMargin: 6`, `allowDamage: true`, `digCapSeconds: 10`, `maxReplans: 12` |
| `settings.unstick` | the `unstick.*` toggles: the [stuck watchdog](../guide/live-config) (in one spot while actions fail: the local planner, a short walk, tell an owner) | `enabled: true`, `minutes: 10`, `radius: 3`, `failures: 3`, `stepSeconds: 30`, `reportMinutes: 60`, `noopRepeats: 3`, `boxedSeconds: 40`, `boxedCheckSeconds: 10`, `boxedRemindMinutes: 30` |
| `settings.woodcutting` | the `woodcutting.*` toggles: trees out of reach are skipped and the next one tried | `treeTries: 4`, `unreachableMinutes: 20` |
| `settings.retreat` | the `retreat.*` toggles: leaving a fight when the [safety planner](../concepts/world#safety-planner) scores an escape below fighting on, the escape routes (pillar height, sprint distance, doors at home), healing and coming back | `enabled: true`, `returnAbove: 16`, `healSeconds: 60`, `comeBack: true`, `maxEscapes: 2`, `closeDoors: true`, `pillarHeight: 2`, `sprintDistance: 24` |
| `settings.safety` | the `safety.*` toggles: the [safety planner](../concepts/world#safety-planner) that picks fight, run, cover, shelter, go home, sleep, rest or eat by expected damage | `enabled: true`, `horizon: 60`, `nightHorizon: 300`, `deathWeight: 30`, `minGain: 1`, `stick: 1`, `nightDps: 0.25`, `dayDps: 0.03`, `landed: 0.5`, `turnHits: 2`, `shieldBlocks: 0.4`, `shelterCost: 3`, `escortCost: 10`, `baitCost: 3`, `maxShelterTries: 4`, `maxExitWalk: 56`, `walkFactor: 1.4`, `frozenHoldMinutes: 10`, `noProgressRepeats: 3`, `noProgressWindowS: 120`, `noProgressCooldownS: 180`, `noProgressMaxCooldownS: 1800` |
| `settings.clock` | the `clock.*` toggles: noticing a stopped day/night cycle ([frozen time](../concepts/world#frozen-time-and-permanent-darkness), `src/core/clock.ts`) | `detectFrozen: true`, `frozenAfterS: 90` |
| `settings.startOver` | the `startOver.*` toggles: [starting over](../guide/start-over) somewhere better: trigger (`go`, `run`), range and legs, where not to go (`spawnRadius`, `avoid`, `avoidRadius`, `dimensions`), packing (`take`, `leave`, `freeSlots`, `packRadius`, `roomAbove`, `stash`), the site rules (`minGrass`, `minLogs`, `minWater`, `minAnimals`, `maxBuildBlocks`, `badBiomes`, `badCold`, `iceAsWater`), the food check (`minFood`, `foodWeights`, `foodCaps`, `coldFood`), the time limit (`maxMinutes`), look radii, score `weights` and `caps`, `fallback`, turns (`turnAfterRejects`, `maxTurns`, `detours`), nights (`duskSeconds`, `leaveDaylightSeconds`, `shelterTries`, `shelterStep`, `protectedStep`, `shelterMinutes`), settling (`settleTries`, `settleNear`) and leaving the old base (`oldBaseRadius`, `dropPlaces`, `dropKeys`) | `go: false`, `minDistance: 500`, `maxDistance: 1500`, `legLength: 96`, `badBiomes: [snowy_*, frozen_*, ice_spikes, grove, jagged_peaks]`, `badCold: true`, `turnAfterRejects: 3`, `maxTurns: 2` |
| `settings.spawnBed` | the `spawnBed.*` toggles: [spawn first](../guide/start-over#after-settling-spawn-first): keep_spawn_bed's score while the respawn point is not at home (`urgent`, `score`, `normalScore`) | `urgent: true`, `score: 42`, `normalScore: 24` |
| `settings.requirements` | the `requirements.*` toggles: the [requirements planner](../guide/requirements) goal list, food points, shelter blocks, look radius, night search, avoid time, steps, meet_needs scores | see the page |
| `settings.stash` | the `stash.*` toggles: [stashing precious things](../guide/start-over#stashing-precious-things) at home when weak or after a start-over (`kinds`, `keep`, `carryAbove`, `weakHealth`, `weakFood`, `night`, `minArmour`, `afterStartOver`, `maxDistance`, `score`) | `carryAbove: 8`, `weakHealth: 10`, `weakFood: 6`, `night: true`, `minArmour: 1` |
| `settings.starve` | the `starve.*` toggles: [starving at a poor home](../guide/start-over#starving-at-a-poor-home): the requirements planner widens the food search, then starts over (`food`, `widenMinutes`, `wideRadius`, `relocate`, `relocateMinutes`, `relocateCooldownHours`, `homeRadius`) | `food: 2`, `widenMinutes: 8`, `relocateMinutes: 30`, `wideRadius: 1000` |
| `settings.pathfinder.thinkTimeoutMs` | planning time per path (ms) | 10000 |
| `settings.pathfinder.sprintAbove` | walks sprint only above this food level (sprinting burns food about ten times faster); 0 = always | 12 |
| `settings.world.viewDistance` | chunks around the bot the client asks the server for: `tiny` (6), `short` (8), `normal` (10), `far` (12) or 2–32; the server caps it at its own `view-distance`. Fewer chunks use less memory but the bot sees less far ([memory](../guide/deployment#memory)) | `far` |
| `settings.road`, `settings.build`, `settings.world.spawnProtection` | [roads](../guide/roads), creative builds and [evicting hostile mobs](../guide/build-jobs#evicting-hostile-mobs) from build sites (`build.evictHostiles: { enabled: true, radius: 8, every: 60, distance: 200, types: [], friendly: true, perRun: 6, withoutSite: false, backoffMinutes: 60 }`), spawn-protection radius (also the no-break square inferred around world spawn once a dig there is refused) | see the toggles |
| `settings.world.protection` | `spawn`: the server has no protection plugin or mod, so a break undone more than `world.spawnProtection` + 8 blocks from world spawn is lag, never a [protected area](../concepts/world#protected-areas), and saved zones that far out are dropped when the bot spawns. Not a live toggle | unset (zones are learned anywhere) |

Unknown keys under `settings.combat`, `settings.mining`, `settings.mine`, `settings.trips`,
`settings.inventoryMemory`, `settings.status`, `settings.farming`, `settings.food`, `settings.retreat`, `settings.pickup`, `settings.startOver`, `settings.spawnBed`, `settings.stash` and `settings.starve` are ignored with a warning (`profiles/pax.yaml: unknown key
settings.mining.depth (ignored)`), as are unknown top-level keys and unknown keys in the other
declared blocks; see [Profiles](../guide/profiles#format). Other `settings` maps are not checked.

## Files and directories

| path | |
|---|---|
| `.env` | local settings (gitignored), from `.env.example` |
| `variants/` | bot definitions |
| `fleet.yaml` | your fleet (gitignored); `fleets/example.yaml` is the template |
| `data/channels-<host>-<port>.json` | learned NeoForge channels per server (NeoForge platform) |
| `data/protected-<host>-<port>.json` | learned [protected areas](/concepts/world#protected-areas) (spawn, claims) per server |
| `data/registries-<host>-<port>.json` | the server's item / entity / block registries (from the NeoForge [registry sync](/concepts/neoforge#_4-modded-item-and-entity-names)) |
| `data/bots/<username>/store.json` | per-bot storage (`agent.storage`: own chests under `search.ownChests`, container memory under `containers.memory`, in-game toggle changes under `settings.overrides`) |
| `data/bots/<username>/status.json` | the bot's [status](../guide/status) (what it does, why, last progress), rewritten every `status.intervalMs` while it runs; read by `just status` |
| `data/bots/<username>/journal/` | journal: daily JSONL files and `rollups/` |
| `data/bots/<server>/<username>/` | the same per-bot data, when a fleet runs on several servers |
| `data/models/` | cached model for the [intents embeddings layer](../guide/intents) |
| `profiles/<name>/` | context pack (AGENTS.md, USER.md, MEMORY.md, skills/, hooks.yaml) |
| `.auth/<login>/` | isolated LLM CLI logins (`just llm-login`) |
| `.auth/` | Microsoft auth token cache |
| `logs/` | log files when `MC_LOG_DIR=logs` (gitignored) |
