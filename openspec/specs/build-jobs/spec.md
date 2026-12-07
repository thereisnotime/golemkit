# build-jobs Specification

## Purpose
TBD - created by archiving change build-jobs. Update Purpose after archive.

## Requirements

### Requirement: Build job registry
Every big build SHALL run as a build job saved in storage with its blueprint, origin, facing,
sections, finished sections and timings; one job is active and finished or stopped jobs go to a
history.

#### Scenario: Migration of a palace in progress
- **WHEN** the bot starts with `palace.build` holding 13 of 29 sections done and no job registry
- **THEN** the active job is the ice palace with the same 13 sections done and the next run builds section 14

### Requirement: Generic status and control
`build_status` SHALL report the phase, sections and blocks done with percent, blocks missing, the
current section, the rate and an ETA for any job, and `build_job` SHALL pause, resume, stop,
skip, redo, list sections, swap a block and change a generated design's knobs for any job, the
changing operations for owners only.

#### Scenario: Pause lasts
- **WHEN** an owner pauses the active job
- **THEN** the running build stops and no castle job, resume after preemption or restart builds it until an owner resumes it

#### Scenario: Change keeps what is built
- **WHEN** an owner changes a generated design's knobs mid-build
- **THEN** the finished sections stay as built and only the cells outside them are built with the new design

### Requirement: Upkeep
With `build.upkeep` on, the bot SHALL re-check the last finished job every `build.upkeepMinutes`
and repair missing or wrong blocks, never removing player-made blocks, and record the counts
with a fingerprint of the design it checked against. Upkeep SHALL also run at once, without
waiting out `build.upkeepMinutes`, when the design as the loaded code makes it no longer matches
the fingerprint of the last pass, and once after each code load when the last pass left blocks
it could not repair.

#### Scenario: A block went missing
- **WHEN** upkeep is due and a block of the finished build is gone
- **THEN** the bot places it again and reports how many it checked, found missing and repaired

#### Scenario: The design changed
- **WHEN** new code changes a finished job's generated design and the bot is idle near it
- **THEN** upkeep runs on the next tick and builds the change, and the next pass waits `build.upkeepMinutes` again

#### Scenario: Leftovers after a fix
- **WHEN** the last upkeep left 12 blocks and new code loads
- **THEN** upkeep tries the job again at once, and only once for that code load

### Requirement: Creative builders reach every cell
A creative builder SHALL get at a buried cell (walled in on every side, a footing under a floor)
by tunnelling: the stand spot in reach that takes the fewest broken blocks from open sky, never
breaking a player's block, a protected block or bedrock. It SHALL place or dig the cell, then fly
back out putting every broken block back; a design block put back in the wrong state is left to
the build's recheck. It SHALL drain water from a cell meant to be air with a sponge and lava with
cobblestone, each dug out again; move its body out of the target cell before clicking; and fly
to the middle of each cell it passes. Any builder that may dig SHALL dig a snow layer out of a
cell before putting a block there.

#### Scenario: Footing under a floor
- **WHEN** a footing cell is missing under a finished floor of the bot's own build
- **THEN** the bot digs the cheapest way in from open sky, places the footing and puts back every block it broke on the way in

#### Scenario: A player's block on the way
- **WHEN** the only way in to a buried cell goes through a block a player was seen building
- **THEN** the bot breaks nothing for it and the cell counts as out of reach

#### Scenario: Flooded courtyard
- **WHEN** a cell the design wants as air holds water
- **THEN** the bot places a sponge there, digs the sponge out again and the cell is done once the water is gone

### Requirement: Refused places say why
When the server refuses a creative place, the failure SHALL give the cell's block and state id,
where the bot was, the block it clicked against, and any entities standing in the cell, and the
build's failure log lines SHALL keep up to 320 characters of it.

#### Scenario: Wolves in the cell
- **WHEN** a place is refused because two wolves sit in the target cell
- **THEN** the logged failure ends with "in the way: wolf, wolf"

### Requirement: Player-made blocks
With `build.watch` on, the bot SHALL record block changes in a job's area made by a player and
never remove those blocks, whatever their type; cells it never saw change fall back to the
natural-block rule. The bot's owners SHALL not count as players here: a block an owner puts on a
job's site SHALL not be marked, and its cell falls back to the natural-block rule.

#### Scenario: A player puts dirt in the palace
- **WHEN** a player within reach swings and a dirt block appears in a palace cell
- **THEN** the cell is marked player-made and the bot builds around it instead of digging it

#### Scenario: The owner puts dirt in the palace
- **WHEN** the owner swings within reach and a dirt block appears in a palace cell
- **THEN** the cell is not marked and the bot digs the dirt like natural ground

### Requirement: The design's whole box is cleared
With `build.clearArea` on (the default), every cell inside the design's bounding box that the
design does not list, above its lowest solid layer, SHALL count as an air cell for clearing, the
final check and upkeep, so natural blocks, water and an owner-ordered job's leftovers there are
removed. With it off only the cells the design lists are checked.

#### Scenario: Stone bridge over the nave
- **WHEN** a stone bridge spans the cathedral's box where the design leaves the air empty
- **THEN** the builders dig it out and the final check reports it as cleared

### Requirement: Hostile mobs sent away from the site
With `build.evictHostiles.enabled` on (the default), a creative builder with an active build site
(its own running or paused job, or its group's job) SHALL, every `build.evictHostiles.every`
seconds, send the hostile mobs within `build.evictHostiles.radius` of the site box
`build.evictHostiles.distance` blocks away with `/spreadplayers` by UUID, in the direction that
keeps them furthest from players, at most `build.evictHostiles.perRun` per run, and log one line
per run with the count and the types. With `build.evictHostiles.friendly` on (the default) it
SHALL send animals, neutral mobs and untamed pet kinds away the same way, since anything standing
in a cell stops a placement. It SHALL never attack and never touch players, villagers, wandering
traders, golems, allays, armor stands, tamed animals (owner or tamed flag), named or leashed mobs,
or bosses; with `friendly` off it also leaves animals, pets and neutral mobs (unless listed in
`build.evictHostiles.types`). In a group only one bot SHALL do it: the first by name of
the members seen in the last two minutes. A refused command (no operator rights) SHALL be logged
once and the bot SHALL not try again for `build.evictHostiles.backoffMinutes`.

#### Scenario: Cows on the site
- **WHEN** three cows and an untamed wolf stand in the cathedral site and `friendly` is on
- **THEN** the builder sends all four away and leaves the tamed cat and the villager standing

#### Scenario: Zombie in a build cell
- **WHEN** a zombie stands in the ice palace site and no player is about
- **THEN** the builder sends `/spreadplayers <x> <z> 0 16 false <uuid>` for a spot 200 blocks from the site and logs "evict hostiles" with "zombie"

#### Scenario: A named skeleton and a tamed wolf
- **WHEN** a skeleton with a name tag and a tamed wolf are next to the cathedral
- **THEN** neither is sent away

#### Scenario: Two cathedral bots
- **WHEN** Jax and Rax both work on the group's cathedral and both were seen on the board lately
- **THEN** only Jax sends mobs away

#### Scenario: Not an operator
- **WHEN** the first command's reply says the bot has no permission
- **THEN** the bot logs it once and sends no eviction command for the next 60 minutes
