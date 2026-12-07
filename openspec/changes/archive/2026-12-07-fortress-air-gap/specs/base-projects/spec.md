## ADDED Requirements

### Requirement: The fortress keeps an air gap round its walls
The stock fortress SHALL keep air round the outside of its outer walls and towers so nothing next
to them lets a mob jump onto a wall or climb over it: every column outside the walls within
`settings.fortress.clearance` blocks (default 2, corners included, 0 or false turns it off) SHALL be
air from the layer above the fortress's ground layer up to `settings.fortress.clearanceAbove` blocks
(default 2) above the highest block of the fortress next to it. Cells the fortress plans there (the
spider lip, the gate torches) SHALL keep their block. The ground layer and what is under it SHALL
stay, so the gap is not a moat and the gate is reached on foot. The fortress SHALL keep its centre,
so an older fortress at the same origin still lines up. The base project `clearance` (after the
walls) SHALL dig out what stands in the gap: natural blocks, leaves, the bot's own blocks and tree
trunks; somebody's build there SHALL be left alone and named in the project's note.

#### Scenario: Dirt piled against the wall and a tree by it
- **WHEN** the fortress walls stand, dirt is heaped one block from the west wall and an oak grows two blocks out with its leaves over the merlons
- **THEN** the clearance project lists those blocks and digs them out, and the ground under them stays

#### Scenario: Someone's block in the gap
- **WHEN** a player's planks stand one block out from the wall
- **THEN** the clearance project leaves them alone and says so in its note

#### Scenario: Gap turned off
- **WHEN** settings.fortress.clearance is 0
- **THEN** the fortress is the 21x21 file design with no air cells and the clearance project has nothing to do
