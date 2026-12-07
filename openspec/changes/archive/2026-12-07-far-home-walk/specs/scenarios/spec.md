## ADDED Requirements

### Requirement: Home far away scenarios
The movement generators SHALL include `home_far`: home 2000 to 6000 blocks away in a random direction, no task. By day the bot SHALL set out towards home on its own within 150 s; at dusk it SHALL start no leg and be under cover near where it stood once night is in; more than 3 go_home starts SHALL fail the run.

#### Scenario: Far home by day
- **WHEN** the bot joins at noon 4000 blocks from home
- **THEN** it passes within 20 blocks of a point 56 blocks towards home within 150 s
