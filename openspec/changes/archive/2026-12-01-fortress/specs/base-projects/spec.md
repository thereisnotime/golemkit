## ADDED Requirements

### Requirement: Blueprints shape their own projects
A base blueprint MAY give its working order (`meta.order`), draw its farm plot (`meta.plotGlyphs`)
and mark stages worked from inside the walls (`inside`). Base projects SHALL use that order over
the default, keep exactly the drawn plot for `farm_plot`, walk in through the gate before an inside
stage, find the gate among several doors (the one between the yard and the outside), and take the
interior from the floor's own layer. Generated blueprints registered in code SHALL be found by name
like library ones.

#### Scenario: The generated keep
- **WHEN** the base template is `keep` and the fortress run anchored it
- **THEN** the walls come first, then lights, the yard, the farm fence and the drawn 9x9 plot, then the house

### Requirement: No waiting for a dawn that never comes
At a night that never ends (the day/night cycle stopped), base projects SHALL not hold back the
projects outside the walls; the safety planner keeps the bot alive.

#### Scenario: Frozen night, walls not built
- **WHEN** the clock is stopped at night and the walls are not finished
- **THEN** the next step is still work on the walls
