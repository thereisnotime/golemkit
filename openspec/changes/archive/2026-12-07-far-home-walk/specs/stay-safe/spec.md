## ADDED Requirements

### Requirement: No walk home past the horizon
The safety planner SHALL refuse going home when the walk (distance x `walkFactor` at walking speed) takes longer than its horizon (60 s by day, until dawn up to `nightHorizon` at night), with the reason; the walk to such a home is head_home's.

#### Scenario: Home thousands of blocks away at night
- **WHEN** it is night with no mob near and home is 3803 blocks away
- **THEN** stay_safe shelters instead of going home
