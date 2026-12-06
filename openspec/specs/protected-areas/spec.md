# protected-areas Specification

## Purpose
How a bot learns where the server refuses block breaking (spawn protection, claims) without mistaking lag for protection (`src/core/protection.ts`, `agent.markProtected`). Zones are saved per server in `data/protected-<host>-<port>.json`, shared by every bot on that server; docs in `docs/concepts/world.md#protected-areas`.

## Requirements

### Requirement: Confirmed zones only
A refused break SHALL create a zone (radius 20) only when a second refusal comes within 8 blocks of an earlier one, at least 5 seconds and less than 5 minutes after it, or when the refusal is confirmed (a refused placement inside vanilla spawn protection). Refusals in the same lag burst SHALL count once.

#### Scenario: Lag burst
- **WHEN** three breaks within one second are rolled back next to each other
- **THEN** no zone is recorded

#### Scenario: Real protection
- **WHEN** a break is refused and another one 3 blocks away is refused a minute later
- **THEN** a zone is recorded and the pathfinder stops planning digs there

### Requirement: Spawn-only servers
With `world.protection: spawn` (a server with no protection plugin or mod, only vanilla spawn protection), a refused break more than `world.spawnProtection` (default 16) plus 8 blocks from world spawn on either horizontal axis SHALL be taken as lag and SHALL never count toward a zone, confirmed or not. When the bot spawns it SHALL drop the saved zones that lie that far from world spawn, save the file, and re-plan movement if any went. Without the setting, or before world spawn is known, refusals SHALL count as before.

#### Scenario: Lag spike over a build site
- **WHEN** `world.protection` is `spawn`, world spawn is 545 70 45, and lag rolls back two breaks a minute apart at 900 70 400
- **THEN** no zone is recorded and the build there keeps digging

#### Scenario: Old false zones
- **WHEN** a bot with `world.protection: spawn` spawns and the server's zone file holds a zone at 900 70 400 and one at 542 71 42
- **THEN** the zone at 900 70 400 is dropped from the file and the one by spawn stays

#### Scenario: Default setting
- **WHEN** `world.protection` is not set and two breaks a minute apart are refused at 900 70 400
- **THEN** a zone is recorded there, as on a server with claims

### Requirement: Never from crops
Crop, farmland and plant breaks (tilling and planting in tend_farm and start_farm, grass broken for seeds, kelp) SHALL never create a zone, however often they are rolled back.

#### Scenario: Harvest rollback over the farm
- **WHEN** lag rolls back five tilled cells on its farm over a minute
- **THEN** no zone covers the farm and the bot keeps working it

### Requirement: Spawn protection square
Once a protected zone is recorded within `world.spawnProtection` (plus 4) blocks of world spawn on both axes, the whole square of `world.spawnProtection` blocks around world spawn SHALL be no-break for pathing and for get_down, so plans there walk and drop instead of digging. A refused dig inside that square during get_down SHALL be recorded as a zone at once. `world.spawnProtection` 0 turns the square off.

#### Scenario: Respawn by the spawn tree
- **WHEN** a refusal was recorded at 542 71 42, world spawn is 545 70 45 and the bot respawns there
- **THEN** no path or get_down plan within 16 blocks of 545 45 breaks a block

### Requirement: Refusals at the start of a dig
A block the server sends back while the bot digs it, with no air for that cell after the dig (vanilla spawn protection refuses at the start and says nothing more, while mineflayer shows air there), SHALL count as a refused break, like the old block coming back after it; the cell SHALL show the block again. Digs by the pathfinder SHALL be watched like any other.

#### Scenario: Bunker wall in spawn protection
- **WHEN** the bot digs a dirt wall inside vanilla spawn protection and the server sends the dirt back as the dig starts
- **THEN** the dig fails as refused, the cell stays dirt for the planner, and a second refusal makes a zone

### Requirement: Breaks let through correct a guess
A dug block the server sends air for within the refusal window SHALL count as let through. Within 64 blocks of a zone it SHALL be kept (one per 3 blocks, at most 128, saved with the zones; a later refusal next to it drops it). A break let through inside the spawn-protection square SHALL turn the square off for that bot, and a cell within 1 block of one SHALL not count as protected for the local movement planner, even inside a zone.

When a local move finds no way and there is one with the square read as free, it SHALL try one break of a block only the square protects (on that way out, or beside it when the way needs placing) and take the server's answer (let through: the square is gone and it plans again; refused: a confirmed zone).

#### Scenario: Spawn protection guessed wrong
- **WHEN** a refusal was recorded at 542 71 42, world spawn is 546 89 58, and the server lets the bot dig 543 85 67
- **THEN** the square around 546 58 is gone and the planner digs at 543 84 67 again

### Requirement: One reading of protection for every mover
The local movement planner, bunker and shelter SHALL read protection the same way: a recorded zone (unless a break was let through within 1 block) or the inferred spawn square. bunker SHALL refuse a spot where it could dig in but the planner could not break the seal again, and shelter SHALL walk out of the square as out of a zone.

#### Scenario: A bunker in spawn protection
- **WHEN** night falls while the bot stands inside the inferred spawn square
- **THEN** shelter walks out of the square first, and bunker never seals itself in inside it
