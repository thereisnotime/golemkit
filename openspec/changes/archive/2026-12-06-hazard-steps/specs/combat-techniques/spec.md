## ADDED Requirements

### Requirement: Step guard on every steered step
Movement keys outside the pathfinder SHALL go through one helper (`drive`/`halt`, `src/skills/steer.ts`), and `just check` SHALL fail on a direct `setControlState` or `clearControlStates` elsewhere in `src/`. While a movement key is held through it, the step guard (`src/skills/stepGuard.ts`) SHALL run every physics tick on the direction the keys move the bot, 1 block ahead walking and 2 sprinting or jumping, and SHALL refuse a step into or onto a hazard block, a drop onto or through one or into the void or past the health margin, unloaded cells, and a cell within 1 block of lava unless the bot already stands by more lava. A refused step SHALL turn to the closest safe direction within 90 degrees without turning the head, or stop; the keys asked for SHALL come back when the way is clear. In a hazard already, every move SHALL be allowed.

#### Scenario: Fighting beside a lava stream
- **WHEN** the bot backs off or strafes during a fight and the next cell is within a block of flowing lava
- **THEN** it does not step there: it strafes the other way or stops

#### Scenario: Lava under a drop
- **WHEN** the escape sprint's line runs off a 1 block ledge with lava below
- **THEN** the guard refuses the step and the sprint turns aside

#### Scenario: Safe ground
- **WHEN** nothing dangerous is within reach
- **THEN** the keys are pressed exactly as asked
