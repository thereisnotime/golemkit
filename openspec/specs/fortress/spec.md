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

### Requirement: The gate holds on every difficulty
The fortress gate SHALL be chosen from `fortress.gate` and the game's difficulty read when the run
settles and while it builds: with `auto`, an iron door on Hard (or an unknown difficulty) and on any
difficulty when the bot has an iron door or 6 iron ingots to spare, a wooden door otherwise; once
iron it SHALL stay iron. An iron gate SHALL have a lever on a full wall block next to the door on
the inside and one on the outside, with the lip continuous over it, and no pressure plate or button
by it. The validator SHALL reject a wooden gate on Hard, a missing or unsupported lever, and any
fence or fence gate in the perimeter; fences stand only inside (farm, pen). Until it has the iron
door a wooden one SHALL stand in, so the walls never wait for iron; the stage `gate_upgrade` swaps it.

#### Scenario: Hard difficulty
- **WHEN** a fortress run settles on a server set to Hard with no iron
- **THEN** the walls go up with a wooden door, `gate_upgrade` gets an iron door and two levers through the requirements planner and swaps the door, and the design passes the validator for Hard

#### Scenario: Normal difficulty with iron to spare
- **WHEN** the run settles on Normal and the bot has an iron door in its chest
- **THEN** the gate is iron

### Requirement: Walking through an iron gate
Every walk through a base's gate SHALL go through one gate walker: a wooden door is opened and
shut by hand; for an iron door the bot SHALL flip the lever on its side, walk through and turn that
lever (and any other left on) off again from the other side. Base projects' inside stages and
`go_home` (home inside the walls, the bot outside) SHALL use it.

#### Scenario: Going home at night
- **WHEN** the bot is outside its fortress with an iron gate and goes home
- **THEN** it flips the outside lever, walks in, turns the lever off from inside, and the door is shut behind it

### Requirement: The levers power the door
The wall blocks the gate's levers hang on SHALL be blocks that carry redstone power (the stone
family, bricks, planks), never glass, leaves, slabs, stairs, ice or other see-through or partial
blocks; the validator SHALL reject a lever on any other block.

#### Scenario: A glass wall block
- **WHEN** the block a lever hangs on could be glass
- **THEN** the validator reports that it may not carry power to the door
