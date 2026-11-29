# instances Specification

## Purpose
TBD - created by archiving change instances-autonomy. Update Purpose after archive.

## Requirements

### Requirement: Run a bot from an instance directory
The CLI SHALL run a bot from a directory holding `golem.yaml` (or `golem.yml`, `profile.yaml`), given as the directory, the profile file or `GOLEM_INSTANCE`. The profile SHALL use the profile schema with paths relative to the directory; the context pack SHALL default to `context/` and the data directory to `data/`. In-repo profiles SHALL keep working unchanged.

#### Scenario: Pax from its own repo
- **WHEN** the owner runs `just run ../golemkit-mc-pax`
- **THEN** the bot starts with golem.yaml's settings, the context pack from context/ and its journal, store and status under data/

### Requirement: Instance code
An instance's `src/index.ts` SHALL be able to default-export `defineInstance({ skills, brains, actions, behaviors, settings, extend })`, composed onto the variant. Instance code SHALL import the framework as `golemkit` (and `golemkit/skills`, `golemkit/brains`, `golemkit/behaviors`, ...) without a node_modules link. Its own behaviours SHALL be armable and validated like the built-in ones.

#### Scenario: an instance action
- **WHEN** src/index.ts exports an action `say_hello`
- **THEN** `actions <dir>` lists it and the bot can run it

### Requirement: Instance code reloads
An instance's `src/` SHALL be part of the reloadable layer: a hot reload imports it as a fresh generation together with golemkit's reloadable code. `reload.watch` SHALL watch it and `reload.git` SHALL pull the instance repository as well as golemkit, reloading once when either HEAD moves.

#### Scenario: a pushed instance fix
- **WHEN** the instance repo's main gets a commit and reload.git is on
- **THEN** the bot pulls it and reloads without leaving the server

### Requirement: Instance check
`cli.ts check <dir>` SHALL load the instance's golem.yaml the way `run` does (profile schema, variant and instance code, every brain's option validation such as the armed behaviours' option schemas), apply golemkit's reload rule to the instance's src/, forbid direct game package imports and bot access outside src/skills and src/adapters, typecheck the instance against the running checkout and run its tests, failing when any step fails.

#### Scenario: a listener outside a scope
- **WHEN** instance code calls `bot.on(...)` directly
- **THEN** the check fails and names the file and line

#### Scenario: stale behaviour options
- **WHEN** golem.yaml sets an option a behaviour no longer has
- **THEN** the check's profile step fails and names the file, the behaviour and the option, instead of the bot failing at startup
