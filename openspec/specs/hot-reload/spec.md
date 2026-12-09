# hot-reload Specification

## Purpose
Load new code into a running bot without leaving the server: a fresh generation of the reloadable layer (skills, brains, behaviours, variants) replaces the old one at a quiet moment, everything the old one attached is removed, and the process restarts once in a while to free old generations. See docs/guide/hot-reload.md.

## Requirements

### Requirement: Reload without reconnecting
A running process SHALL load new code for the reloadable layer (skills, brains, behaviours, reflexes, needs, context, LLM runtime, variants) without ending the game session. Storage, the journal, settings, the action lock, the chat queue and the connection SHALL be kept. Long-running actions (follow, guard, protect) SHALL be started again on the new code with the same caller and priority.

#### Scenario: owner reloads while the bot follows
- **WHEN** the bot follows its owner and the owner says `!reload` at a quiet moment
- **THEN** the bot stays connected, the new code's brains run, and it follows again

### Requirement: Whole-generation imports
A reload SHALL import a fresh copy of every reloadable file it reaches (one generation, never a mix of old and new), and stable files SHALL keep a single module identity across generations.

#### Scenario: a skill and a core module
- **WHEN** generation 2 is loaded
- **THEN** a skill module and the skills it imports are new copies, and `src/core/index.ts` is the same module as before

### Requirement: Old listeners and timers removed
Before the new generation starts, everything the old generation attached through its scopes SHALL be removed. Reloadable code SHALL attach listeners and timers only through a Scope; `just check` SHALL fail otherwise. The bot's and client's listener counts SHALL return to the same values after each reload.

#### Scenario: six reloads
- **WHEN** the code is reloaded six times
- **THEN** botListeners, clientListeners, codeListeners and codeTimers are the same as after the first load, and only the newest generation reacts to events

### Requirement: Rollback
When importing the new generation fails, the running code SHALL stay untouched. When the new generation fails while starting, the agent SHALL put the previous generation back and start it again. The failure SHALL be logged and told to the owner who asked.

#### Scenario: syntax error in a skill
- **WHEN** a reload imports a file with a syntax error
- **THEN** the bot keeps running the previous generation and the owner hears why

### Requirement: Quiet moments
A reload SHALL wait until no reflex holds the body, the bot is not in the air, under water or on fire, no hostile mob is within 10 blocks, health is at least 8 and the bot was not hurt in the last 10 s, unless forced. The running job SHALL get `reload.actionWaitS` to finish before it is aborted.

#### Scenario: falling
- **WHEN** a reload is asked for while the bot falls
- **THEN** it waits and reloads once the bot is on the ground

### Requirement: Triggers
The owner-only `reload` action, `node src/cli.ts reload` and SIGHUP SHALL request a reload. `reload.watch` (off by default) SHALL request one after source files change, debounced; `reload.git` (off by default) SHALL run `git pull --ff-only` every `reload.gitIntervalS` and request one when HEAD moves. The `reload` action SHALL NOT be offered to LLM brains.

#### Scenario: git trigger
- **WHEN** `reload.git` is on and a pull moves HEAD
- **THEN** the new code is loaded at the next quiet moment

### Requirement: Memory bound
After `reload.maxGenerations` reloads, or when a reload finds changed stable files, the process SHALL restart once at a quiet moment (also not in the middle of a job that isn't long-running) by stopping its agents and exiting with `reload.restartExitCode`.

#### Scenario: twentieth reload
- **WHEN** the twentieth generation has been loaded
- **THEN** at the next quiet moment the process exits with code 75 and the supervisor starts it again

### Requirement: Old generations keep no caches
Module-level caches in the reloadable layer (parsed blueprint library, generated designs, a group build's world cells) SHALL be emptied when the generation that filled them goes (every agent's code scope of that generation disposed by a reload or a stop), and SHALL store nothing after that, so an old generation left in memory costs its code and not its data. `src/skills/generationCache.ts` provides such caches.

#### Scenario: builder reloaded during a group build
- **WHEN** a creative builder working on a colosseum group build is reloaded four times
- **THEN** the heap after a full GC grows by roughly the size of the code per reload (about 12 MB), not by the designs and blueprints the old generations used
