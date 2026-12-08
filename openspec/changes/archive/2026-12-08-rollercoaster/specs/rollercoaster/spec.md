# rollercoaster Specification

## Purpose
A rideable rollercoaster as a generated design (`rollercoaster`): one closed circuit of rails that
starts and ends at a station, built by the builders like any other design (alone in creative or by
a group from the work board), that a player rides in a minecart all the way round and back to the
station without getting stuck or leaving the rails.

## Requirements

### Requirement: Rollercoaster design
The design SHALL be deterministic and lay one closed circuit of rails in travel order: the station
on the south side heading east, the boosters out of it, the south-east corner, a lift hill north of
powered rails, a flat top, the north-east corner, a top run west, a straight drop, a square helix
of one and a half turns in the north-west corner (counter-clockwise, one level down on each side
round a 2x2 core column, every cell it passes twice four levels apart), and the return south at
level 2 to the corner before the station. It SHALL use only 1.21.1 blocks a hand builder can place
(no fluids, nothing that falls, no entities), keep every block held to the ground and placeable
bottom-up with rails, the button and lanterns not counting as something to build on, put a
footing under the blocks on the ground (natural ground counts), and report a ground layer of 1.
The station is on the south side as drawn, so `facing` turns it that way. Knobs (also
`settings.rollercoaster`): `height` (the lift's top above the station track, 12 to 24, default
14), `length` (extra straight track on the station side and the top run, 0 to 16, default 4),
`helix` (default on; off runs the drop straight to the return), `theme` (wood, stone or quartz,
default wood) and `station` (the roof on posts, default on; the stop, the button and the platform
with a lantern at each end are always there).

#### Scenario: Default coaster
- **WHEN** the coaster is designed with the default options
- **THEN** it is 21 by 23 and 19 high with 84 rails (16 boosters, 2 brakes), about 400 blocks plus footing, the lift 14 high, the helix from level 8 to 2, and the validator reports no problems

#### Scenario: Every knob combination
- **WHEN** it is designed at height 12 to 24, length 0 to 16, with or without the helix or the station, in each theme
- **THEN** the validator reports no problems and a ridden minecart started at the station comes back and stops at the station

### Requirement: Track rules
Every rail SHALL lie on a solid block, have exactly two neighbours on the circuit and no other rail
beside it, one block up or one block down (so vanilla, which joins a newly placed rail to any
neighbour with a free end, gives every rail its drawn shape whatever order the rails go in);
level changes SHALL be at most one block per block forward and only on straight rails, with the
top rail of every slope straight; no rail SHALL sit in a one-block valley; curves SHALL be flat;
powered rails SHALL never curve; every rail SHALL have two cells of air over it for the rider;
rails stacked in one column SHALL be at least four levels apart; no water or lava next to a rail.

#### Scenario: Placement order does not matter
- **WHEN** vanilla's rail placement (RailState) is replayed over the track in travel order, in reverse, in 60 random orders, with random player looks, and in the builder's layer order
- **THEN** every rail ends with the shape the design drew

#### Scenario: A bad layout is caught
- **WHEN** a rail is placed beside a straight run it is not part of
- **THEN** the emulation joins it to the run, and the validator reports a rail that could join a rail beside it

### Requirement: Power
Every booster SHALL be a powered rail on a redstone block (always powered, no torch or lever to
break), every rail that climbs SHALL be a booster, no redstone block SHALL touch a brake, and a
plain rail SHALL separate the brakes from any booster (power runs along connected powered rails).

#### Scenario: Lift hill
- **WHEN** the track climbs
- **THEN** every climbing rail is a powered rail on a redstone block

### Requirement: Station
The station SHALL stop a returning cart and let the rider start it again. Its track in travel
order: a flat plain rail at level 2, brake 1 (an unpowered powered rail sloping down to level 1),
brake 2 (the same, down to level 0, the stop), a plain rail, two boosters. An unpowered powered
rail halves a cart's speed every tick and stops it below 0.03 blocks a tick, so a cart coming back
at any speed stops on one of the brakes (at vanilla's 2.0 blocks a tick cap it needs 1.2 blocks).
A stone button on the platform floor beside the stop powers brake 2, and brake 1 through the rail
chain, for a second; on a slope gravity starts a standing cart downhill and the powered rail adds
0.06 a tick, so it leaves forwards. A flat stop is not used: a powered rail kicks a standing cart
only away from a solid block at one end, and in a closed circuit both ends are track. The
platform runs along the south side of the station track from the approach to the boosters; the
station building (on by default) is a roof of slabs on four posts over the flat part; a lantern
stands at each end of the platform. The builders place blocks, not entities: the design has no minecart, so a rider
brings one (or a builder in creative uses one on the stop). A builder working the coaster again (a repair,
upkeep, a resumed job) leaves an empty minecart standing on the design's rails; only carts off
the track count as stray.

#### Scenario: A ride
- **WHEN** a rider puts a minecart on the stop, gets in and presses the button
- **THEN** the cart runs the whole circuit and stops on the brakes again, never slower than 1 block a second on the way and never moving more than 0.4 blocks in a tick; with the default design a lap takes about 11 seconds with vanilla's momentum and about 14 without

#### Scenario: Waiting at the station
- **WHEN** a cart stands on the stop and nobody presses the button
- **THEN** it stays there

### Requirement: Minecart model in the tests
The unit tests SHALL ride a minecart with a player in it over the track with vanilla's 1.21.1 rail
physics (AbstractMinecart#moveAlongTrack before the 1.21.2 experimental minecart changes): 0.0078125
blocks a tick downhill on a slope, speed kept up to 2.0 blocks a tick, a brake halving the speed
and stopping it under 0.03, a ridden cart moving 0.75 of its speed and at most 0.4 blocks a tick
(8 blocks a second), x0.997 a tick friction, 0.05 of every block of height lost or gained, +0.06 a
tick on a powered rail when faster than 0.01; and again with the speed capped at 0.4 (no stored
momentum), and SHALL require both to complete the circuit.

### Requirement: Rail shapes in blueprints
A blueprint cell's rail `shape` SHALL turn with the blueprint (north_south and east_west swap on odd
quarter turns, ascending and curved shapes turn clockwise), and a rail shape SHALL be a valid state
value. A rail's shape is compared softly by the builder's check: the game sets it from the
neighbours.

#### Scenario: Turned coaster
- **WHEN** the coaster's blueprint is turned to face east, north or west
- **THEN** vanilla's placement over the turned rails gives the turned shapes in the blueprint

### Requirement: Generated design
The coaster SHALL be registered as `rollercoaster` with its knobs, so the library lists it,
`build template=rollercoaster` builds it, the blueprint viewer serves it at
`/api/generated/rollercoaster`, and a group builds it by name ("jax rax build the rollercoaster
here", "build a roller coaster here height=20"). The button and lanterns SHALL go in after the
blocks (attachments).

#### Scenario: Group order
- **WHEN** the owner says "jax rax build the rollercoaster here"
- **THEN** the bots post a `rollercoaster` job whose ground layer (the platform and the station track's beds) replaces the block the owner stands on
