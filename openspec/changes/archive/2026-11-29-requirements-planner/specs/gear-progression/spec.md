## MODIFIED Requirements

### Requirement: Shield as soon as it can be made
A shield SHALL come in iron chain order (after the iron pickaxe and the bucket), first when safe mining asks for a shield before going deep, and as soon as the items ahead of it in the chain can't be had (the ingots then go to it). The gear need SHALL rank a shield that can be made now at 0.7.

#### Scenario: First ingot
- **WHEN** the bot has an iron pickaxe, 2 iron ingots, planks, no bucket and no iron to be had
- **THEN** upgrade_tools crafts a shield

#### Scenario: Exactly three ingots
- **WHEN** the bot has stone tools, 3 iron ingots and planks, and safe mining asks for nothing
- **THEN** it crafts the iron pickaxe first; the shield comes after the bucket

#### Scenario: Shield first for safe mining
- **WHEN** safe mining wants a shield or armour, the bot is not ready and has 1 ingot
- **THEN** the next goal is the shield
