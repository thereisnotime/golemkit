## ADDED Requirements

### Requirement: No dawn to wait for
The core SHALL tell a stopped day/night cycle (`timeFrozen`, `src/core/clock.ts`): the adapter's flag when it says so, otherwise samples of the world time taken by the agent that stood still for `clock.frozenAfterS` seconds; a jump of the clock starts the window again and a slow clock is not stopped. At a night with the clock stopped, or in the dark by day, the safety planner SHALL NOT wait for the morning: the horizon is the day horizon, carrying on is scored where the bot stands (dark ground at the night's cost, lit ground at the day's, sealed in or at home nothing), shelter is refused unless a mob is within 16 blocks and is run with `untilDay` false, sleep is refused at a frozen night, holding in the dark spares nothing, and sealed in for longer than `safety.frozenHoldMinutes` holding is refused unless a mob is within 8 blocks. `bunker` and `shelter` SHALL stop waiting for the day when the clock is stopped and wait for the mobs to leave, at most `safety.frozenHoldMinutes`. An ordinary night SHALL be planned as before.

#### Scenario: Frozen night, sealed in, no mobs
- **WHEN** the clock is stopped at midnight and the bot has been sealed in a hole for longer than frozenHoldMinutes with nothing within 8 blocks
- **THEN** the planner says carry on and the bot leaves the hole

#### Scenario: Frozen night, a zombie close
- **WHEN** the clock is stopped at night and a zombie is 4 blocks off
- **THEN** the planner fights, runs or shelters, and a shelter waits for the mobs, not the day

#### Scenario: Frozen night on lit ground
- **WHEN** the clock is stopped at night and the bot stands on torch-lit ground with nothing around
- **THEN** the planner says carry on

#### Scenario: Dark cave by day
- **WHEN** the bot is in a dark cave by day with nothing in reach
- **THEN** the planner does not shelter

## MODIFIED Requirements

### Requirement: Sheltered until dawn
At a night that ends at dawn, carrying on SHALL be scored as being in the open, wherever the bot stands, since the behaviours that take the body over walk out of a shelter; the light level where it stands SHALL NOT count for this, and its own sealed cell SHALL NOT count as a dark cave. Holding while sealed in SHALL NOT be refused for mobs outside. Sealed in at such a night, the planner SHALL pick holding with a behaviour score above the work behaviours until dawn; by day it SHALL carry on, so the bot leaves the shelter. A night with the clock stopped follows "No dawn to wait for" instead.

#### Scenario: Needs pending in a sealed hole
- **WHEN** the bot is sealed in a hole at night with no bed, food 12 and sheep 40 blocks off
- **THEN** stay_safe holds it there until dawn instead of meet_needs or keep_fed walking it out

#### Scenario: Sealed in after dawn
- **WHEN** the bot is sealed in a dark hole by day
- **THEN** the planner says carry on and the bot climbs out within 90 seconds
