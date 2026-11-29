## MODIFIED Requirements

### Requirement: Fight or get away by the numbers
Fighting SHALL be scored for any mix of mobs (nearest first, the best carried weapon's damage and cooldown, each mob hitting from arrival until it dies, melee swings landing `safety.landed`, shooters with a line 70%, flyers twice as long to kill, a creeper's blast times the chance it swells in reach). Fleeing SHALL cost `safety.turnHits` hits from each mob in reach, one more each when too hungry to sprint (food 6 or less), arrows until out of range and a hit from each mob that follows, SHALL add the share of swings melee mobs land from when the room runs out when there are less than 16 blocks of open ground to run on away from them (`runRoom`: walls, water and drops stop it), and SHALL be refused when a mob that outruns the bot is within 12 blocks. Cover SHALL only be scored against shooters with a line to the bot and SHALL count melee mobs that keep hitting it there.

#### Scenario: Zombies in reach with a sword
- **WHEN** one or two zombies are in reach of a bot with a stone sword at 5 health or more, whatever its food
- **THEN** it fights instead of turning its back

#### Scenario: Walled yard
- **WHEN** three zombies come at a bot at 7 health with bare hands and 6 blocks of room to run
- **THEN** running costs more than in the open and is not the pick

#### Scenario: Vindicator
- **WHEN** a vindicator is 3 blocks off
- **THEN** fleeing is refused because it would catch the bot

#### Scenario: Skeleton and a zombie on it
- **WHEN** a skeleton shoots at a bot without a shield and a zombie is in reach
- **THEN** it does not hide in cover

#### Scenario: Skeleton by day
- **WHEN** a skeleton shoots at a healthy bot by day with cover 4 blocks off
- **THEN** it takes cover until the skeleton burns

#### Scenario: Bodyguard
- **WHEN** the bot escorts a player at night far from home, or three zombies come at it at full health while escorting
- **THEN** it stays with the player and fights

## ADDED Requirements

### Requirement: Reflexes leave the planner's pick alone
When the running action is what stay_safe runs for a safety option (shelter, go_home, flee, sleep, eat, defend) and the planner, with the stick for the running option, still picks that option, the reflexes SHALL NOT start another action for the mobs around.

#### Scenario: Digging in with a zombie coming
- **WHEN** stay_safe is digging in at night and a zombie comes within 4 blocks while the planner still picks shelter
- **THEN** the dig goes on instead of the defend reflex stopping it

### Requirement: Sheltered until dawn
Carrying on SHALL be scored as being in the open at night or in the dark, wherever the bot stands, since the behaviours that take the body over walk out of a shelter; holding while sealed in SHALL NOT be refused for mobs outside. Sealed in at night, the planner SHALL pick holding with a behaviour score above the work behaviours until dawn.

#### Scenario: Needs pending in a sealed hole
- **WHEN** the bot is sealed in a hole at night with no bed, food 12 and sheep 40 blocks off
- **THEN** stay_safe holds it there until dawn instead of meet_needs or keep_fed walking it out
