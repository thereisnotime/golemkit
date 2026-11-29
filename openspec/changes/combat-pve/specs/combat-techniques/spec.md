## ADDED Requirements

### Requirement: Stand against one or two slow melee mobs
With `retreat.standGround` on, when every hostile within 8 blocks is a slow melee mob (zombie, zombie villager, husk, drowned on land; not a baby) and there are at most `retreat.standMobs` of them, the bot SHALL estimate the damage of killing them in turn with its best carried weapon (bare hands with `retreat.standFists`) and the damage of running (hits as it turns in reach, more when it is too hungry to sprint or cornered), and SHALL fight when the fight leaves at least `retreat.standMargin` health or costs no more than running. Standing SHALL override the risk-based retreat and its floor, `reflexes.retreatBelow`, `retreat.avoidOpen`, the underground climb-out and the ranged reflex's cover.

#### Scenario: Zombie villager at 5 health, starving
- **WHEN** the bot has 5 health, food 0, no armour and a stone sword, and a zombie villager is in reach
- **THEN** it fights the zombie villager instead of leaving the fight

#### Scenario: Two zombies at 11 health
- **WHEN** the bot has 11 health, full food and a stone sword, and two zombies are in reach
- **THEN** it fights them instead of pillaring or sprinting away

#### Scenario: Two zombies bare-handed
- **WHEN** the bot has 12 health and no weapon, and two zombies are in reach
- **THEN** the stand rule does not hold it and the retreat rules decide

#### Scenario: A skeleton in sight as well
- **WHEN** a zombie is in reach and a skeleton with a line of sight is within 8 blocks
- **THEN** the stand rule has no opinion

### Requirement: No sprint escape when too hungry to sprint
The sprint escape route SHALL be refused when food is 6 or less and a melee mob is within 3 blocks.

#### Scenario: Food 0
- **WHEN** the bot leaves a fight at food 0 with a zombie villager 1.5 blocks away
- **THEN** sprint is skipped with "too hungry to sprint"

### Requirement: Creeper watch during any action
With `combat.creeper.enabled` on, the reflexes SHALL check the nearest creeper every 250 ms whatever action runs, except a fight (defend, attack, protect) that is not running an escape route. A lit creeper within 6 blocks SHALL be run from until 7 blocks away, the fuse is out or it exploded, or faced behind a shield when the rest of the fuse is too short to get away and a shield is available. A creeper that is not lit within `combat.creeper.range` SHALL be hit (defend), baited or led away according to `combat.creeper.technique`. A lit creeper in blast range, or one within 3.5 blocks, SHALL take the body from any reflex but `water_bucket`, including climb_out and retreat. A creeper 2 or more blocks below a bot climbing out SHALL be ignored.

#### Scenario: Climbing out of a cave
- **WHEN** a creeper walks up to 3 blocks at the same level while climb_out runs
- **THEN** the watch takes over at once instead of the climb continuing

#### Scenario: Lit fuse while mining
- **WHEN** a creeper's fuse lights 4 blocks away while the bot mines
- **THEN** the bot runs until it is 7 blocks off or the creeper has exploded

### Requirement: Creeper technique
`combat.creeper.technique` SHALL choose how a creeper that is not lit is handled: `hit` (sprint hits with knockback, backing off from a swell), `bait` (close in until the fuse starts, then stand at `combat.creeper.baitDistance`, past the 6-block blast and inside the 7 blocks where the fuse stops), or `auto`: hit with a weapon of at least `combat.creeper.minWeaponDamage` and health of at least `combat.creeper.hitMinHealth`, bait otherwise. Within `combat.creeper.baseRadius` of home it SHALL never bait: it hits with any weapon, or bare-handed keeps the creeper 7+ blocks away.

#### Scenario: Bare hands away from home
- **WHEN** a creeper walks up to a bot with no weapon 100 blocks from home
- **THEN** the bot baits it and the creeper explodes more than 6 blocks from it

#### Scenario: Bare hands at home
- **WHEN** the same happens 10 blocks from home
- **THEN** the bot does not bait it and keeps it 7 or more blocks away

### Requirement: Eat before a fight
With `combat.eatBeforeFight` on, `defend` SHALL eat before engaging when it has food and food is 6 or less with the nearest mob 5+ blocks away, or health is below 20 and food below 18 with the nearest mob 8+ blocks away. In a lull inside a fight it SHALL eat at food 6 or less even at full health.

#### Scenario: Starving with a zombie 6 blocks off
- **WHEN** defend starts at food 4 with bread in the inventory and the zombie 6 blocks away
- **THEN** it eats the bread before fighting

### Requirement: Hazard blocks
Powder snow (unless leather boots are worn), lava, fire, magma, campfires, cactus, berry bushes, wither roses and cobwebs SHALL be hazards: the pathfinder SHALL add a large cost to a step into, onto or under one, `pillar` and the pillar and bunker escape routes SHALL refuse to start in or on one (always in powder snow, where a block can't be placed), and when the bot has been in one (feet or head) for a second the reflexes SHALL run `leave_hazard` to the nearest safe standable cell within 4 blocks, taking the body from any reflex but water_bucket and air.

#### Scenario: Fleeing into powder snow
- **WHEN** the bot stands in powder snow during defend with zombies around
- **THEN** it does not try to pillar there and steps out to safe ground within a second or two
