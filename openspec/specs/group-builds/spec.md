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

#### Scenario: No double posting
- **WHEN** both bots hear "jax rax build the cathedral here" and post at once
- **THEN** one job is on the board and the second bot joins it

### Requirement: Restart safety
Done and skipped units and the job SHALL survive restarts of every bot.

#### Scenario: Both bots restart
- **WHEN** both bots restart halfway
- **THEN** they resume claiming the units not done; done units are not built again

### Requirement: Final check and player builds
When every unit is done exactly one bot at a time SHALL run the final check; cells players were seen building SHALL be shared on the board and never removed by any bot of the group.

#### Scenario: A player adds a block
- **WHEN** a player places a block inside the group job's box
- **THEN** it is marked on the board and neither bot digs it

### Requirement: Status and priority
`build_status` SHALL show the group job (units done/total, percent, who works on what, ETA); group work SHALL outrank the bot's idle work and never its safety behaviours.

#### Scenario: Status
- **WHEN** the owner asks "jax rax cathedral status"
- **THEN** one bot answers with units done/total, the workers and an ETA
