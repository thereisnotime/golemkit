## ADDED Requirements

### Requirement: Bow, shield and ghasts in the safety planner
The safety planner's fight option SHALL know a bow or crossbow with arrows (with combat.ranged on): a shooter or flyer 5 or more blocks away SHALL be shot from where the bot stands when that kills it sooner than walking up (about 6 damage a shot, one every 1.2 s), and the pick SHALL say so (params.bow). Walking up to a shooter with a shield SHALL count 90% of its arrows as blocked. A ghast without a bow SHALL make fighting impossible.

#### Scenario: A bow at range
- **WHEN** one skeleton 16 blocks off shoots at the bot and it carries a bow and arrows
- **THEN** the planner's fight shoots it (params.bow) and costs no more than fighting it without the bow

#### Scenario: A ghast without a bow
- **WHEN** a ghast 14 blocks away has a line to a bot with no bow
- **THEN** fight is refused ("a ghast and nothing to shoot it with")

### Requirement: Quickest way out of sight
The safety planner's cover option SHALL hide the quickest way of a cover spot (its distance / 5 blocks per second), a wall where the bot stands (0.45 s per block, 0.6 s per pillar block) and digging in (the dig time + 0.35 s + 0.45 s per block around the hole), as found by ranged_defense, and SHALL name it (params.how: spot, wall, dig, or away when there is none). With no way to hide, or when the planner picks flee, the bot SHALL back off out of sight, sprinting, up to 24 blocks from where the shooting started (48 at 8 health or less), towards home when home lies within 100 degrees of straight away from the shooters. A cover spot where it is hit from range SHALL be left at once and not used again in that fight. With a shield it SHALL block an incoming arrow while backing off when at 12 health or less or facing at most 2 shooters, at most every 1.5 s. The rules SHALL be pure (safetyPlan's cover, wallSeconds, digInSeconds, fleePoint, shieldWhileFleeing).

#### Scenario: Three skeletons, stone sword
- **WHEN** three skeletons shoot at a bot with a stone sword, no armour and no shield, nothing to build or dig with, and the nearest cover is 9 blocks away
- **THEN** it walks to the cover instead of trading shots

#### Scenario: Three pillagers, cover 7 or 15 blocks off
- **WHEN** three pillagers shoot at a bot with stone tools, no armour and no shield, the nearest cover is 7 or 15 blocks away and a 2-block wall fits where it stands
- **THEN** it builds the wall there (params.how wall)

#### Scenario: Digging in
- **WHEN** the same bot has no blocks, may dig, and stands on dirt over stone with cover 15 blocks off
- **THEN** it digs in

#### Scenario: Nothing quick
- **WHEN** the same bot has no blocks, may not dig, and the nearest cover is 20 blocks away
- **THEN** it backs off out of sight, towards home when home lies away from the shooters

#### Scenario: Cover right there
- **WHEN** the same bot has cover 3 blocks away
- **THEN** it takes that cover

#### Scenario: Hit behind cover
- **WHEN** the bot is hit by an arrow while holding a cover spot
- **THEN** it leaves the spot and does not use it again

## MODIFIED Requirements

### Requirement: Ranged threats
Every bot with reflexes SHALL notice mobs that shoot at it (skeletons, strays, bogged, pillagers, witches, blazes, ghasts, drowned holding a trident) within 24 blocks with a line of sight, projectiles on course for it and hits from range, and ranged_defense SHALL do what the safety planner picks among fight, cover and flee: fight by shooting back with a bow or crossbow and arrows when the planner shoots, else by raising a shield and closing in, else by charging; cover by the quickest way out of sight the planner chose (a cover spot, a wall where it stands, digging in); flee and cover with no way to hide by backing out of range; eating only out of the shooters' sight. ranged_defense SHALL NOT have a fight-or-hide rule of its own. The reflex SHALL preempt whatever job runs. stay_safe and the reflexes SHALL start it with cover when the safety planner picks cover.

#### Scenario: Starving bot shot by a pillager while scouting
- **WHEN** a bot at food 0 walks on a find_food leg and a pillager with a line to it hits it with a bolt
- **THEN** the health drop counts as a ranged hit (not starvation), find_food is preempted and the bot answers the pillager

#### Scenario: Arrow on course
- **WHEN** an arrow is flying at the bot's body before it lands
- **THEN** the bot starts ranged_defense before the hit

#### Scenario: Patrol without armour
- **WHEN** three skeletons have a line to a bot with a stone sword, no armour and no shield
- **THEN** the planner does not pick fight; the bot hides behind a block, a wall or in a hole, or backs out of range

#### Scenario: Bow and arrows
- **WHEN** the planner picks fight against a skeleton 16 blocks away and the bot carries a bow and arrows
- **THEN** it shoots back instead of walking up

#### Scenario: Low health
- **WHEN** a skeleton has a line to the bot at 6 health
- **THEN** the bot goes behind cover and eats there, not in the open

#### Scenario: Bodyguard
- **WHEN** the bot escorts a player above 8 health
- **THEN** stay_safe leaves archers to protect

## REMOVED Requirements

### Requirement: Graded gear
**Reason**: the fight-or-hide decision against shooters is the safety planner's; it scores armour, shield, weapon, bow and health itself.
**Migration**: none; gearScore stays for recovery and the requirements driver.

### Requirement: Heavy fire
**Reason**: replaced by Quickest way out of sight (the planner's cover picks the quickest way to hide; backing off is its flee).
**Migration**: none.
