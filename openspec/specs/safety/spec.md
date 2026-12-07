# safety Specification

## Purpose
What the bot does to stay alive right now: one pure planner scores fight, flee, cover, shelter, going home, sleeping, holding still, eating and creeper bait by expected damage, with a lit creeper and drowning as hard rules first.

## Requirements

### Requirement: One safety planner
What the bot does to stay alive SHALL be decided by one pure planner (`safetyPlan` in `src/skills/safetyPlan.ts`) from a situation snapshot: health, food, armour, shield, best weapon, filler blocks and food carried, difficulty, night and time to dawn, darkness, home (distance, whether the way runs through the mobs, at home), a bed close by, threats (name, distance, line of sight, lit fuse, baby, in water, health), roof, sealed in, on ice, in water, drowning, whether the floor can be dug and sealed, blocks needed to wall in, protected area and the walk out of it, the walk to land, may dig, may place, headroom, a hazard, escorting, cover distance, near the base, failed shelters, go_home backing off, and the running option. It SHALL score fight, flee, cover, shelter, go_home, sleep, hold, eat and creeper (bait) against carrying on by the damage expected over a horizon (`safety.horizon` by day; at night until dawn, at least the day horizon and at most `safety.nightHorizon`) plus `safety.deathWeight` times the chance that damage reaches its health, plus fixed costs, and SHALL pick the cheapest when it beats carrying on by `safety.minGain`. The running option SHALL count `safety.stick` cheaper. It SHALL return the option, its parameters, a reason, the gain, every scored option and every refused option with why.

#### Scenario: Calm day
- **WHEN** the bot is at full health by day with nothing around
- **THEN** the planner says carry on

#### Scenario: Badly hurt by day
- **WHEN** the bot has 3 health by day with nothing around
- **THEN** the planner says hold (rest)

#### Scenario: Off
- **WHEN** `safety.enabled` is off
- **THEN** the planner says carry on except for the hard rules

### Requirement: Hard rules before the scores
A lit creeper within 6 blocks SHALL come first (evade, or shield up when the rest of the fuse is too short to get away and a shield is there), then drowning (get air), whatever else is around and whatever the scores.

#### Scenario: Creeper during climb_out
- **WHEN** a creeper 3 blocks off is fusing while the bot climbs out of a cave
- **THEN** the planner says creeper, evade, urgent

#### Scenario: Drowning
- **WHEN** the bot's head is under water and the air is running out
- **THEN** the planner says air

### Requirement: Night is a cost, not a rule
Being out in the open at night, or in the dark by day, SHALL cost `safety.nightDps` damage a second scaled by armour, weapon (bare hands more, a strong weapon less) and regeneration (food 18 or more halves it), half under a roof, nothing sealed in, at home or while escorting a player; roaming by day SHALL cost `safety.dayDps`. Going home SHALL cost the walk (`safety.walkFactor` x distance at walking speed) at that rate; sheltering SHALL cost the walk to a spot it may dig in (out of a protected area, onto land), the build time and `safety.shelterCost`; sleeping SHALL need a bed within 32 blocks and no mob within 8.

#### Scenario: Respawn at world spawn at night with nothing
- **WHEN** the bot respawns at night without armour, weapon or food, inside spawn protection, 330 blocks from home, with the edge of protection 30 blocks off
- **THEN** it walks out of the protected area and digs in until morning instead of walking home

#### Scenario: Home close at night
- **WHEN** the same bot is 20 blocks from home
- **THEN** it walks home

#### Scenario: Geared
- **WHEN** a bot in iron armour with a diamond sword is 70 blocks from home at night
- **THEN** it walks home

#### Scenario: No flip at the edge
- **WHEN** a bot walking home at night gets one block closer at a time
- **THEN** its choice changes at most once

### Requirement: Shelter by any means
The shelter option SHALL enclose the bot by whatever works: dig down and seal (not under a roof, and the hole can be sealed by the pure read `sealRead` in `src/skills/sealPlan.ts`: a filler block carried, a block the shaft drops with the tools carried, or four snowballs for a snow block; snow layers on top are cleared first and are no depth, powder snow in or under the shaft makes the spot no good; where the spot can't be sealed it SHALL walk to the nearest ground within 8 blocks that can, the walk added to its cost, and SHALL NOT dig in at all when no such ground is known), wall itself in with carried blocks (only when it may also dig, to get out again), or a pillar against melee mobs (never with a shooter, flyer or climber around). On ice or in water it SHALL first walk to land unless it can wall itself in where it is; in a protected area it SHALL first walk out, at most `safety.maxExitWalk` blocks. It SHALL be refused by day with nothing within 16 blocks, after `safety.maxShelterTries` failures in a row, and in a hazard block. The `shelter` action SHALL carry this out.

#### Scenario: Frozen lake without blocks
- **WHEN** the bot stands on ice at night with no blocks and land 20 blocks off
- **THEN** the planner says shelter, land first, then dig

#### Scenario: Frozen lake with blocks
- **WHEN** the bot stands on ice at night with 16 cobblestone
- **THEN** the planner says shelter by walling itself in where it stands

#### Scenario: Snow blocks by hand
- **WHEN** the bot stands on snow blocks over stone at night with zombies coming, carrying nothing, and no sealable ground within 8 blocks
- **THEN** the planner does not pick digging in

#### Scenario: Snow blocks with a shovel
- **WHEN** the bot stands on snow blocks with a wooden shovel
- **THEN** digging in is possible: the snowballs make a snow block lid

#### Scenario: Powder snow under the surface
- **WHEN** powder snow lies under the snow block it stands on
- **THEN** it does not dig there, and digs in on the nearest ground without it when there is some

#### Scenario: A bunker that failed
- **WHEN** a bunker on a spot did not end sealed
- **THEN** the next shelter does not dig on that spot for 10 minutes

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

### Requirement: Fire is a cost
A melee hit from zombie kin that is on fire SHALL add the fire it may light (vanilla: 0.3 chance and 2 s per difficulty level, at most 1 damage a second while in contact, through armour, less what a shield blocks) and the fire left after contact. An undead burning in daylight SHALL only be in contact until the sun has burnt its health away, and a slow one burning down SHALL not count as following a bot that runs. When the bot is on fire and not in water, the fire still to come (`burningS`) SHALL count against its health in every option.

#### Scenario: Burning zombies by day
- **WHEN** zombies burning in the sun come at a bot (any health, weapon, armour, difficulty)
- **THEN** the pick is never a fight where the same zombies not burning would not be one, and a hurt bot with a wooden sword keeps off a burning zombie 3 blocks away

#### Scenario: The bot on fire
- **WHEN** the bot burns and stands out of water
- **THEN** every option's expected damage rises by the fire still to come and its death chance does not fall

### Requirement: Everyone asks the planner
stay_safe SHALL run the planner's pick through the existing actions (defend, flee or retreat, ranged_defense, shelter, go_home, sleep, eat, creeper, holding still), backing off go_home 60 s doubling to 5 minutes after a failure, with a behaviour score of 40 plus 5 per health point gained, at most 95, and nothing for carrying on or the hard rules (the reflexes own those). The reflexes SHALL start retreat, ranged_defense or defend by the planner's pick when hit or with a mob within 6 blocks. A fight SHALL be left when an escape scores below fighting on (retreatCheck), and escape routes SHALL be tried in the planner's order, each run by the action that does it: go_home (then shutting doors), shelter with the planner's method (dig, enclose, or a pillar it fights from until healed), flee. shelter SHALL sprint a few blocks off a melee mob within 3 blocks before it builds or digs; flee SHALL sprint away from melee mobs steered by hand around drops and water and back off by the pathfinder from shooters and flyers. There SHALL be no second escape ladder (defend's outnumbered escape and back-offs go through escapeFight and flee). defend SHALL go home instead of fighting when the planner prefers going home, and SHALL eat first when the planner says eating then fighting is cheaper. keep_fed's ranged danger SHALL be the planner taking cover. The creeper technique `auto` SHALL use the planner's comparison of hitting (blast risk), baiting (`safety.baitCost`, never near the base) and walking it away.

#### Scenario: Creeper with bare hands
- **WHEN** a creeper walks up to a bot with no weapon away from home
- **THEN** the bot baits it

#### Scenario: Creeper with a diamond sword
- **WHEN** a creeper walks up to a bot with a diamond sword
- **THEN** the bot hits it

### Requirement: Safety knobs are toggles
Every key of `settings.safety` SHALL have a live toggle `safety.<key>`, and stay_safe SHALL take `homeRange` and an on/off switch per option (homeAtNight, shelter, ranged, sleep, fight).

#### Scenario: Every key
- **WHEN** the toggle list is compared with the settings schema
- **THEN** every key has a toggle whose schema accepts the default

### Requirement: Reflexes leave the planner's pick alone
When the running action is what stay_safe runs for a safety option (shelter, go_home, flee, sleep, eat, defend) and the planner, with the stick for the running option, still picks that option, the reflexes SHALL NOT start another action for the mobs around.

#### Scenario: Digging in with a zombie coming
- **WHEN** stay_safe is digging in at night and a zombie comes within 4 blocks while the planner still picks shelter
- **THEN** the dig goes on instead of the defend reflex stopping it

### Requirement: Sheltered until dawn
At a night that ends at dawn, carrying on SHALL be scored as being in the open, wherever the bot stands, since the behaviours that take the body over walk out of a shelter; the light level where it stands SHALL NOT count for this, and its own sealed cell SHALL NOT count as a dark cave. Holding while sealed in SHALL NOT be refused for mobs outside. Sealed in at such a night, the planner SHALL pick holding with a behaviour score above the work behaviours until dawn; by day it SHALL carry on, so the bot leaves the shelter. A night with the clock stopped follows "No dawn to wait for" instead.

#### Scenario: Needs pending in a sealed hole
- **WHEN** the bot is sealed in a hole at night with no bed, food 12 and sheep 40 blocks off
- **THEN** stay_safe holds it there until dawn instead of meet_needs or keep_fed walking it out

#### Scenario: Sealed in after dawn
- **WHEN** the bot is sealed in a dark hole by day
- **THEN** the planner says carry on and the bot climbs out within 90 seconds

#### Scenario: Geared up in the hole
- **WHEN** the bot sits sealed in a dug shelter at night and the owner hands it a diamond kit
- **THEN** within about 10 seconds the bunker scores carrying on in the open against `safety.shelterCost`, finds the open cheaper and climbs out

#### Scenario: The pit dug into
- **WHEN** a wall or the lid of the bot's sealed pit is broken
- **THEN** with no hostile within 4 it patches the hole with a carried block; with one in reach, or nothing to patch with, it gives the shelter up so the defend reflex (which stands aside for a running shelter) fights back

### Requirement: No dawn to wait for
The core SHALL tell a stopped day/night cycle (`timeFrozen`, `src/core/clock.ts`): the adapter's flag when it says so, otherwise samples of the world time taken by the agent that stood still for `clock.frozenAfterS` seconds; a jump of the clock starts the window again and a slow clock is not stopped. At a night with the clock stopped, or in the dark by day, the safety planner SHALL NOT wait for the morning: the horizon is the day horizon, carrying on is scored where the bot stands (dark ground at the night's cost, lit ground at the day's, sealed in or at home nothing), shelter is refused unless a mob is within 16 blocks and is run with `untilDay` false, sleep is refused at a frozen night, holding in the dark spares nothing, and sealed in for longer than `safety.frozenHoldMinutes` holding is refused unless a mob is within 8 blocks. `bunker` and `shelter` SHALL stop waiting for the day when the clock is stopped and wait for the mobs to leave, at most `safety.frozenHoldMinutes`. An ordinary night SHALL be planned as before.

#### Scenario: Frozen night, sealed in, no mobs
- **WHEN** the clock is stopped at midnight and the bot has been sealed in a hole for longer than frozenHoldMinutes with nothing within 8 blocks
- **THEN** the planner says carry on and the bot leaves the hole

#### Scenario: Frozen night, a zombie close
- **WHEN** the clock is stopped at night and a zombie is 4 blocks off
- **THEN** the planner fights, runs or shelters, and a shelter waits for the mobs, not the day

#### Scenario: Frozen night on lit ground
- **WHEN** the clock is stopped at night and the bot stands on torch-lit ground with nothing around
- **THEN** the planner says carry on

#### Scenario: Dark cave by day
- **WHEN** the bot is in a dark cave by day with nothing in reach
- **THEN** the planner does not shelter

### Requirement: One reach for threats
The safety planner and the actions that carry out its picks SHALL share one test of whether a mob can hurt the bot now (`threatens`): a shooter needs a line of sight from its eyes to the bot and to be within 16 blocks, a melee mob a way to the bot and to be within 16 blocks, and nothing threatens a bot sealed in. Sealed in (walls and a lid, at any time of day) nothing reaches it; down a 1-wide shaft only creepers and flyers do. Fighting, running and cover SHALL only be scored against such mobs, and `flee` SHALL run from the nearest such mob and succeed only when it no longer threatens (or is `distance` away).

#### Scenario: Shooters out of sight of a pit
- **WHEN** the bot is 2 deep in a 1-wide pit by day or at night, with a pillager and a skeleton 15 to 25 blocks off on the surface and no line into the pit
- **THEN** the planner does not pick flee, fight or cover

#### Scenario: A skeleton out of range
- **WHEN** a skeleton 22 blocks off has a line to the bot on open ground
- **THEN** the planner does not run, and carries on at good health

### Requirement: Options whose goal already holds
The planner SHALL NOT pick an option whose goal already holds: fight or flee with nothing that threatens, cover with no shooter that sees it, shelter when sealed in, go_home at home. Such an option is refused with the reason "already done".

#### Scenario: Nothing to run from
- **WHEN** every mob about is out of reach
- **THEN** flee is refused as already done and the bot carries on

### Requirement: Options that do nothing are passed over
An option that finishes `safety.noProgressRepeats` times in a row within `safety.noProgressWindowS` seconds with the bot in the same spot, the same mobs about and the same health SHALL be refused for `safety.noProgressCooldownS` seconds, doubling each time in a row up to `safety.noProgressMaxCooldownS`; a run that changes something clears that. Holding, sleeping and carrying on are not counted. stay_safe SHALL note the options it runs and the reflexes the safety actions they start.

#### Scenario: The flee loop
- **WHEN** flee finished three times in a row from the same pit against the same pillager and skeleton with no damage taken
- **THEN** the planner passes over flee for 3 minutes and does something else (carries on, or another option once that is not working either)

### Requirement: Burning is damage over time
The safety snapshot SHALL carry the seconds of burning ahead (`burningS`: 8 after fire, 15 after lava, none in water or with fire resistance), and the planner SHALL add a point of damage a second of it, within the horizon, to every option.

#### Scenario: Burning with a zombie close
- **WHEN** the bot burns with 8 s of fire left and a zombie 4 blocks off
- **THEN** every option expects at least 8 more damage than when not burning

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
