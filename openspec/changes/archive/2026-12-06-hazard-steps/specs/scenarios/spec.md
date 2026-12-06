## ADDED Requirements

### Requirement: Lava scenarios
Scenario setup SHALL take `noFire`: burning, or a feet or head cell in lava, fails the run at once. The safety category SHALL have `lava_fight` (a zombie fight with the bot between the mobs and a lava stream or pool edge) and `lava_flee` (low health, zombies, lava beside or across the flee line), passing when alive at the limit without ever burning or entering lava.

#### Scenario: Walking into the lava stream
- **WHEN** the bot steps into the lava during lava_fight
- **THEN** the run fails with "entered lava at x y z"
