## ADDED Requirements

### Requirement: Out of the fire, into water
Burning out of the fire block with no water bucket, the reflexes SHALL run `leave_hazard` at once when water is within 4 blocks (it heads into it) or fire or lava is within 2 (it heads for standable ground 2 or more blocks from any).

#### Scenario: Burning by a lava stream with a pond close
- **WHEN** the bot burns beside lava with water 3 blocks off and no bucket
- **THEN** it walks into the water

### Requirement: Bunker never digs by lava
`bunker` SHALL look again before every block it digs and SHALL stop before a block with lava on any side, below, above or diagonally beside it, or with lava at the opening by then.

#### Scenario: Lava beside the second block
- **WHEN** the second block down has lava beside it
- **THEN** the bunker stops digging there
