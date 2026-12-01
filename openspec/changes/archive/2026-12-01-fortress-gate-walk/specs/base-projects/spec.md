## ADDED Requirements

### Requirement: Across the walls only through the gate
Once a base's gate is known, every walk to a fixed point on the other side of the walls SHALL go
through the gate first (in or out), and the base's shell (wall, lip, gate, levers) SHALL be
no-break and no-place for the pathfinder and the local planner, with nothing placed on the gate's
steps. When the lever behind an iron gate won't flip from the far side, the bot SHALL flip it from
the doorway, use this side's lever if the door shuts in its way, and otherwise leave the gate open
with a note; it SHALL never be left standing in the doorway.

#### Scenario: Leaving the fortress
- **WHEN** the bot inside the walls is sent to a point outside
- **THEN** it walks out through the gate, shuts it behind it, and digs no wall block

#### Scenario: The far lever refused
- **WHEN** the server refuses the use of the outside lever from inside the yard
- **THEN** the bot steps back into the doorway, turns it off from there and steps in, with the door shut
