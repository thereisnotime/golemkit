## ADDED Requirements

### Requirement: A shovel on snowy ground
The requirements planner SHALL know a `shovel` goal (a wooden shovel or better) in the survival band. On snowy ground (snow layers, snow blocks or powder snow within 6 blocks: `ReqWorld.snowy`) a goal list that has `shelter` SHALL get `shovel` right after it (`terrainGoals`, pure), since snow dug by hand drops nothing and with a shovel it drops snowballs that make a snow block to seal a dug shelter; meet_needs SHALL plan with that list.

#### Scenario: Snowy ground
- **WHEN** the bot is on snowy ground with the default goals
- **THEN** a shovel comes right after the shelter blocks, and with planks to hand the plan is sticks then a wooden shovel

#### Scenario: Other ground
- **WHEN** there is no snow around
- **THEN** the goal list is unchanged
