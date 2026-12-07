# stay-safe Specification

## Purpose
How stay_safe and go_home decide the bot is home at night, how the bot deals with mobs shooting at it, and how the NPC controller keeps a flickering behaviour from restarting every few seconds.

## Requirements

### Requirement: Home measured with vertical slack
The bot SHALL count as home when its distance to the middle of the home block, counting only the part of the height difference beyond 3 blocks, is within the range (`homeOffset` in `src/skills/navigation.ts`); `go_home` SHALL succeed at once without pathing when the bot is already within its range by that measure.

#### Scenario: Inside the base, a floor up
- **WHEN** the bot stands 2 blocks from home and 2 blocks higher and go_home runs with range 4
- **THEN** go_home returns "already home" and does not start the pathfinder

#### Scenario: Below the base
- **WHEN** the bot stands 7 blocks below and 6 blocks beside home with homeRange 8
- **THEN** stay_safe does not send it home

### Requirement: Stale path stop retried once
A path stopped within the first 1.5 s SHALL be started once more; a second stop SHALL be reported as the path being stopped repeatedly.

#### Scenario: Previous action's stop lands late
- **WHEN** go_home's first path is stopped right away and the second attempt walks
- **THEN** go_home succeeds

### Requirement: Flip back-off
A behaviour whose run drops out ("no longer applies") within 10 s of starting SHALL, from the second such flip in a row, only start again with a score of at least `flipBypassScore` (default 75) for 5 s, doubling per flip up to 60 s; a run that finishes by itself SHALL reset the count.

#### Scenario: Flickering condition
- **WHEN** stay_safe started and dropped out twice within a few seconds each
- **THEN** a score of 70 does not start it again for 5 s, but a score of 90 does

### Requirement: find_food leaves water instead of retrying
When a find_food leg fails because the bot kept running out of air under water, it SHALL swim to dry land nearby and stop scouting instead of starting another leg from the same spot.

#### Scenario: Lake bed
- **WHEN** a scouting leg ends with "kept running out of air under water"
- **THEN** the bot heads to the nearest dry spot and find_food reports that reason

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

### Requirement: Bow, shield and ghasts in the safety planner
The safety planner's fight option SHALL know a bow or crossbow with arrows (with combat.ranged on): a shooter or flyer 5 or more blocks away SHALL be shot from where the bot stands when that kills it sooner than walking up (about 6 damage a shot, one every 1.2 s), and the pick SHALL say so (params.bow). Walking up to a shooter with a shield SHALL count 90% of its arrows as blocked. A ghast without a bow SHALL make fighting impossible.

#### Scenario: A bow at range
- **WHEN** one skeleton 16 blocks off shoots at the bot and it carries a bow and arrows
- **THEN** the planner's fight shoots it (params.bow) and costs no more than fighting it without the bow

#### Scenario: A ghast without a bow
- **WHEN** a ghast 14 blocks away has a line to a bot with no bow
- **THEN** fight is refused ("a ghast and nothing to shoot it with")

### Requirement: Build cover
When the bot hides from shooters, finds no cover within 8 blocks, may place blocks (settings.canPlace) and carries a filler block, it SHALL place blocks where it stands so that a block is on the line from its head and chest to every shooter's eyes: a wall in the cells around it (a 1x2 wall against one shooter on flat ground), or a 1-2 block pillar with a wall on top when that is cheaper or the ground around won't take blocks. It SHALL prefer cobblestone and dirt over logs and planks. Before placing it SHALL stop, wait (briefly) to stand still on the ground and plan the wall again from there. Snow layers, grass and ferns SHALL be cells it places into and never blocks it places against; snow of 2 or more layers SHALL only be used when it may dig it out first. It SHALL never place in a cell its body overlaps or in a protected area, SHALL place each block against one already there, SHALL use at most 6 blocks, SHALL log that it builds cover and, when the wall fails, why, and SHALL then hide behind the wall as behind found cover. Only when it can't build or dig in SHALL it look for cover up to 14 blocks out and then back off.

#### Scenario: Skeleton on open ground
- **WHEN** a skeleton 12 blocks east shoots at a hurt bot on flat open ground and the bot carries cobblestone
- **THEN** it places 2 cobblestone in the cells east of it at feet and head height, logs "building cover", and stays behind them

#### Scenario: Two shooters on opposite sides
- **WHEN** shooters stand east and west of the bot on open ground
- **THEN** the plan walls both sides (4 blocks) and every head and chest line is blocked

#### Scenario: Placing not allowed
- **WHEN** settings.canPlace is false or the cells around it are in a protected area
- **THEN** it builds nothing there and digs in or backs off instead

#### Scenario: Body over the edge of its cell
- **WHEN** the bot stands at the east edge of its block so its body overlaps the next cell
- **THEN** the wall goes one cell further out

#### Scenario: Snow on the ground
- **WHEN** the bot stands on snowy ground with a snow layer in every cell at its feet
- **THEN** the wall goes into the snow cells, each block placed against the ground or a block already placed, never against snow

#### Scenario: Logs and cobblestone
- **WHEN** the bot carries 30 spruce logs and 12 cobblestone
- **THEN** it builds with cobblestone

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

### Requirement: Hide time and retreat cap
Behind cover the bot SHALL leave as soon as every shooter is gone or, at 16 health or more, nothing shoots at it, and SHALL stay at most 4 s at 16+ health, 8 s at 12+ and 15 s below. After a fight against shooters that went badly it SHALL hide 3 s at 16+ health, 6 s at 12+, 10 s above 8 and 15 s at 8 or less, and stop hiding early when at 16+ health no shooter has a line to it. Backing off SHALL stop 24 blocks from where the shooting started (48 under heavy fire); at that cap it SHALL stand its ground with a bow, shield or weapon, except at 8 health or less or with nothing to fight with, where it MAY back off up to 16 blocks more.

#### Scenario: Healthy after a bad fight
- **WHEN** a charge at a skeleton is broken off and the bot is back to 18 health with the skeleton out of sight
- **THEN** it stops hiding at once instead of after 15 s

#### Scenario: Long retreat
- **WHEN** the bot backs off from a patrol and is already 24 blocks from where the shooting started
- **THEN** it doesn't back off further; it hides, builds cover, or raises its shield

### Requirement: Danger-zone memory
Every shooter the bot deals with SHALL be remembered as a danger zone at its position, with a radius of its range plus 8 blocks, for 5 minutes after the last sighting, and a patrol of 3 or more at its middle with a radius of 32 for 10 minutes; seeing the same kind there again SHALL refresh the zone, and killing the only shooter there SHALL clear it. find_target SHALL skip scouting waypoints inside a zone or whose straight path crosses one, and chop_tree (used by chop_wood_loop) SHALL skip trees in or past one. Pure helpers (isInDanger, avoidZones, crossesDanger) and a per-agent memory (dangerMemory) SHALL be exported from core for other jobs such as find_food.

#### Scenario: Back to work after a patrol
- **WHEN** the bot hid from a pillager patrol 50 blocks east two minutes ago and find_target scouts again
- **THEN** waypoints within 32 blocks of the patrol, and those whose path runs through it, are skipped

#### Scenario: Zone expires
- **WHEN** a skeleton's zone was last refreshed 6 minutes ago
- **THEN** it no longer counts and trees there may be chopped

#### Scenario: Killed the shooter
- **WHEN** the bot kills the only skeleton shooting at it
- **THEN** that skeleton's zone is cleared

### Requirement: Dig in
When digging is allowed (agent.canDig and the ranged_defense `digIn` option, default on), the bot MAY hide by digging the block under its feet and standing in the 1-block hole, placing a block or two toward the shooters around it when the hole alone doesn't cover its head and chest. It SHALL NOT dig in on ice, ore, obsidian, bedrock, farmland or a base block (bed, chest, workstation), on a floor in a protected area, over a block that is not solid (a drop, the void), over lava, water, magma or fire, when water or lava is beside the hole or at its feet, or when the floor takes more than 1.5 s to dig. The check SHALL be pure (digInRefusal in `src/skills/ranged-plan.ts`).

#### Scenario: Water beside the hole
- **WHEN** the block beside the floor block is water
- **THEN** it does not dig in

#### Scenario: Frozen lake
- **WHEN** the bot stands on ice
- **THEN** it does not dig in

### Requirement: Hiding hysteresis
The bot SHALL keep a way of hiding (cover, a wall, digging in, backing off) for at least the ranged_defense `commitSeconds` (default 2) before switching to another, unless it is no longer possible or the bot turns to fight back, and SHALL log a change of plan once instead of on every pass.

#### Scenario: Cover distance changes while backing off
- **WHEN** the bot backs off and a pass later finds cover 7 blocks off, then 15
- **THEN** it keeps backing off for at least 2 s and logs one line

### Requirement: Out of a sealed pit before walking
At night, `goto`, `go_home` and `chop_tree` SHALL stay in a sealed pit (solid on all four sides at feet and head level, a solid block within 3 above, not flooded) and fail with "sheltered in a sealed pit, staying until morning". By day the walk out SHALL be an ordinary walk: the pathfinder, and the local planner when it finds no way.

#### Scenario: interrupted bunker
- **WHEN** the bot is at the bottom of its sealed 3-deep bunker by day and stay_safe calls go_home
- **THEN** the walk finds no path, the local planner digs the lid and climbs out, then it walks home

#### Scenario: interrupted bunker at night
- **WHEN** the same happens at night
- **THEN** go_home fails with "sheltered in a sealed pit, staying until morning" and the bot stays put

#### Scenario: a room with a door
- **WHEN** the bot stands in a small room with an open doorway
- **THEN** it walks out normally without digging up

### Requirement: Air loop escape
When the air action runs `reflexes.airLoopRuns` times within `airLoopMinutes` and `airLoopRadius` blocks, the bot SHALL ask the local planner for open sky after getting air instead of dry ground.

#### Scenario: flooded pocket under a roof
- **WHEN** the bot needed air three times in the same pocket within three minutes
- **THEN** after the next breath it climbs out to the sky

### Requirement: No walk home past the horizon
The safety planner SHALL refuse going home when the walk (distance x `walkFactor` at walking speed) takes longer than its horizon (60 s by day, until dawn up to `nightHorizon` at night), with the reason; the walk to such a home is head_home's.

#### Scenario: Home thousands of blocks away at night
- **WHEN** it is night with no mob near and home is 3803 blocks away
- **THEN** stay_safe shelters instead of going home
