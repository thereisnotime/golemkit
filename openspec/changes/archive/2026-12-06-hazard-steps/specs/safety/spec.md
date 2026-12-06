## ADDED Requirements

### Requirement: Burning is damage over time
The safety snapshot SHALL carry the seconds of burning ahead (`burningS`: 8 after fire, 15 after lava, none in water or with fire resistance), and the planner SHALL add a point of damage a second of it, within the horizon, to every option.

#### Scenario: Burning with a zombie close
- **WHEN** the bot burns with 8 s of fire left and a zombie 4 blocks off
- **THEN** every option expects at least 8 more damage than when not burning
