## ADDED Requirements

### Requirement: Category-first fixes
Every autonomy brief SHALL carry the problem's category (movement, safety, needs or other, guessed from the detector's kind and words) and standing rules that require the agent to confirm the category, fix the problem inside that category's planner instead of adding a special-case behaviour, add or extend a randomized scenario generator for the category, and explain in the commit how the fix covers the category. The rule against admin commands SHALL name scenario setup on the local test server as its only exception.

#### Scenario: A stuck bot without planks
- **WHEN** a run starts on "stuck: no planks"
- **THEN** the brief names the category needs and asks for the fix in the needs planner with a needs scenario generator

### Requirement: Scenario gate
With `autonomy.scenarios.enabled`, after the check passes a run SHALL play the problem category's scenarios against the local test server with its worktree as the bot and SHALL NOT commit (outcome `scenarios_failed`, worktree kept) when that category's pass rate drops more than `autonomy.scenarios.maxDrop` below the instance's baseline. Without a test server the gate SHALL be skipped and noted unless `autonomy.scenarios.requireServer`; a problem of category other SHALL skip it.

#### Scenario: A fix that breaks other movement
- **WHEN** an agent's movement fix passes the check but the movement pass rate falls from 75% to 25%
- **THEN** the run ends scenarios_failed and nothing is committed or pushed
