# configuration Specification

## Purpose
How profiles, fleet files and the environment combine into a running bot's settings: which keys a profile accepts, what happens to keys it doesn't know, where the server comes from in a fleet, and when `.env` is read.

## Requirements

### Requirement: Unknown profile keys are reported
Loading a profile SHALL log a warning naming the file and the dotted key for every key the profile format does not declare, at the top level and in nested blocks (`reflexes`, `server`, `humanize`, `retry`, `worldedit`, `npcMode`, `llm.goals`, ...), and for keys under `settings.combat`, `settings.mining`, `settings.trips` and `settings.inventoryMemory` that are not `combat.*`, `mining.*`, `trips.*` or `inventoryMemory.*` feature toggles (`src/core/toggles.ts`). The profile SHALL still load and the reported keys are dropped (top level and declared blocks) or left unread (settings groups). Other free-form maps (the rest of `settings`, `behaviors`, `llm.budget`) and extra top-level `llm` keys SHALL NOT be reported; blocks that are strict (`askHelp`, `intents`, `journal`, `context`) keep failing on unknown keys.

#### Scenario: Misplaced combat block
- **WHEN** a profile has `combat: { pvp: defend }` at the top level
- **THEN** the profile loads, the block is ignored, and a warning says `unknown key combat` and that combat toggles go under `settings: combat:`

#### Scenario: Typo in a nested key
- **WHEN** a profile has `reflexes: { retreatBelo: 3 }`
- **THEN** a warning names `reflexes.retreatBelo`

#### Scenario: Unknown trips key
- **WHEN** a profile has `settings: { trips: { foodd: 10 } }`
- **THEN** a warning names `settings.trips.foodd` and the trip settings keep their defaults

#### Scenario: Stock profiles
- **WHEN** any `profiles/*.yaml` in the repo is loaded
- **THEN** no unknown-key warning is logged

#### Scenario: Keys the code reads are declared
- **WHEN** a profile sets `settings: { mining: { hostileRadius: 12 } }` or `llm: { goals: { ownerWaitMin: 5 } }`
- **THEN** no warning is logged and the value reaches the code (both are live toggles too)

### Requirement: Unknown fleet keys are reported
Parsing a fleet file SHALL log a warning naming the file and the dotted key (`bots[0].usrname`, `servers.mc.prot`, `defaults.ownres`) for every key the fleet format does not declare, at the top level, in each server entry, in `defaults` and in each bot entry. The fleet SHALL still start without those keys. The free-form `settings` maps SHALL NOT be reported.

#### Scenario: Typo in a bot entry
- **WHEN** a fleet file has `bots: [{ variant: buddy, usrname: B }]`
- **THEN** the fleet starts, the bot gets the default name, and a warning names `bots[0].usrname`

#### Scenario: Stock fleets
- **WHEN** any `fleets/*.yaml` in the repo is parsed
- **THEN** no unknown-key warning is logged

### Requirement: Profile reflexes match the reflexes brain
The profile `reflexes:` block SHALL accept every option the reflexes brain reads from settings: `selfDefense`, `autoEat`, `eatBelow`, `retreatBelow`, `waterFightAbove` and `rangedDefense`, and `reflexes.rangedDefense` SHALL be a live toggle.

#### Scenario: Ranged defence off from a profile
- **WHEN** a profile sets `reflexes: { rangedDefense: false }`
- **THEN** settings.reflexes.rangedDefense is false and the ranged reflex does not run

### Requirement: Settings groups fall back to defaults
`settings.mining`, `settings.trips` and `settings.inventoryMemory` SHALL be read over their defaults (`MINING_DEFAULTS` in `src/skills/minePlan.ts`, `TRIP_DEFAULTS` in `src/core/trip.ts`, `MEMORY_DEFAULTS` in `src/skills/containerPlan.ts`), and a value of the wrong type SHALL fall back to the default instead of failing. `settings.inventoryMemory: true` SHALL mean `{ enabled: true }`. `settings.storage.chests` SHALL accept `[x, y, z]` arrays, `{ x, y, z }` objects and `"x y z"` strings and skip anything else. `settings.combat.pvp` SHALL default to `off`, and any value other than `off`, `defend`, `revenge`, `targets` or `all` SHALL mean `off`.

#### Scenario: Wrong type
- **WHEN** a profile has `settings: { mining: { safeDepth: "deep" } }`
- **THEN** safe mining uses safeDepth 8

### Requirement: askHelp from a profile
The top-level profile key `askHelp` SHALL land in `settings.askHelp`: `true`/`false` set `enabled`. Only `askHelp: true` or `enabled: true` turns asking for help on; an options map without `enabled: true` tunes it but leaves it off (a profile like that gets a warning). The same holds for live toggles: `!config_set askHelp.failures 5` SHALL NOT turn it on. Without the key, asking for help is off.

#### Scenario: Options only
- **WHEN** a profile has `askHelp: { failures: 5 }`
- **THEN** asking for help stays off and a warning says the map has no `enabled: true`

#### Scenario: Options with enabled
- **WHEN** a profile has `askHelp: { enabled: true, failures: 5 }`
- **THEN** asking for help is on and asks after 5 failures of the same kind

#### Scenario: A live sub-key on a bot without askHelp
- **WHEN** an owner sends `!config_set askHelp.failures 5` to a bot whose profile has no `askHelp`
- **THEN** asking for help stays off until `askHelp.enabled` is set to true

### Requirement: Fleet server wins over a profile's server, flags win over both
For a fleet bot, the connection settings SHALL be the environment, then the profile's `server:` block, then the keys the fleet's server entry sets, then `--host`/`--port` on the command line, later winning. A profile only fills keys the fleet leaves out. The command-line flags SHALL win in a fleet as they do with `run`. The startup line per fleet server SHALL show the address each bot really connects to (after profiles and flags).

#### Scenario: Profile pointing elsewhere
- **WHEN** a fleet server sets `host: fleet.example` and the bot's profile sets `server: { host: other.example, platform: paper }`
- **THEN** the bot connects to fleet.example with platform paper

#### Scenario: Command-line host
- **WHEN** the same fleet is started with `--host cli.example`
- **THEN** the bot connects to cli.example with platform paper, and the startup line shows cli.example

### Requirement: .env before the logger
The logger SHALL load `.env` from the working directory before it reads `MC_LOG_*` and collects the secrets to redact, so these apply when Node is started without `--env-file`. Variables already set in the environment SHALL win over `.env`.

#### Scenario: Plain node start
- **WHEN** `.env` sets `MC_LOG_FORMAT=json` and the CLI is started with `node src/cli.ts`
- **THEN** log lines are JSON and secret values from `.env` are redacted

### Requirement: Client view distance
The Minecraft Java adapter SHALL ask the server for `settings.world.viewDistance` chunks around the bot: `tiny` (6), `short` (8), `normal` (10), `far` (12) or a whole number from 2 to 32. Unset or invalid values SHALL fall back to `far`, Mineflayer's default. `world.viewDistance` SHALL be a live toggle: changing it in a session sends the new value to the server without a reconnect.

#### Scenario: Default
- **WHEN** a profile does not set `world.viewDistance`
- **THEN** the bot connects asking for 12 chunks, as before

#### Scenario: Smaller view
- **WHEN** a profile sets `settings: { world: { viewDistance: short } }`
- **THEN** the bot asks for 8 chunks and keeps about (2*8+1)^2 chunk columns loaded

#### Scenario: Invalid value
- **WHEN** a profile sets `settings: { world: { viewDistance: 99 } }`
- **THEN** the bot asks for 12 chunks

### Requirement: Server protection setting
`settings.world.protection` SHALL say what refuses block breaks on the server. `spawn` SHALL mean only vanilla spawn protection (no protection plugin or mod), so breaks undone away from world spawn are lag (see protected-areas); any other value or none SHALL keep learning zones anywhere. It SHALL be read from the profile (`settings: { world: { protection: spawn } }`) and SHALL NOT be a live toggle.

#### Scenario: Server without claims
- **WHEN** a profile sets `settings: { world: { protection: spawn } }`
- **THEN** the bot loads without a warning and never records a zone far from world spawn

### Requirement: LLM SDKs load on first use
The Anthropic SDK, the Claude Agent SDK and the MCP SDK SHALL NOT be loaded when a bot starts. The `anthropic` provider SHALL load its SDK on its first turn, `claude-subscription` in SDK mode SHALL load the Agent SDK and the MCP SDK on its first turn, and the LLM brain SHALL load the MCP SDK only when it starts the HTTP bridge (a provider that needs MCP, or `mcp.expose`). Turns, errors and the bridge SHALL behave as before.

#### Scenario: Idle bot with an LLM brain
- **WHEN** a profile with `llm.provider: claude-subscription` runs and nobody talks to it
- **THEN** none of `@anthropic-ai/sdk`, `@anthropic-ai/claude-agent-sdk`, `@modelcontextprotocol/sdk` is loaded

#### Scenario: First turn
- **WHEN** the first LLM turn starts
- **THEN** the provider's SDK is loaded then and the turn runs as before

### Requirement: Launcher memory defaults
`just run`, `just dev` and `just fleet` SHALL set `NODE_COMPILE_CACHE` (default `node_modules/.cache/node-compile`, kept when already set) and start Node with `GOLEM_NODE_FLAGS` (default `--max-semi-space-size=8`; empty for V8's defaults). The container image SHALL set `NODE_COMPILE_CACHE=/app/.cache/node-compile` and start Node with `--max-semi-space-size=8`. When `NODE_COMPILE_CACHE` is set, `run` and `fleet` SHALL flush the compile cache once, a minute after the bots start.

#### Scenario: Second start
- **WHEN** `just run pax` starts a second time with unchanged sources
- **THEN** Node reads the type-stripped modules from the compile cache and does not load the TypeScript stripper

#### Scenario: V8 defaults
- **WHEN** `GOLEM_NODE_FLAGS= just run pax` is used
- **THEN** the bot process starts without `--max-semi-space-size`

### Requirement: Launcher malloc
The `run`, `dev` and `fleet` launchers SHALL preload jemalloc when it is installed and
`GOLEM_MALLOC` is unset or `auto`, SHALL use the system malloc when `GOLEM_MALLOC` is `system`,
and SHALL preload the given library when `GOLEM_MALLOC` is a path to an existing file. The
container image SHALL preload jemalloc unless `LD_PRELOAD` is overridden.

#### Scenario: jemalloc not installed
- **WHEN** `GOLEM_MALLOC` is `auto` and no jemalloc library is found
- **THEN** the bot starts with the system malloc and no error

### Requirement: Reconnect backoff
After a session ends (other than a handshake `learned` round), the agent SHALL decide the wait with `planReconnect` (`src/core/reconnectPlan.ts`) from `settings.retry.reconnect` (profile or `golem.yaml` `retry.reconnect`, fleet entry `settings.retry.reconnect`, env `MC_RECONNECT`, `MC_RECONNECT_DELAY_MS`, `MC_RECONNECT_MAX_MS`, defaults: `enabled` true, `baseMs` 10000, `maxMs` 900000, `multiplier` 2, `jitter` 0.25, `healthyMs` 300000, `flapWindowMs` 1800000, `flapLimit` 3, `offlineBaseMs` 30000, `offlineMaxMs` 1800000). A session that was spawned for `healthyMs` or longer SHALL start the backoff over at `baseMs`; a shorter one SHALL NOT reset it, and each short session in a row SHALL grow the wait by `multiplier` up to `maxMs`. More than `flapLimit` spawned sessions ending within `flapWindowMs` SHALL count as flapping and add one growth step per session over the limit; the wait SHALL NOT shrink again until a healthy session. A session that never spawned (connection refused, timeout, DNS failure, kicked at login) SHALL count as offline: its own streak from `offlineBaseMs` growing by `multiplier` up to `offlineMaxMs`. Every wait SHALL be spread by plus or minus `jitter`. With `enabled` false (or `retry.reconnect: false`, or `MC_RECONNECT=false`) the agent SHALL NOT reconnect: it logs why and stops. Each wait SHALL be logged with its kind (normal, flapping, offline) and attempt, emitted as the agent event `reconnectWait`, and shown as `reconnect` in the status snapshot while the bot is offline. Every `retry.reconnect.*` key SHALL be a live toggle, read at the next disconnect.

#### Scenario: Dropped once a minute all night
- **WHEN** the server drops the bot about 55 s after every join
- **THEN** the waits grow 10 s, 20 s, 40 s, then flapping 160 s, 640 s and 15 min, and stay at 15 min until a session lasts 5 minutes

#### Scenario: Server down
- **WHEN** every connection attempt is refused
- **THEN** the waits are 30 s, 60 s, 2 min ... up to 30 min, logged as `server unreachable (attempt N)`

#### Scenario: Reconnect off for one bot
- **WHEN** a bot's `golem.yaml` has `retry: { reconnect: { enabled: false } }` and the server kicks it
- **THEN** it logs `not reconnecting` and stops; the other bots of the fleet keep reconnecting
