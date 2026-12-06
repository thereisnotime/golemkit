# ice-palace Specification

## Purpose
TBD - created by archiving change ice-palace. Update Purpose after archive.

## Requirements

### Requirement: Ice palace design
The palace design SHALL be deterministic and symmetric, use no blocks that fall, keep every block held to the ground through other blocks, light every surface a mob could spawn on and every cell reachable on foot, keep plain ice out of block light 12 or more, and let the keep hall be walked to from the foot of the staircase.

#### Scenario: Default palace
- **WHEN** the palace is designed with the default options
- **THEN** it is 61 by 61 with spires about 70 blocks above the ground and the validator reports no problems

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
