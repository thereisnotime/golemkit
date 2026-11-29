## REMOVED Requirements

### Requirement: Night hysteresis
**Reason**: Going home at night is a scored option; the running option sticks (`safety.stick`) and home counts within stay_safe's homeRange.
**Migration**: none; homeRange stays.

### Requirement: go_home back-off
**Reason**: Moved into safety: Everyone asks the planner (the same 60 s doubling back-off, while the planner picks something else meanwhile).
**Migration**: none.

## MODIFIED Requirements

### Requirement: Ranged threats
Every bot with reflexes SHALL notice mobs that shoot at it (skeletons, strays, bogged, pillagers, witches, blazes, ghasts, drowned holding a trident) within 24 blocks with a line of sight, projectiles on course for it and hits from range, and ranged_defense SHALL answer by health and gear: shoot back with a bow or crossbow and arrows, raise a shield and close in, charge a lone shooter when healthy and armed, or take cover behind a block and back out of range when there is none, eating only out of the shooters' sight. The reflex SHALL preempt whatever job runs. stay_safe and the reflexes SHALL start it with cover when the safety planner picks cover.

#### Scenario: Starving bot shot by a pillager while scouting
- **WHEN** a bot at food 0 walks on a find_food leg and a pillager with a line to it hits it with a bolt
- **THEN** the health drop counts as a ranged hit (not starvation), find_food is preempted and the bot answers the pillager

#### Scenario: Arrow on course
- **WHEN** an arrow is flying at the bot's body before it lands
- **THEN** the bot starts ranged_defense before the hit

#### Scenario: Patrol without armour
- **WHEN** three pillagers have a line to a bot with a sword and a shield but no armour
- **THEN** it takes cover behind a block if one is within 8 blocks, else builds cover if it can, else backs out of range

#### Scenario: Bow and arrows
- **WHEN** one skeleton 12 blocks away shoots at a healthy bot that carries a bow and arrows
- **THEN** it shoots back

#### Scenario: Low health
- **WHEN** a skeleton has a line to the bot at 6 health
- **THEN** the bot goes behind cover and eats there, not in the open

#### Scenario: Bodyguard
- **WHEN** the bot escorts a player above 8 health
- **THEN** stay_safe leaves archers to protect

### Requirement: Graded gear
The fight-or-hide decision against 3 or more shooters (or a patrol of 3+) SHALL use a gear score from 0 to 100 made of armour points (up to 35), a shield (20), the best melee weapon's damage (up to 15), a bow or crossbow with arrows (up to 15, nothing without arrows) and health (up to 15). The bot SHALL fight when the score reaches 65 for 3 shooters plus 5 for each one more, and hide otherwise.

#### Scenario: Iron and a shield against four
- **WHEN** four pillagers have a line to a bot at full health with iron armour, a shield and an iron sword
- **THEN** it raises the shield and closes in

#### Scenario: The same gear against five, or hurt
- **WHEN** five pillagers have a line to that bot, or four do and it is at 14 health
- **THEN** it hides

#### Scenario: A bow without arrows
- **WHEN** the bot carries a bow but no arrows
- **THEN** the bow adds nothing to its gear score
