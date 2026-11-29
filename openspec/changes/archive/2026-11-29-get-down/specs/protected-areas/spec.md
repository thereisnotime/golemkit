## ADDED Requirements

### Requirement: Spawn protection square
Once a protected zone is recorded within `world.spawnProtection` (plus 4) blocks of world spawn on both axes, the whole square of `world.spawnProtection` blocks around world spawn SHALL be no-break for pathing and for get_down, so plans there walk and drop instead of digging. A refused dig inside that square during get_down SHALL be recorded as a zone at once. `world.spawnProtection` 0 turns the square off.

#### Scenario: Respawn by the spawn tree
- **WHEN** a refusal was recorded at 542 71 42, world spawn is 545 70 45 and the bot respawns there
- **THEN** no path or get_down plan within 16 blocks of 545 45 breaks a block
