# brasilia-cathedral Specification

## Purpose
A parametric Cathedral of Brasília (after Oscar Niemeyer) as a generated design, built by the big-build section loop in creative.

## Requirements

### Requirement: Cathedral of Brasília design
The cathedral design SHALL be deterministic and symmetric west to east across the crown, use only
1.21.1 blocks and no blocks that fall, keep every block held to the ground through other blocks
and placeable bottom-up (a block under it or beside it in its own layer), light every surface a
mob could spawn on and every cell reachable on foot, give walked stairs two free cells above,
keep the pool water enclosed, let the nave and the baptistery be walked to from the plaza, and
leave no place to stand (6 cells or more of floor) that cannot be walked to from there.

#### Scenario: Default cathedral
- **WHEN** the cathedral is designed with the default options
- **THEN** it is 96 by 87 and 44 high with a 16-rib crown about 60 across, about 24k blocks, and the validator reports no problems

#### Scenario: Knobs
- **WHEN** it is designed at scale 0.6 to 1.5, without the pool, bell tower or statues, or with clear glass
- **THEN** the validator reports no problems

#### Scenario: Every place to stand is reachable
- **WHEN** it is designed at any scale from 0.6 to 1.5 or with any knob
- **THEN** every floor you could stand on can be walked to from the plaza; the lintel of the portal at the head of the ramp is capped with slabs, not a ledge

### Requirement: Cathedral as a generated design
The cathedral SHALL be registered as the generated design `brasilia_cathedral` with its knobs, so
the blueprint library lists it, a big build in creative runs it as a build job through the
section loop, and the blueprint viewer shows it.

#### Scenario: Build job
- **WHEN** an owner asks a creative builder to `build template=brasilia_cathedral`
- **THEN** it runs as a build job that `build_status` and `build_job` control, and `build_job change scale=0.8` re-makes it with the new knob
