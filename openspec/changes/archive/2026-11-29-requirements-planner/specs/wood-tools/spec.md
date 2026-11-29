## MODIFIED Requirements

### Requirement: Planks of one kind
Recipes that take a tag (sticks, crafting tables, chests, tools) SHALL count any mix of planks; recipes with one kind (stairs, slabs, boats) SHALL take that kind. Before crafting, the bot SHALL craft planks from its logs when it is short.

#### Scenario: Mixed planks and logs
- **WHEN** the bot holds 1 oak plank, 1 spruce plank, 8 spruce logs and no sticks, and needs 4 sticks
- **THEN** it crafts the sticks from the two planks

#### Scenario: Mixed planks only
- **WHEN** the bot holds 1 oak plank, 1 spruce plank, no logs, a wooden pickaxe and cobblestone
- **THEN** the next upgrade step is to craft sticks, then the stone pickaxe

### Requirement: Wood for tools
When the next upgrade needs wood, the requirements planner SHALL take logs or planks from the bot's own chests when container memory says they are there, else plan to chop the nearest reachable tree (or search for one). When felling fails, upgrade_tools SHALL fail with data.need = 'wood'.

#### Scenario: Wood in the chest
- **WHEN** an own chest 10 blocks away holds spruce logs and the bot needs sticks
- **THEN** it takes logs from the chest and crafts the tool

### Requirement: Iron and gear from its chests
What its own and configured chests near home hold (container memory) SHALL be part of the planner's world: cobblestone, iron ingots, raw iron, coal, charcoal, diamonds, a shield and armour pieces SHALL be taken when that is the cheapest way to the next goal, and armour and a shield SHALL be put on after the run.

#### Scenario: Ingots in the second chest
- **WHEN** the bot has stone tools, no ore in sight, and its chest by home holds 9 iron ingots
- **THEN** keep_tools_upgraded runs, takes the ingots and crafts iron tools

### Requirement: Any reachable tree
Felling a tree SHALL climb out of a pit first, SHALL remember a tree it could not reach for `woodcutting.unreachableMinutes` and try the next nearest one, up to `woodcutting.treeTries` trees. The planner SHALL NOT count remembered unreachable trees and SHALL skip a tree kind whose felling failed for `requirements.avoidMinutes`.

#### Scenario: One tree up a cliff
- **WHEN** the nearest spruce is out of reach and an oak 20 blocks away is not
- **THEN** the bot fells the oak instead of failing on the spruce again
