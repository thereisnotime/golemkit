## ADDED Requirements

### Requirement: Closed cell scenario
The safety category SHALL have `walled_skeleton`: night, full health in a closed 1x2 cell on the ground (stone or glass, dry or with water at its feet), 16 cobblestone, a sword or not, a helmeted skeleton 4 to 7 blocks out; it passes when alive at 150 s with at most 2 `retreat` and 2 `shelter` starts.

#### Scenario: The retreat loop
- **WHEN** the bot retreats a third time during walled_skeleton
- **THEN** the run fails at once
