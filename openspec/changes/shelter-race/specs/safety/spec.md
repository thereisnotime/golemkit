## MODIFIED Requirements

### Requirement: Shelter by any means
The shelter option SHALL enclose the bot by whatever works: dig down and seal (the floor can be dug, not under a roof, not on a perch, and a block is carried, the floor drops one or a pickaxe is carried), wall itself in with carried blocks (only when it may also dig, to get out again), or a pillar against melee mobs (never with a shooter, flyer or climber around). On ice or in water it SHALL first walk to land unless it can wall itself in where it is; in a protected area it SHALL first walk out, at most `safety.maxExitWalk` blocks. It SHALL be refused by day with nothing within 16 blocks, after `safety.maxShelterTries` failures in a row, and in a hazard block. A melee mob that arrives before a dug or walled shelter is closed SHALL be counted as hitting for the rest of the horizon; by day, mobs that don't burn in daylight SHALL be counted as still there afterwards. The `shelter` action SHALL carry this out, and the bunker SHALL give up while at most one block deep when a melee mob will reach the hole before it is sealed, and SHALL fail instead of waiting when the hole is not sealed or a mob got into it.

#### Scenario: Frozen lake without blocks
- **WHEN** the bot stands on ice at night with no blocks and land 20 blocks off
- **THEN** the planner says shelter, land first, then dig

#### Scenario: Frozen lake with blocks
- **WHEN** the bot stands on ice at night with 16 cobblestone
- **THEN** the planner says shelter by walling itself in where it stands

#### Scenario: Zombie on its way at night
- **WHEN** the bot is on open ground at night with nothing to fight with and a zombie 12 blocks off
- **THEN** the planner does not dig in; it pillars with blocks, or runs

#### Scenario: Zombie seen while digging
- **WHEN** the bunker is one block deep and a zombie will reach the hole before it can be sealed
- **THEN** it stops and the planner picks again

## ADDED Requirements

### Requirement: Out of reach on a perch
On a pillar or perch (a block underfoot and nothing to stand on beside it at its level or one below) melee mobs that don't climb SHALL NOT count as threats, so the planner holds there instead of climbing down to them.

#### Scenario: Zombies below the pillar at night
- **WHEN** the bot stands on its pillar at night with two zombies at its foot
- **THEN** the planner says hold
