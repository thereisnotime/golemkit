## MODIFIED Requirements

### Requirement: Getting a bed
While the respawn point is not a bed within homeRange + 2 blocks of home (or that bed is gone), keep_spawn_bed SHALL take the first step that applies: click its own bed near home; place a bed from the inventory and click it; take a bed from its own chests near home; look inside one of its chests near home it never opened (by day or night, since a bed may be in it); else get a bed through the requirements planner (goal `bed`), one step per run, taking the slot only when the planner has a plan. Without a home, with home in the Nether or the End, or away from home's dimension it SHALL do nothing.

#### Scenario: Wool but no wood
- **WHEN** the bot holds 3 white wool and no planks or logs, and a tree is in sight
- **THEN** the planner chops the tree, crafts planks and the bed

#### Scenario: Bed in a chest it never opened, at night
- **WHEN** it is night, the bot has no bed, and its configured chest by home (placed by the owner, never looked into) holds a red bed
- **THEN** it walks home and looks inside that chest (check_chests at that position), takes the red bed and places it

#### Scenario: String in its chest
- **WHEN** the bot has no wool and no bed, its chest by home holds 12 string, and the nearest sheep is 45 blocks away
- **THEN** it takes the string, crafts 3 white wool and the bed

#### Scenario: Bed broken
- **WHEN** the respawn bed's block is loaded and is air, and the bot holds a red bed
- **THEN** the next step is placing the red bed

### Requirement: Back-off
keep_spawn_bed SHALL score 24 (npc level), below safety, food and keep_tools_upgraded and above idle chores, and back off 60 seconds after a failure, doubling up to 30 minutes. When the planner has no way to a bed it SHALL back off with the planner's reason. The back-off SHALL end early when the beds, wool, planks, logs, shears or iron it carries change.

#### Scenario: No sheep anywhere
- **WHEN** it is night, no sheep are in sight, it has no wool or string, and searching at night is off
- **THEN** it backs off with "no sheep in sight, and I don't go looking at night"

## REMOVED Requirements

### Requirement: Wool from string
**Reason**: string is one of the planner's ways to wool (a recipe); no special case.
**Migration**: `spawnBed.fromString` is gone; remove it from profiles.
