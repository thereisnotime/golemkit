## MODIFIED Requirements

### Requirement: Shelter by any means
The shelter option SHALL enclose the bot by whatever works: dig down and seal (not under a roof, and the hole can be sealed by the pure read `sealRead` in `src/skills/sealPlan.ts`: a filler block carried, a block the shaft drops with the tools carried, or four snowballs for a snow block; snow layers on top are cleared first and are no depth, powder snow in or under the shaft makes the spot no good; where the spot can't be sealed it SHALL walk to the nearest ground within 8 blocks that can, the walk added to its cost, and SHALL NOT dig in at all when no such ground is known), wall itself in with carried blocks (only when it may also dig, to get out again), or a pillar against melee mobs (never with a shooter, flyer or climber around). On ice or in water it SHALL first walk to land unless it can wall itself in where it is; in a protected area it SHALL first walk out, at most `safety.maxExitWalk` blocks. It SHALL be refused by day with nothing within 16 blocks, after `safety.maxShelterTries` failures in a row, and in a hazard block. The `shelter` action SHALL carry this out.

#### Scenario: Frozen lake without blocks
- **WHEN** the bot stands on ice at night with no blocks and land 20 blocks off
- **THEN** the planner says shelter, land first, then dig

#### Scenario: Frozen lake with blocks
- **WHEN** the bot stands on ice at night with 16 cobblestone
- **THEN** the planner says shelter by walling itself in where it stands

#### Scenario: Snow blocks by hand
- **WHEN** the bot stands on snow blocks over stone at night with zombies coming, carrying nothing, and no sealable ground within 8 blocks
- **THEN** the planner does not pick digging in

#### Scenario: Snow blocks with a shovel
- **WHEN** the bot stands on snow blocks with a wooden shovel
- **THEN** digging in is possible: the snowballs make a snow block lid

#### Scenario: Powder snow under the surface
- **WHEN** powder snow lies under the snow block it stands on
- **THEN** it does not dig there, and digs in on the nearest ground without it when there is some

#### Scenario: A bunker that failed
- **WHEN** a bunker on a spot did not end sealed
- **THEN** the next shelter does not dig on that spot for 10 minutes
