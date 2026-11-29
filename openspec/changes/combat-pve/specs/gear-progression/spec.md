## ADDED Requirements

### Requirement: Shield as soon as it can be made
When a shield is part of the gear target and the bot has no shield, an iron ingot and 6 planks of any kind, the tool upgrade SHALL craft the shield before other iron items, unless that ingot is needed for the next item in line right now (it can afford that item and has no ingot to spare). The gear need SHALL rank a shield that can be made now at 0.7.

#### Scenario: First ingot
- **WHEN** the bot has stone tools, 1 iron ingot and 6 birch planks
- **THEN** upgrade_tools crafts a shield

#### Scenario: Exactly three ingots
- **WHEN** the bot has stone tools, 3 iron ingots and planks
- **THEN** it crafts the iron pickaxe first and the shield with the next ingot
