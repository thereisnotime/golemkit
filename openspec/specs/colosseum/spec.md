# colosseum Specification

## Purpose
A parametric Roman colosseum as a generated design, built by the big-build section loop in creative.

## Requirements

### Requirement: Colosseum design
The colosseum design SHALL be deterministic and symmetric west to east when intact, use only
1.21.1 blocks, rest every sand block on a block, keep every block held to the ground through
other blocks, light every surface a mob could spawn on and every cell reachable on foot, and let
the arena, the top walkway and the roof be walked to from the steps of the south main gate,
and leave no place to stand (6 cells or more of floor) that cannot be walked to from there.

#### Scenario: Default colosseum
- **WHEN** the colosseum is designed with the default options
- **THEN** it is 95 by 79 with three arcaded storeys and an attic, about 38k blocks, and the validator reports no problems

#### Scenario: Knobs
- **WHEN** it is designed at scale 0.75 to 1.5, with the hypogeum, ruined, or without masts
- **THEN** the validator reports no problems, and with the hypogeum its corridors can be walked to as well

#### Scenario: Every place to stand is reachable
- **WHEN** it is designed at any scale from 0.75 to 1.5 or with any knob
- **THEN** every floor you could stand on can be walked to from the main gate: the axial passage ceilings in the hollow under the seats are slabs, the attic window sills are upside-down stairs, and the flight up to the roof leaves a ledge round its stairwell where the outer wall is one block thick

### Requirement: Colosseum as a generated design
The colosseum SHALL be registered as the generated design `colosseum` with its knobs, so the
blueprint library lists it, a big build in creative runs it as a build job through the section
loop, and the blueprint viewer shows it.

#### Scenario: Build job
- **WHEN** an owner asks a creative builder to `build template=colosseum`
- **THEN** it runs as a build job that `build_status` and `build_job` control, and `build_job change scale=0.8` re-makes it with the new knob
