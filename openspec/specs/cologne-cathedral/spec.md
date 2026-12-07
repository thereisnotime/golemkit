# cologne-cathedral Specification

## Purpose
A parametric Cologne Cathedral (the Kölner Dom) as a generated design, our own (no schematic copied), built by the big-build section loop in creative and by a group from the work board.

## Requirements

### Requirement: Cologne Cathedral design
The cathedral design SHALL be deterministic and symmetric across its long axis, keep the real
proportions at scale 1 (a metre a block: 144 long, the transept 86 across, the nave and four
aisles 45 across, the vault 43 high, the roof ridge at 61, the twin west towers 157 high), put
the west front with the towers at the design's front (south as drawn, so `facing` turns the
towers to face that way), make the towers the tallest part, use only 1.21.1 blocks a hand
builder can place (no water, heads, falling blocks or entities), keep every block held to the
ground through other blocks and placeable bottom-up (a block under it or beside it in its own
layer), light every surface a mob could spawn on and every cell reachable on foot, give walked
stairs two free cells above, let the nave, the choir and both tower halls be walked to from the
plaza, and leave no place to stand (6 cells or more of floor) that cannot be walked to from
there. Layer 0 is footing (natural ground counts) and layer 1 the floor and the plaza: the
design's ground layer is 1.

#### Scenario: Default cathedral
- **WHEN** the cathedral is designed with the default options (scale 0.6)
- **THEN** it is 61 by 97 and 98 high with towers 94 high, about 37k blocks, and the validator reports no problems

#### Scenario: Real size
- **WHEN** it is designed at scale 1
- **THEN** it is 95 by 156 and 161 high (the towers' finials at 157 above the floor, under the build limit with the ground at y 62), about 137k blocks, and the validator reports no problems

#### Scenario: Knobs
- **WHEN** it is designed at scale 0.5 to 1, without spires, without flying buttresses or without the interior
- **THEN** the validator reports no problems; without spires the towers end at the octagon and are still the tallest part

#### Scenario: Hollow nave
- **WHEN** it is designed with the interior
- **THEN** the nave is open from the floor to the vault, the walls are a few blocks thick at most, and the floor has hidden lights

### Requirement: Cologne Cathedral as a generated design
The cathedral SHALL be registered as the generated design `cologne_cathedral` with its knobs
(scale, spires, buttresses, interior), so the blueprint library lists it, a big build in
creative runs it as a build job through the section loop, a group builds it by name, and the
blueprint viewer shows it.

#### Scenario: Group order by name
- **WHEN** the owner says "jax rax gex build cologne here" to a group whose own design is the Brasília cathedral (words "cathedral", "brasilia")
- **THEN** the bots post a `cologne_cathedral` job at the owner's feet with its own knob defaults, while "build the cathedral here" still means the group's own design
