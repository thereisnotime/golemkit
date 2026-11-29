# protected-areas Specification

## Purpose
How a bot learns where the server refuses block breaking (spawn protection, claims) without mistaking lag for protection (`src/core/protection.ts`, `agent.markProtected`). Zones are saved per server in `data/protected-<host>-<port>.json`; docs in `docs/concepts/world.md#protected-areas`.

## Requirements

### Requirement: Confirmed zones only
A refused break SHALL create a zone (radius 20) only when a second refusal comes within 8 blocks of an earlier one, at least 5 seconds and less than 5 minutes after it, or when the refusal is confirmed (a refused placement inside vanilla spawn protection). Refusals in the same lag burst SHALL count once.

#### Scenario: Lag burst
- **WHEN** three breaks within one second are rolled back next to each other
- **THEN** no zone is recorded

#### Scenario: Real protection
- **WHEN** a break is refused and another one 3 blocks away is refused a minute later
- **THEN** a zone is recorded and the pathfinder stops planning digs there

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
