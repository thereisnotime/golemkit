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
With `build.upkeep` on, the bot SHALL keep up every finished building it is responsible for: its
own finished jobs (the newest per design, place and facing) and the finished group builds it
adopted (Requirement: Upkeep of group builds), each on its own `build.upkeepMinutes` clock. A pass
SHALL repair missing or wrong blocks, never remove player-made blocks (unless an owner made that
building strict: then every block in its box that the blueprint doesn't list SHALL be replaced or
dug, protected ground aside), and record the counts on
that job with a fingerprint of the design it checked against. Upkeep SHALL run in creative only,
when idle, and only for a building within 160 blocks of the bot. Of the buildings due it SHALL
take, in this order: a pass cut short (it carries on after its last section), a building whose
design as the loaded code makes it no longer matches the last pass's fingerprint, the building
whose clock ran out longest ago, and a building whose last pass left blocks it could not repair
(once per code load, and not while its last `UPKEEP_STUCK_MAX` passes left no fewer). A building
already checked in this code load SHALL be due again by its cursor or its clock only. A finished
build whose box overlaps a newer one's SHALL NOT be kept up, nor one overlapping a build in
progress. While the bot's group job is running, upkeep SHALL run only while the bot has no unit to work, and group work SHALL preempt it (the pass resumes from its cursor).
`build_upkeep` without a job SHALL take the most overdue building; `build_status` SHALL list the
buildings kept up and when each is next due.

#### Scenario: A block went missing
- **WHEN** upkeep is due and a block of the finished build is gone
- **THEN** the bot places it again and reports how many it checked, found missing and repaired

#### Scenario: The design changed
- **WHEN** new code changes a finished job's generated design and the bot is idle near it
- **THEN** upkeep runs on the next tick and builds the change, and the next pass waits `build.upkeepMinutes` again

#### Scenario: Leftovers after a fix
- **WHEN** the last upkeep left 12 blocks and new code loads
- **THEN** upkeep tries the job again once nothing else is due, and only once for that code load

#### Scenario: Several buildings in turn
- **WHEN** the ice palace was checked 10 minutes ago, the colosseum 40 minutes ago and Brasilia 90 minutes ago, all within range
- **THEN** upkeep checks Brasilia now and the colosseum on the next free tick, and the palace when its own 30 minutes are up

#### Scenario: A building that always leaves blocks
- **WHEN** Brasilia's passes keep leaving the same 1187 blocks
- **THEN** after two such passes a new code load no longer runs it at once, other buildings due by their clocks go first, and Brasilia comes round again by its own clock

### Requirement: Upkeep of group builds
A bot in a group with `build.upkeep` on SHALL adopt its group's finished build jobs from the group
board's history into its own registry: one finished job per design, origin and facing (the
newest run), with a stable id derived from the group, design, origin and facing so it is never
adopted twice, the spec's design, knobs, box and section size, and as player-made cells the marks
the bot saved from the board while those runs were live. Adopted jobs SHALL be kept apart from
the bot's own history so neither pushes the other out, and SHALL stay after they leave the board's
history. A later run of the same build SHALL bring its knobs, box and marks and keep the upkeep
record and marks noted since. A first upkeep pass of an adopted job SHALL work out its sections
from the blueprint. `build_job` SHALL NOT change an adopted job. Bots with upkeep off adopt
nothing.

#### Scenario: Brasilia built four times
- **WHEN** the board's history holds four finished Brasilia runs at 206 57 -141 south and a finished colosseum
- **THEN** Gex adopts two buildings, Brasilia (the latest run) and the colosseum, and keeps them up with the ice palace

#### Scenario: Player blocks on a group build
- **WHEN** a player built 3 cells into the Cologne cathedral while the group was building it, and the job finished
- **THEN** Gex adopts it with those 3 cells as player-made, and its upkeep never removes them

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

#### Scenario: Melted ice in a room
- **WHEN** water stands in the design's empty cells (ice melted and ran into a room) at upkeep
- **THEN** the creative bot soaks it up with sponges, nearest first, before building the part, placing a sponge only in the design's own cells that are not player-made or protected, and leaves what it can't reach for the next pass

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
