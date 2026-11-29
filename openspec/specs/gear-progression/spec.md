# gear-progression Specification

## Purpose
How a bot gets from stone tools to iron and beyond on its own: searches that are not used up by being taken over, the iron chain (pickaxe, bucket, shield, armour, tools), the furnace by home, the bucket need, and the gear search that tries exposed ore and then its staircase mine (`src/skills/progression.ts`, `stairMine.ts`, `stairMinePlan.ts`, `src/adapters/minecraft-java/needs/`).

## Requirements

### Requirement: Searches cut short
A need search that throws or ends taken over ("replaced", "preempted", "aborted", "interrupted", "cancelled", "suspended") within its first 60 seconds SHALL be recorded as cut short, and so SHALL a search left at "started" for more than 45 minutes and a search ended because another caller took the body (a reflex, a player), however long it ran. Cut-short searches SHALL NOT count towards `needs.search.cooldownMinutes` or `needs.search.perDay`; the need MAY search again `needs.search.retryMinutes` (default 5) after one. A search cut short because the body was taken MAY start again at once, up to `needs.search.resumes` (default 3) times within `cooldownMinutes`; after that the retry gap applies. Every search SHALL be recorded when it ends, however it ends.

#### Scenario: Taken over by farm work
- **WHEN** Pax's 160-block gear search is taken over by farm work after 4 seconds, six times in a day
- **THEN** the seventh search may still run, 5 minutes after the last, with its 160-block radius

#### Scenario: The eat reflex
- **WHEN** the eat reflex takes the body 30 seconds into a gear search
- **THEN** the search starts again once the reflex back-off is over, not 5 minutes later

### Requirement: Iron chain
The tool planner SHALL make iron items in this order: iron pickaxe, a bucket (with `bucket`), a shield (with `shield`), iron chestplate, leggings, helmet and boots (with `armour`), then the other tool kinds below iron (sword, axe, shovel). With `bucketFirst` (the blackboard need `bucket`) the bucket SHALL come before the pickaxe. Items carried or worn SHALL be left out (a water or lava bucket counts as a bucket; any iron, diamond or netherite piece covers its slot; the offhand shield counts). Ingots SHALL wait for the next item while more iron can be had now (raw iron to smelt, ore in sight, prospecting); otherwise they SHALL go to the first item further down that they pay for. Planks SHALL be the last-resort fuel for any batch of raw iron. keep_tools_upgraded SHALL have `bucket` and `shield` options, on by default.

#### Scenario: Two ingots, no ore
- **WHEN** the bot has an iron pickaxe, 2 iron ingots, planks, no bucket, no shield and no ore in sight
- **THEN** the next step is to craft a shield

#### Scenario: Worn helmet
- **WHEN** the bot wears an iron helmet and has 5 ingots, with armour on
- **THEN** it does not craft another helmet

### Requirement: Furnace by home
With no furnace within 32 blocks, smelting SHALL first walk to the furnace it remembers (within 128 blocks) or else home (within 128 blocks). A furnace it puts down SHALL be remembered as the place `furnace`, and forgotten when it is gone.

#### Scenario: Back from the mine
- **WHEN** the bot comes up from its mine with raw iron and its furnace is by home 20 blocks away
- **THEN** it smelts in that furnace and puts no new one down

### Requirement: Bucket need
A blackboard need `bucket` above 0 SHALL put the bucket first in keep_tools_upgraded's chain and make the gear need's urgency at least 0.6 while the bot holds no bucket.

#### Scenario: The farm needs water
- **WHEN** a farm behaviour sets the need `bucket` and the bot has 3 iron ingots and a stone pickaxe
- **THEN** keep_tools_upgraded crafts a bucket

### Requirement: Gear search
The gear need's search SHALL run when iron (tools, armour, a bucket or a shield) is missing and the bot has a stone pickaxe or better. By day it SHALL look for iron ore with an open face within `needs.search.radius` and mine it there; when that finds nothing, or is skipped because its mine already reached depth, and a mine trip is due, it SHALL go home, prepare a trip (pantry food, weapon) and run `dig_mine` for the raw iron the chain still needs (3 to 32); then it SHALL go home and run upgrade_tools with keep_tools_upgraded's target. When the surface search turns back for the light (sunset) and night trips may go, it SHALL go on to the mine instead of ending the search. At night it MAY run when `mine.atNight` is on and either a lit mine near home is known, or no mine is known, `mine.startAtNight` is on and the bot carries or can make at least 8 torches (coal, or charcoal from logs it carries); then it SHALL skip the surface search. A known mine that is not lit SHALL wait for the day.

#### Scenario: Pax on the frozen lake
- **WHEN** the gear need is urgent, it is day and no iron ore with an open face is within 160 blocks
- **THEN** the bot digs its staircase mine near home, comes back up with raw iron, smelts it by home and crafts an iron pickaxe

#### Scenario: First mine at night
- **WHEN** it is night, no mine is known, the gear need is urgent and the bot has 8 torches
- **THEN** the gear search starts a staircase mine near home and lights the stairs as it digs

#### Scenario: Search turned back at sunset
- **WHEN** the surface search for iron turns back because daylight is running out and night trips may go
- **THEN** the bot goes on to its mine near home instead of stopping at home

### Requirement: Committed search
A need search MAY say it is committed while it runs (`NeedSearch.committed`). While it is, the needs layer SHALL keep it running with score 45 unless another behaviour scores 45 or more. The gear search SHALL be committed from the walk home before its mine trip to the end of the upgrade after it, and keep_tools_upgraded SHALL score 0 while the gear search runs.

#### Scenario: A tree to fell
- **WHEN** the gear search is walking home for its mine trip and chop_wood_loop scores 38
- **THEN** the gear search goes on

### Requirement: Wood for the mine and the furnace
Before a mine trip from the gear search the bot SHALL fell a tree when it holds less than 3 logs' worth of wood. The tool planner SHALL NOT pick "craft a furnace" without a crafting table near, one carried, or 4 planks' worth of wood; it SHALL get logs first. A crafting table SHALL be made from a log when the planks alone are too few, and a shield's 6 planks SHALL be made from logs before crafting it.

#### Scenario: Back up with raw iron and no planks
- **WHEN** the bot has 6 raw iron, 40 cobblestone, coal, no wood and no crafting table near
- **THEN** the next step is to get logs

### Requirement: Search holds its slot
A running need search SHALL keep the score `needs.search.holdScore` (default 30) while other behaviours score, so that only a behaviour scoring at least the hold plus the switch margin takes over; a committed search keeps its higher score. `holdScore: 0` SHALL give the old rule (any behaviour above the idle band ends it).

#### Scenario: Drops to pick up
- **WHEN** a gear search is walking and collect_drops scores 22
- **THEN** the search keeps going

#### Scenario: Inventory full
- **WHEN** deposit_when_full scores 45 during a search
- **THEN** it takes over

### Requirement: What took over
When a running behaviour is replaced by another or yields the body, the controller SHALL record which behaviour or caller (with its action) took over and why. A need search that ends that way SHALL store `by`, `why` and `resume` on its record, log a line at info level, and the status (`just status`) SHALL show the newest search with how it ended and the last takeover.

#### Scenario: Status after a cut
- **WHEN** pickup_items at 45 ends a gear search after 12 seconds
- **THEN** `just status` shows "search: gear ..., cut short after 12s by pickup_items (pickup_items 45 > need:gear 30)"

### Requirement: Recipe variants
Crafting SHALL pick, among an item's recipe variants, one it can make (the most runs first); when it can make none, the failure SHALL name the variant it is fewest items short of, and among equals the one whose inputs it holds most of. keep_tools_upgraded SHALL only re-make a worn tool when it carries the materials for it (any stone variant for stone tools, planks for sticks).

#### Scenario: Stone sword with one cobblestone
- **WHEN** the bot holds 1 cobblestone and a stick and needs a stone sword
- **THEN** the failure says "need 1 cobblestone", not "need 2 cobbled_deepslate"

### Requirement: Search start threshold
A need search SHALL be allowed to start while no other behaviour scores above `needs.search.startBelow` (default 30) and every behaviour serving the need scores 0. When other behaviours score above the idle band but not above `startBelow`, the search SHALL score `startBelow + 1` and start once the running behaviour ends, without cutting into it.

#### Scenario: Upkeep does not starve the gear search
- **WHEN** the gear need is urgent, keep_tools_upgraded scores 0 and chop_wood_loop scores 30
- **THEN** the gear search starts after the current wood run ends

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
