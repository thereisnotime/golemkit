## ADDED Requirements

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
