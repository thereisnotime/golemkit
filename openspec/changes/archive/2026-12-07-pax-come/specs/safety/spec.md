## ADDED Requirements

### Requirement: No shelter that changes nothing
The planner SHALL NOT pick walling itself in when nothing is open around the bot (feet, head and roof all solid): it is refused as "walled in already where it stands", and the `shelter` action's walling in SHALL fail when there is nothing to place. Waterlogged blocks, kelp, seagrass and bubble columns at the feet SHALL count as being in water.

#### Scenario: A closed cell with water in it
- **WHEN** the bot stands at full health at night in a closed 1x2 cell with water at its feet and a skeleton 5 blocks off
- **THEN** shelter by walling in is not picked, and the bot does not retreat into the same cell every minute

### Requirement: A retreat counts for the no-progress guard
A `retreat` the reflexes start SHALL be noted for the no-progress guard as the safety option of the route it took (shelter, go_home, flee), so retreating the same way with nothing changed is passed over like any other option.

#### Scenario: The same 0-block shelter three times
- **WHEN** retreat sheltered three times in a row in the same spot with the same skeleton about and the same health
- **THEN** the planner passes over shelter for the cooldown

### Requirement: A player's command before a calm retreat
The reflex referee SHALL NOT let `retreat` or `ranged_defense` take the body from a player's command while health is 16 or more and nothing hurt the bot for 10 seconds. A hit, lower health or an urgent case gives the reflex the body again; fighting back a mob on it, getting air, the water bucket and the creeper watch are never held back.

#### Scenario: The owner calls during a skeleton stand-off
- **WHEN** the owner says "come here" at full health with a skeleton close that has not hurt the bot
- **THEN** the come goes on instead of a retreat taking over
