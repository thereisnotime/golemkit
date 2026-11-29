## MODIFIED Requirements

### Requirement: Out of a sealed pit before walking
At night, `goto`, `go_home` and `chop_tree` SHALL stay in a sealed pit (solid on all four sides at feet and head level, a solid block within 3 above, not flooded) and fail with "sheltered in a sealed pit, staying until morning". By day the walk out SHALL be an ordinary walk: the pathfinder, and the local planner when it finds no way.

#### Scenario: interrupted bunker
- **WHEN** the bot is at the bottom of its sealed 3-deep bunker by day and stay_safe calls go_home
- **THEN** the walk finds no path, the local planner digs the lid and climbs out, then it walks home

#### Scenario: interrupted bunker at night
- **WHEN** the same happens at night
- **THEN** go_home fails with "sheltered in a sealed pit, staying until morning" and the bot stays put

#### Scenario: a room with a door
- **WHEN** the bot stands in a small room with an open doorway
- **THEN** it walks out normally without digging up

### Requirement: Air loop escape
When the air action runs `reflexes.airLoopRuns` times within `airLoopMinutes` and `airLoopRadius` blocks, the bot SHALL ask the local planner for open sky after getting air instead of dry ground.

#### Scenario: flooded pocket under a roof
- **WHEN** the bot needed air three times in the same pocket within three minutes
- **THEN** after the next breath it climbs out to the sky

## REMOVED Requirements

### Requirement: Climb to a home above
**Reason**: the pathfinder fallback plans toward home across windows, so a home straight above needs no special case.
**Migration**: drop `goHome.climbBelow`, `goHome.climbNear` and `goHome.climbMax`.
