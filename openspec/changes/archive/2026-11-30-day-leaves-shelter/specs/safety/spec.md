## MODIFIED Requirements

### Requirement: Sheltered until dawn
Carrying on SHALL be scored as being in the open at night, wherever the bot stands, since the behaviours that take the body over walk out of a shelter; the light level where it stands SHALL NOT count for this, and its own sealed cell SHALL NOT count as a dark cave. Holding while sealed in SHALL NOT be refused for mobs outside. Sealed in at night, the planner SHALL pick holding with a behaviour score above the work behaviours until dawn; by day it SHALL carry on, so the bot leaves the shelter.

#### Scenario: Needs pending in a sealed hole
- **WHEN** the bot is sealed in a hole at night with no bed, food 12 and sheep 40 blocks off
- **THEN** stay_safe holds it there until dawn instead of meet_needs or keep_fed walking it out

#### Scenario: Sealed in after dawn
- **WHEN** the bot is sealed in a dark hole by day
- **THEN** the planner says carry on and the bot climbs out within 90 seconds
