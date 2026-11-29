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
With `unstick.enabled` on, when the bot stays within `unstick.radius` blocks for `unstick.minutes` while at least `unstick.failures` actions failed, more than worked, and it is not sheltering in a sealed pit at night, the reflexes SHALL log the 3x3x4 blocks around its feet and run one unstick step every `unstick.stepSeconds`: climb out to the sky, dig out sideways in the most open direction, swim up (first when in water), walk a short random distance, and whisper an online owner at most every `unstick.reportMinutes`, then start over. A bot that could step out, is in no pit and not in water SHALL only walk.

#### Scenario: Four hours in a shaft
- **WHEN** the bot has not moved for 10 minutes in a flooded shaft while go_home and upgrade_tools keep failing
- **THEN** it swims up, then climbs out, and tells its owner if it is still there after the ladder

#### Scenario: Standing at home
- **WHEN** the bot stands at home on open ground while its chores fail for 10 minutes
- **THEN** it only takes a short walk, it never digs through the roof
