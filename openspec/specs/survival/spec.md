# survival Specification

## Purpose
TBD - created by archiving change air-wide-shore. Update Purpose after archive.

## Requirements

### Requirement: Shore from the middle of a lake
After getting air, the drowning reflex SHALL look for dry land out to 48 blocks before giving up on getting out of the water.

#### Scenario: big lake
- **WHEN** the bot gets air 30 blocks from the nearest shore
- **THEN** it swims to that shore instead of sinking again

### Requirement: Out of a flooded or sealed shaft
Before travelling (go_home, goto) and before felling a tree, the bot SHALL climb out of a hole it can't walk out of: a shaft with walls at the feet and head and water at the feet or head (day or night), a sealed pit with a lid 1-3 blocks above the head (by day; at night it stays), a pit with walls at the head and no lid, or its own bunker below the opening by day. When the climb fails, go_home and goto SHALL fail at once with the reason instead of walking.

#### Scenario: Flooded bunker shaft
- **WHEN** the bot stands 3 blocks down in a 1x1 shaft full of water by day
- **THEN** go_home swims up and out of the shaft before it walks

#### Scenario: Sealed at night
- **WHEN** the bot is in a sealed bunker at night
- **THEN** go_home fails with "sheltered in a sealed pit" and the bot stays

### Requirement: climb_out through water
climb_out SHALL swim up and out when it is in water, SHALL count as out only with open sky above, no liquid at the feet or head and a side it can step onto, SHALL dig a block with water above it when `climbOut.intoWater` is on and the bot has at least `climbOut.intoWaterAir` air, SHALL carve a stair sideways instead when lava is above or it may not dig into the water, and SHALL never dig next to lava.

#### Scenario: Water over the lid
- **WHEN** the bot is sealed 3 blocks down by day with water above the lid and full air
- **THEN** it digs the lid, swims up and steps out

### Requirement: Bunker not by water
bunker SHALL refuse a spot with water or lava in or beside the opening, and SHALL remember the opening until the bot is out again.

#### Scenario: By a pond
- **WHEN** water lies beside the cell the bot stands in at dusk
- **THEN** bunker fails with the water's position

### Requirement: Stuck watchdog
With `unstick.enabled` on, when the bot stays within `unstick.radius` blocks for `unstick.minutes` while at least `unstick.failures` actions failed, more than worked, and it is not sheltering in a sealed pit at night, the reflexes SHALL log the 3x3x4 blocks around its feet and run one unstick step every `unstick.stepSeconds`: get down first when up a tree or on a perch, climb out to the sky, dig out sideways in the most open direction, swim up (first when in water), walk a short random distance, and whisper an online owner at most every `unstick.reportMinutes`, then start over. A bot that could step out, is in no pit and not in water SHALL only walk (after getting down, when up a tree or on a perch).

#### Scenario: Four hours in a shaft
- **WHEN** the bot has not moved for 10 minutes in a flooded shaft while go_home and upgrade_tools keep failing
- **THEN** it swims up, then climbs out, and tells its owner if it is still there after the ladder

#### Scenario: Standing at home
- **WHEN** the bot stands at home on open ground while its chores fail for 10 minutes
- **THEN** it only takes a short walk, it never digs through the roof

#### Scenario: Stuck in a tree
- **WHEN** the bot has stood on a tree top for 10 minutes while its walks fail
- **THEN** it runs get_down before anything else

### Requirement: Getting down from heights
When a walk (goto, go_home, recover_drops) fails while the bot stands on leaves or a log with the ground more than 3 blocks below, or on a perch with a drop of more than 3 on every side, the bot SHALL get down like a player and then walk once more: walk across the perch to an edge and drop onto ground or into water, or break the leaf or log under its feet, whichever costs least. A fall SHALL leave at least `descend.healthMargin` health (fall damage is the fall minus 3; none into water or onto a slime block, a fifth onto hay; leaves don't soften a fall), SHALL never land on or beside lava, powder snow, cactus, magma, fire or another hazard, and a dig SHALL never be planned in a protected area, in the inferred spawn-protection square or where a dig was refused.

#### Scenario: Tree top at world spawn
- **WHEN** the bot stands on the top leaves of a spruce 6 blocks up inside spawn protection with 20 health and goto fails
- **THEN** it walks to the edge of the canopy and drops off, without digging, and the walk goes on

#### Scenario: Too hurt to drop
- **WHEN** the only way down is an 11 block fall onto grass and the bot has 12 health
- **THEN** it does not jump and get_down says there is no safe way down

#### Scenario: Water below
- **WHEN** the bot stands on a pillar 20 blocks above water at 5 health
- **THEN** it drops into the water

### Requirement: Bigger drops when health allows
With `descend.enabled` on, the pathfinder's longest planned fall SHALL follow the bot's health: the longest fall that leaves at least `descend.healthMargin` health, at most `descend.maxDrop` blocks, never less than 3. Falls that hurt SHALL cost the pathfinder 4 per point of damage so it only takes them when there is no better way.

#### Scenario: Full health
- **WHEN** the bot has 20 health with the defaults
- **THEN** the pathfinder may plan falls of up to 10 blocks

#### Scenario: Low health
- **WHEN** the bot has 4 health
- **THEN** the pathfinder plans no fall that hurts
