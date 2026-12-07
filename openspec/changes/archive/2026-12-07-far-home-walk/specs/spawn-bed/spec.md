## ADDED Requirements

### Requirement: Spawn bed after a far respawn
While home is more than a day's walk away, keep_spawn_bed SHALL wait instead of walking home to use or place the bed, and its back-off SHALL end when the bot gets back within a day's walk of home, so the respawn point is set at home soon after head_home brings it back.

#### Scenario: Back home after a far respawn
- **WHEN** the bot respawned 3803 blocks away and head_home walked it home
- **THEN** keep_spawn_bed clicks or places its bed at home and the respawn point is there
