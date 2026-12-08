# group-builds Specification

## Purpose
TBD - created by archiving change group-builds. Update Purpose after archive.

## Requirements

### Requirement: Group setting
An instance SHALL be able to join a work group with `group: <name>` in its profile; the name SHALL be validated (lowercase letters, digits, `_`, `-`, at most 32) by the profile schema, so a bad group fails the instance check.

#### Scenario: Two bots, one group
- **WHEN** Jax and Rax both have `group: cathedral`
- **THEN** both use the board file `~/.local/share/golemkit/groups/cathedral/board.json`

### Requirement: Shared board across processes
The board SHALL be one file per group changed only under a lock file (exclusive create, stale or dead locks broken) with an atomic rename, so changes from several processes are never lost.

#### Scenario: Concurrent updates
- **WHEN** three processes update the same board 40 times each
- **THEN** the board shows all 120 changes

### Requirement: Units, claims and leases
A group job SHALL be split into units with dependencies on the units under them; a bot SHALL claim the lowest ready unit and hold a lease it renews while it works; an expired lease SHALL put the unit back and a refused renewal SHALL make the bot drop the unit.

#### Scenario: A bot dies mid-unit
- **WHEN** Rax is killed while it holds a unit
- **THEN** after its lease runs out Jax claims that unit, builds it, and the job completes

#### Scenario: Ordered from far away
- **WHEN** the owner says "jax rax gex build cologne here" and Gex can see the owner 75 blocks away while Jax and Rax can't see them
- **THEN** all three teleport themselves to the owner (`/tp <self> <owner>`) before posting or joining, instead of flying to the site; a bot within 32 blocks walks or flies

#### Scenario: No double posting
- **WHEN** both bots hear "jax rax build the cathedral here" and post at once
- **THEN** one job is on the board and the second bot joins it

### Requirement: Restart safety
Done and skipped units and the job SHALL survive restarts of every bot.

#### Scenario: Both bots restart
- **WHEN** both bots restart halfway
- **THEN** they resume claiming the units not done; done units are not built again

### Requirement: Final check and player builds
When every unit is done exactly one bot at a time SHALL run the final check; cells players were seen building SHALL be shared on the board and never removed by any bot of the group. The bot's owners SHALL not be counted as players there: what an owner puts on the site is cleared like the ground.

#### Scenario: A player adds a block
- **WHEN** a player places a block inside the group job's box
- **THEN** it is marked on the board and neither bot digs it

#### Scenario: The owner adds a block
- **WHEN** the owner places a block inside the box of a group job they ordered
- **THEN** it is not marked, and a unit takes it away if the design wants something else there

### Requirement: Status and priority
`build_status` SHALL show the group job (units done/total, percent, who works on what, ETA); group work SHALL outrank the bot's idle work and never its safety behaviours.

#### Scenario: Status
- **WHEN** the owner asks "jax rax cathedral status"
- **THEN** one bot answers with units done/total, the workers and an ETA

### Requirement: Site cleared top-down first
A group build job SHALL start with clear units that dig out every footprint cell the design wants as air and the natural ground over each column's lowest solid design cell (unset cells and design cells that natural ground still fills, except roles that take natural ground as it is), top-down in the build's strips (each waiting for the clear unit above it in its strip), and the lowest build units SHALL wait for the lowest clear unit of their strip. Only natural blocks SHALL be dug: never board marks, the bots' own work or a design block already right. When the job was ordered by an owner (`orderedBy` is one of the bot's owners), clear units and build units SHALL take away any block on the site that is wrong for its cell, natural or not, and still never a board mark or a design block already right.

#### Scenario: Owner's old build on the site
- **WHEN** an owner orders the cathedral where their own cobblestone hut and another player's marked chest stand
- **THEN** the bots dig out the hut with the ground and leave the chest

#### Scenario: A boat on the site
- **WHEN** an empty boat, raft or plain minecart sits in a cell of the design
- **THEN** the creative bot working that unit, or the one running the final check (which sweeps every unit, finished or not), flies to it and breaks it; ridden ones, chest boats and storage minecarts are left

#### Scenario: A minecart parked on the design's track
- **WHEN** an empty minecart stands on (or over) a cell the design wants a rail in, as a rollercoaster's cart waits at its station
- **THEN** it is left: only carts off the design's rails count as stray

#### Scenario: Cathedral on a slope
- **WHEN** the owner orders the cathedral into a hillside
- **THEN** the bots first take the top clear units, dig the hill down to the plaza, and only then build each strip bottom-up at the open surface

### Requirement: Older jobs get clear units
A bot that loads a build job of an older spec (no clear units) SHALL insert them on the board, keeping the build units' index and done state, and SHALL let go a held build unit that now waits for clearing.

#### Scenario: Running job after an update
- **WHEN** Jax and Rax reload with the new code while a v1 cathedral job is on the board
- **THEN** the first bot to load it adds the clear units, the held build units are dropped, and both bots continue with the clear units

### Requirement: Finished group builds kept up
A bot of the group with `build.upkeep` on SHALL keep up the group's finished builds as described in
the build-jobs spec (Requirement: Upkeep of group builds). Because the board's history drops a
job's marks, the bot SHALL save the live job's marks while it runs, so the cells players built
stay protected after the job finishes.

#### Scenario: Gex keeps the cathedrals up
- **WHEN** the cathedral group finished Brasilia, the colosseum and the Cologne cathedral, and only Gex has upkeep on
- **THEN** Gex re-checks and repairs each of them on its own upkeep clock when it is near and idle, and Jax and Rax do not

### Requirement: Other designs by name
A group's build order SHALL accept any generated design by name, not only the group's own design. Short names need an exact match; names of 4+ letters allow one slip and 7+ allow two. A tie between designs SHALL match none. Only build orders take another design; stop, pause, resume and status stay with the group's own words.

#### Scenario: Misspelt colosseum
- **WHEN** the owner says "jax rax build colloseum here" to the cathedral group
- **THEN** the bots post a colosseum job with its own ground layer (the one its knobs give) on the block the owner stands on, and its own knob defaults

#### Scenario: Another design that shares a word with the group's own
- **WHEN** the owner says "jax rax gex build cologne here" or "build the cologne cathedral here" to the cathedral group (words "cathedral", "brasilia")
- **THEN** the bots post a `cologne_cathedral` job: the group's own words don't count when looking for another design, and "cathedral", a part both cathedrals share, names neither, so "build the cathedral here" stays the group's own

#### Scenario: The rollercoaster by name
- **WHEN** the owner says "jax rax build the rollercoaster here" or "build a roller coaster here height=20"
- **THEN** the bots post a `rollercoaster` job (the two words read as one name) with the knobs given and the coaster's ground layer on the block the owner stands on

