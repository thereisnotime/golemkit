## ADDED Requirements

### Requirement: A frozen night is not night for searching
The requirements world snapshot SHALL report no night when the day/night cycle is stopped, so searches out of sight are not held back for a morning that never comes; danger (hostiles about) SHALL still make walking cost more.

#### Scenario: Sheep out of sight at a frozen night
- **WHEN** the clock is stopped at midnight, the goal is wool and the sheep are out of sight
- **THEN** the plan searches for sheep instead of failing with "I don't go looking at night"
