# ice-palace Specification

## Purpose
TBD - created by archiving change ice-palace. Update Purpose after archive.

## Requirements

### Requirement: Ice palace design
The palace design SHALL be deterministic and symmetric, use no blocks that fall, keep every block held to the ground through other blocks, light every surface a mob could spawn on and every cell reachable on foot, keep plain ice out of block light 11 or more (vanilla melts ice where block light > 11 minus its light block of 1), let every block be placed bottom-up (a block under it or beside it in its own layer), and let every place a player can stand be walked to from the foot of the staircase: the wall walk all round (through the corner towers and passages in the gate towers), each corner tower's floors up to its lookout, the keep hall, the podium, both roof terraces on every side, the second and third tiers and the balcony. Where a tier is too small for stairs its roof is no terrace (a slope with a railing) rather than one nobody can reach; the crown's roof slopes up to the spire.
The corner towers' spirals and the keep's wall stairs SHALL be quartz stairs on a block, each facing the way you walk onto it from the step before (the first faces the next step, the top one is a full block), so no step needs a jump. On a diagonal stretch of the wall walk the inner cell of each step SHALL be part of the walk, so no cell of the walk touches the next only at a corner.

#### Scenario: Default palace
- **WHEN** the palace is designed with the default options
- **THEN** it is 61 by 61 with spires about 70 blocks above the ground and the validator reports no problems

#### Scenario: No place to stand that cannot be walked to
- **WHEN** the palace is designed at any scale from 0.35 to 1.25
- **THEN** no group of 6 or more floor cells (not stairs, slabs, glass or spire cones) is left out of the cells walkable from the staircase, and every named place (wall walk, tower floors, keep floors, terraces, balcony) is among them

#### Scenario: Round a tower corner
- **WHEN** a tower spiral turns a corner of its ring
- **THEN** the stair after the turn faces the way you come onto it, so you step onto its low half

#### Scenario: Diagonal wall walk
- **WHEN** the curtain wall runs diagonally across the terrace
- **THEN** every cell of the wall walk there shares a side with the next one

#### Scenario: Cut-off terrace
- **WHEN** the flights up the hall are taken out of a design
- **THEN** the validator reports the areas you can stand on that cannot be walked to, and the second tier and the balcony among the places that cannot be walked to

#### Scenario: Scaled palace
- **WHEN** the palace is designed at scale 0.35 to 1.25
- **THEN** the validator reports no problems

### Requirement: Big builds in sections
A big build SHALL run in creative only, in sections bottom-up that each fit one creative stock, save finished sections so it resumes after a restart, and recheck every section at the end.

#### Scenario: Survival
- **WHEN** the bot is asked to build the palace in survival
- **THEN** it refuses and says it needs creative or about N blocks

#### Scenario: Resume
- **WHEN** a palace build stops after some sections
- **THEN** building again continues at the first unfinished section

### Requirement: Palace site
Scouting SHALL only propose a square that is mostly snowy biome, flat within the spread, without deep dips, water, many trees, player-made blocks, protection or other players, away from world spawn, the avoid list and other bots' homes, and SHALL wait for the owner's yes before building.

#### Scenario: Owner says no
- **WHEN** the owner answers no to a proposed site
- **THEN** scouting goes on from the next ring point and proposes another site
