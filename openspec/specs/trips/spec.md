# trips Specification

## Purpose
How a bot prepares for trips away from home and when it turns back (`src/core/trip.ts`, wired in `src/skills/trip.ts` and `behaviors/trip.ts`). Settings live in `settings.trips` and the `trips.*` live toggles.

## Requirements

### Requirement: Trips
A trip SHALL be a walk away from home started by a behaviour or by an action not ordered by a player: keep_fed scouting, food trips, food spots and far farm visits, farm_setup far farm visits, keep_spawn_bed scouting for sheep, chop_tree rings past `trips.minDistance` (default 64) and upgrade_tools going for ore. recover_drops MAY run `prepare_trip` with every check waived (top-up and weapon only, no budget) when it has time to spare. Walks shorter than `trips.minDistance` SHALL NOT be trips. Actions a player ordered SHALL NOT be prepared or budgeted unless `trips.ownerOrders` is on. With `trips.enabled` off nothing changes. A trip started inside another trip SHALL join it.

#### Scenario: Owner order
- **WHEN** the owner says "chop a tree" with rings out to 250 and the bot has no weapon
- **THEN** chop_tree walks out as before, without preparation or budget

### Requirement: Preparation
Before a trip (`prepare_trip`) the bot SHALL take food out of its pantry, best food first: its own and configured chests (`settings.storage.chests`) within `inventoryMemory.radius` (default 48) blocks of home (of the bot without a home), the same set the pantry-low check uses (`pantryChests`), and of those only the ones within 160 blocks of where it stands, until it carries `trips.food` items (default 8), and hold its best sword or axe. The pantry count that sizes the top-up SHALL use only fresh container-memory entries: a chest seen inside within `settings.inventoryMemory.maxAgeHours` (default 24, applied whether container memory is on or not) and not in doubt (`freshness` is `fresh` in `knownContainers()`). A chest never looked into, seen longer ago or in doubt SHALL count as worth a look (up to `trips.food` items) but not as food to rely on; the readiness check after the top-up SHALL count only the food the bot then carries. It SHALL NOT leave, and SHALL say what is missing, when it then has no weapon (`trips.needWeapon`), fewer than `trips.minFood` food items (default 4) or less than `trips.minHealth` health (default 12). Food trips SHALL NOT need food items along, nor SHALL any trip when the food bar is 16 or more and there is no food in reach to take along (the bar is the food it brings; the budget turns it back at half of it); a food trip with the food bar at 6 or less SHALL go whatever is missing. A wood trip with no weapon and fewer than 3 planks' worth of wood SHALL waive the weapon.

#### Scenario: Pantry top-up
- **WHEN** Pax carries 2 bread, it saw 20 bread in its pantry chest 2 hours ago, and keep_spawn_bed wants to scout 120 blocks for sheep
- **THEN** it takes 6 bread, holds its stone sword and goes

#### Scenario: Stale pantry
- **WHEN** the pantry was last seen with 20 bread 30 hours ago (past `maxAgeHours`) and the bot carries 2 bread
- **THEN** the 20 bread are not counted as food; the bot walks to the pantry, opens it and takes what is really there, up to 6 items

#### Scenario: A chest away from home is no pantry
- **WHEN** the bot placed a chest with 30 bread at an outpost 100 blocks from home and stands next to it before a trip
- **THEN** that chest is not counted or taken from; the pantry is the chests near home, the same ones the pantry-low check adds up

#### Scenario: No weapon
- **WHEN** a bot without a sword or axe and with 8 bread would scout for sheep
- **THEN** it stays and keep_spawn_bed backs off with "not ready for a trip (looking for sheep 120 blocks out): no weapon"

### Requirement: Turn-back budget
On a trip the bot SHALL check every 2 seconds and turn back when the food left (food bar plus the food points carried) is at or below `trips.turnBackAt` (default 0.5) of what it left with, when the food bar is at or below `trips.foodFloor` (default 6, 0 = off) with no food carried and the bar was above the floor when it left, or when the daylight left is at most the walk home (horizontal distance / `trips.speed`, default 3 blocks a second) plus `trips.daylightMarginS` (default 60), or in a thunderstorm. Within 16 blocks of home nothing SHALL turn it back. A starving food trip SHALL have no food rule; a trip started at night or whose way back alone takes longer than a day SHALL have no daylight rule.

#### Scenario: The Pax trip
- **WHEN** keep_fed scouts the 250 ring with the food bar at 12 and no food, and the bar drops to 6 at 200 blocks from home
- **THEN** the walk stops, it walks home and tells its owner "turned back: food down to 6 of the 12 I left with (scouting 250 blocks out for food), back home"

#### Scenario: Dusk
- **WHEN** the bot is 240 blocks from home on a trip with 130 seconds of daylight left
- **THEN** it turns back (80 s of walking plus the 60 s margin)

### Requirement: After a turn-back
Travel SHALL stop mid-leg with a turn-back error once the trip turns back, except on the walk home. The behaviour or action that started the trip SHALL walk home, report "turned back: <why> (<purpose>)" to an owner online by whisper (only logged when no owner is online), and fail with `data.turnedBack`; what it gathered before turning back SHALL still be reported. keep_fed SHALL NOT record a ring cut short by a turn-back as empty and SHALL start no other trip in that run.

#### Scenario: Ring not forgotten
- **WHEN** a scout of the 120 ring turns back for daylight
- **THEN** the 120 ring is searched again next time instead of being skipped as empty

### Requirement: Food trips when health can't come back
A food trip SHALL need only `trips.foodMinHealth` health (default 6) when the food bar is under 18, since health does not regenerate by waiting then; other trips and well-fed food trips keep `trips.minHealth`.

#### Scenario: hurt and hungry
- **WHEN** health is 6, food 12, and keep_fed wants a trip to an animal spot
- **THEN** the trip leaves

#### Scenario: hurt but fed
- **WHEN** health is 6 and food 18
- **THEN** the food trip waits for health 12

### Requirement: Walk when hungry
The pathfinder SHALL sprint only while the food bar is above `pathfinder.sprintAbove` (default 12; 0 = always sprint), re-checked whenever health or food changes.

#### Scenario: food trip on a low bar
- **WHEN** food is 10 and a behaviour walks to a food spot
- **THEN** the walk does not sprint

### Requirement: Trips declare requirements
prepare_trip SHALL declare a missing weapon or missing food as requirement goals (`weapon`, `food` with at most 4 x `trips.minFood` points) and get them through the requirements planner before deciding; only what is still missing afterwards SHALL keep the bot home, with what was tried in the reason. A run started from inside such a run SHALL NOT do it again.

#### Scenario: No weapon, two planks and a stick
- **WHEN** a sheep trip is prepared with no weapon and 2 planks and a stick in the inventory
- **THEN** prepare_trip crafts a wooden sword and the trip goes

#### Scenario: No weapon and no wood
- **WHEN** a trip is prepared with no weapon and no wood, and a reachable tree is in sight
- **THEN** the bot chops it, makes a sword and the trip goes

### Requirement: Trips far from home
A trip that sets out further from home than a day's walk (distance at `trips.speed` longer than a day's light) SHALL have no daylight rule, and a turn-back from it (for food) SHALL end the trip without walking home; the report SHALL say that home is more than a day's walk away and that head_home walks there by day.

#### Scenario: Respawned at world spawn
- **WHEN** the bot is 3803 blocks from home with 650 s of daylight left and starts a wood trip
- **THEN** the trip does not turn back for the daylight

#### Scenario: Food runs short far from home
- **WHEN** such a trip turns back because the food is down to half
- **THEN** the trip ends and go_home is not called

### Requirement: The walk home from far away
The head_home behaviour SHALL walk a bot home when home is further than its `minDistance` (default 512 blocks): by day in legs towards home, each no longer than the daylight left before dusk allows (`trips.daylightMarginS` before dark) and at most `trips.homeLeg` blocks; at night under cover where it is (the shelter action), or waiting when already sealed in or after `shelterTries` failed shelters; on again in the morning; go_home for the last `arriveWithin` blocks or when all of it fits before dusk. A leg that moves under 16 blocks SHALL count as blocked; the next legs SHALL detour either side of the straight line, and after `maxBlocked` in a row it SHALL stand back for 10 minutes. A leg SHALL NOT pass within 80 blocks of a place where the bot died in the last 6 hours (it takes the first detour that keeps clear, up to 120 degrees off the straight line), and SHALL wait when no heading does. It SHALL leave trips and a start-over alone. `go_home` SHALL refuse a home more than a day's walk away unless an owner ordered it.

#### Scenario: Pax at world spawn by day
- **WHEN** home is 3803 blocks away and it is morning
- **THEN** the bot walks a leg of up to 256 blocks towards home, and another, until dusk

#### Scenario: Night on the way
- **WHEN** night falls 2000 blocks from home
- **THEN** the bot digs in (or walls in, or pillars up) where it is and walks on in the morning

#### Scenario: Round where it died
- **WHEN** the straight line home passes an ocean monument where the bot died an hour ago
- **THEN** its next leg detours so it passes the spot no closer than 80 blocks
