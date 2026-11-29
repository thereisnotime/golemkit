## ADDED Requirements

### Requirement: Spawn first
While the bot has a home and its respawn point is not a bed within range of it, keep_spawn_bed SHALL score `spawnBed.score` (default 42, above gear, farm and wood work, below starving and food) when it has a step to take, and `spawnBed.normalScore` (24) with `spawnBed.urgent` off. A start-over that settles with a bed SHALL click the bed (set_spawn) right after placing it.

#### Scenario: new home without a respawn point
- **WHEN** the bot settled a new home, carries a bed and its respawn point is at world spawn
- **THEN** keep_spawn_bed scores 42 and places and clicks the bed before tool upgrades or farm work

### Requirement: Wool from string
Short of 3 wool of one colour, with `spawnBed.fromString` on, keep_spawn_bed SHALL craft white wool from string (4 string each) when it carries enough, else take the string it lacks from one of its chests near home, before shearing or hunting sheep.

#### Scenario: string in the bag
- **WHEN** the bot has no wool, no bed and 12 string
- **THEN** it crafts 3 white wool
