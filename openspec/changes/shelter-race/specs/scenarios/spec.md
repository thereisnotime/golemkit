## ADDED Requirements

### Requirement: Scenario mobs only
The driver SHALL build a scenario by day and kill the entities that spawned in its area while the bot was put in place, before the real bot joins, so every mob in a scenario is the scenario's own.

#### Scenario: Night scenario setup
- **WHEN** a night scenario is set up
- **THEN** no naturally spawned mob is in its area when the bot starts
