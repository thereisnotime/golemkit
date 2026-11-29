## ADDED Requirements

### Requirement: Any reachable tree
Felling a tree SHALL climb out of a pit first, SHALL remember a tree it could not reach for `woodcutting.unreachableMinutes` and try the next nearest one, up to `woodcutting.treeTries` trees, and wood for a tool SHALL be looked for within 32 blocks and then 64.

#### Scenario: One tree up a cliff
- **WHEN** the nearest spruce is out of reach and an oak 20 blocks away is not
- **THEN** the bot fells the oak instead of failing on the spruce again
