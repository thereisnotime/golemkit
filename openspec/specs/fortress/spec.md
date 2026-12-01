# fortress Specification

## Purpose
A walled home the bot picks a site for, settles with its bed first and builds through base projects.

## Requirements

### Requirement: A generated fortress mobs can't get into
The fortress design SHALL be generated from `settings.fortress` and the ground at the site: a wall
ring closed all round (only a shut gate door in it, foundation down to the ground under every
column), at least `wallHeight` above the ground outside, with a one-block outward lip at the top
course all round including the corners and over the gate; standing lights placed so every cell a
mob could spawn in (yard, house floor, wall top, lip, roof) has block light 1 or more; a farm plot
whose every farmland cell is within 4 of water; a house with a bed, chests, a crafting table and a
furnace. A validator SHALL check each of these on the design.

#### Scenario: Uneven ground
- **WHEN** the ground under the footprint dips and rises by up to 3 blocks
- **THEN** the walls get foundation down to the ground, the yard is filled and dug level, the top course stands wallHeight above the highest ground under the walls and the lip, and the validator finds no problem

#### Scenario: A spider at the wall
- **WHEN** a spider climbs the outer face of any wall column, the gate's included
- **THEN** it meets the lip one block out at the top course and can't get over

### Requirement: The fortress run settles survival first
With `fortress.go` (once per `fortress.run`) or the `fortress` action, the bot SHALL look at places
on rings round world spawn (by day, or any time when the day/night cycle is stopped) and take the
first that passes the site rules (start-over facts, flat enough, dry, not protected, at least
`spawnMin` from spawn; past `spawnMax` scores less), else the best of `maxLooks`. On settling it
SHALL make the site home, anchor base projects to the design, approve its stages for the owner who
set the run up, put its bed down on the house's bed spot and set its spawn there before any wall,
then a chest; base projects SHALL build the rest. The owners SHALL be told the site and each
finished stage, progress at most every `tellMinutes`.

#### Scenario: Respawning far away
- **WHEN** the bot settles a fortress site 150 blocks from spawn with a bed in hand
- **THEN** the bed goes down and the spawn is set at the site before the walls are started, so the next death respawns it there
