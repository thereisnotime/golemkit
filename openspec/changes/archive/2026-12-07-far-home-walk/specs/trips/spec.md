## ADDED Requirements

### Requirement: Trips far from home
A trip that sets out further from home than a day's walk (distance at `trips.speed` longer than a day's light) SHALL have no daylight rule, and a turn-back from it (for food) SHALL end the trip without walking home; the report SHALL say that home is more than a day's walk away and that head_home walks there by day.

#### Scenario: Respawned at world spawn
- **WHEN** the bot is 3803 blocks from home with 650 s of daylight left and starts a wood trip
- **THEN** the trip does not turn back for the daylight

#### Scenario: Food runs short far from home
- **WHEN** such a trip turns back because the food is down to half
- **THEN** the trip ends and go_home is not called

### Requirement: The walk home from far away
The head_home behaviour SHALL walk a bot home when home is further than its `minDistance` (default 512 blocks): by day in legs towards home, each no longer than the daylight left before dusk allows (`trips.daylightMarginS` before dark) and at most `trips.homeLeg` blocks; at night under cover where it is (the shelter action), or waiting when already sealed in or after `shelterTries` failed shelters; on again in the morning; go_home for the last `arriveWithin` blocks or when all of it fits before dusk. A leg that moves under 16 blocks SHALL count as blocked; the next legs SHALL detour either side of the straight line, and after `maxBlocked` in a row it SHALL stand back for 10 minutes. It SHALL leave trips and a start-over alone. `go_home` SHALL refuse a home more than a day's walk away unless an owner ordered it.

#### Scenario: Pax at world spawn by day
- **WHEN** home is 3803 blocks away and it is morning
- **THEN** the bot walks a leg of up to 256 blocks towards home, and another, until dusk

#### Scenario: Night on the way
- **WHEN** night falls 2000 blocks from home
- **THEN** the bot digs in (or walls in, or pillars up) where it is and walks on in the morning
