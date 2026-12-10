# requirements Specification

## Purpose
TBD - created by archiving change requirements-planner. Update Purpose after archive.

## Requirements

### Requirement: Requirements planner
A pure planner SHALL turn a goal (items, any of a set of items, food points carried) and a world snapshot into ordered steps or a reason it can't. It SHALL know crafting recipes from the game data with tag slots as alternatives, and these ways to get an item: the bot's own chests (known contents), craft (with a crafting table for 3x3 recipes), smelt (input, a furnace, fuel: coal or charcoal 8 smelts, planks or logs 1.5), mine a block with its harvest tool, kill a mob (hostile mobs only when one is about), shear, fish (rod and water), farm (seeds, hoe, water), trade. It SHALL expand missing prerequisites recursively on one simulated inventory, cut cycles, rank alternatives by estimated seconds (walking scaled by danger and night, searches for what is out of sight by kind, no searching at night unless `requirements.searchAtNight`, ore out of sight only by prospecting when safe mining is ready), skip sources on the avoid list, and give every step its reason.

#### Scenario: Empty inventory by day with trees
- **WHEN** the bot holds nothing, a tree and stone are in sight, and the goal is a stone pickaxe
- **THEN** the plan is: chop logs, craft planks, craft sticks, craft a crafting table, craft a wooden pickaxe, mine stone, craft the stone pickaxe

#### Scenario: The nearest tree is out of reach
- **WHEN** the nearest oak is unreachable and a birch 30 blocks away is not
- **THEN** the plan chops the birch; with no reachable tree it plans a search; with searching off it says the tree is out of reach

#### Scenario: Impossible goal
- **WHEN** the goal is a diamond pickaxe, no diamond ore is in sight and the bot is not ready to mine
- **THEN** the plan fails with a reason naming the diamond ore and that it is not ready to mine

### Requirement: Goal list and needs driver
Goals SHALL be named (weapon, food, bed, pickaxe, shelter, stone_tools, iron_pickaxe, iron_tools, diamond_tools, bucket, shield, iron_armour, `<tier>_<tool>` meaning that tier or better, or an item). `meet_needs` SHALL plan the first goal of `requirements.goals` that is missing and can be planned, run its first step through ctx.act and plan again on the next run, scoring `requirements.survivalScore` (33) for weapon, food, bed, pickaxe and shelter, `toolsScore` (27) for tool tiers and `gearScore` (22) for shield and armour. A goal that can't be planned SHALL NOT block the goals after it. The bed goal SHALL be skipped while the respawn point is a bed at home.

#### Scenario: No sheep at night
- **WHEN** the goals are food, bed, pickaxe, it is night, nothing is in sight but a tree, and the bot may not search at night
- **THEN** meet_needs works on the pickaxe and logs why food and bed can't be had now

### Requirement: Replanning and failed sources
The executor SHALL run one step through the existing actions (withdraw, craft, smelt, chop_tree, collect, gather_seeds, forage, dig_mine, find_target, find_food, goto, hunt, attack, shear, fish, harvest, tend_farm, start_farm, start_over) and plan again. A step that fails SHALL put its source (the block, the mob, fishing, the farm, a known place) on an avoid list for `requirements.avoidMinutes` (10) so the next plan takes another.

#### Scenario: A tree that can't be felled
- **WHEN** chopping the planned birch fails
- **THEN** the next plan skips birch for 10 minutes and takes another tree or a search

### Requirement: Known places
The snapshot SHALL list places away from here with animals or ripe crops: its own farms (ripe when in sight, due 20 minutes after it last tended them when out of sight), remembered food spots (animals, village farms) and a village farm in sight, outside danger zones, plus places the caller adds (keep_fed's `foodPlaces`). A mob not in sight SHALL be had from a known place with it before a search (walk there, then hunt or shear), and ripe crops at a known place SHALL be harvested there with no growing time. Places further than 64 blocks SHALL be used by day only (unless searching at night is allowed). A failed step at a place SHALL avoid that place, not the mob.

#### Scenario: A remembered cow spot
- **WHEN** no cow is in sight, searching is off and a remembered animal spot with cows is 300 blocks away by day
- **THEN** the food plan walks there and hunts

#### Scenario: Ripe wheat at its farm
- **WHEN** its farm 40 blocks away has ripe wheat and a crafting table is near
- **THEN** the food plan harvests there and bakes, well under the 25 minutes a new farm takes

### Requirement: Starving rules in the food goal
With the snapshot saying it has been starving at home with no food plan for `minutes`, the food goal SHALL search out to `starve.wideRadius` and at night too from `starve.widenMinutes`, and SHALL be a relocate step (start over somewhere with food) from `starve.relocateMinutes` when nothing else can be planned and a start-over can be carried out. The clock itself SHALL be pure (starveClock).

#### Scenario: Nothing even widened
- **WHEN** it has starved at home 31 minutes, nothing can be planned and a start-over can be carried out
- **THEN** the plan is one relocate step

### Requirement: obtain action
`obtain <goal>` SHALL get an item or goal through the planner (up to `requirements.maxSteps` steps) and report what it did, what is next and what can't be had; `plan_only` SHALL only explain the plan.

#### Scenario: Plan only
- **WHEN** a player says "obtain bed plan_only=true" and its chest holds 12 string
- **THEN** the bot answers with the plan: take 12 string, craft 3 white wool, craft a white bed

### Requirement: What is at hand before a search
Within a plan, a step that searches for something out of sight SHALL come after the gathering steps right behind it. When the first goal that can be planned starts with a search, `nextRequirement` SHALL take a later goal (at most 3 looked at) whose first step is not a search and whose plan doesn't spend what the first goal's plan uses. keep_spawn_bed SHALL leave a bed whose next step is a search to meet_needs when that is armed.

#### Scenario: Sheep out of sight, trees in sight
- **WHEN** the bot holds 7 planks, no sheep are in sight and a tree is
- **THEN** the next requirement is the pickaxe from the tree, keeping the planks for the bed, not a search for sheep

### Requirement: Reservations for the goals that come first
A goal planned on its own (keep_spawn_bed, upgrade_tools, a trip) SHALL keep back from what is held what the goals before it in `requirements.goals` will use (all survival goals for a goal not in that list), except goals one item meets for both.

#### Scenario: Planks for the bed
- **WHEN** the bot holds 9 planks, sheep are in sight, no trees, and upgrade_tools plans a wooden pickaxe
- **THEN** the pickaxe can't be planned, because 7 planks are kept for the bed

### Requirement: A frozen night is not night for searching
The requirements world snapshot SHALL report no night when the day/night cycle is stopped, so searches out of sight are not held back for a morning that never comes; danger (hostiles about) SHALL still make walking cost more.

#### Scenario: Sheep out of sight at a frozen night
- **WHEN** the clock is stopped at midnight, the goal is wool and the sheep are out of sight
- **THEN** the plan searches for sheep instead of failing with "I don't go looking at night"

### Requirement: A shovel on snowy ground
The requirements planner SHALL know a `shovel` goal (a wooden shovel or better) in the survival band. On snowy ground (snow layers, snow blocks or powder snow within 6 blocks: `ReqWorld.snowy`) a goal list that has `shelter` SHALL get `shovel` right after it (`terrainGoals`, pure), since snow dug by hand drops nothing and with a shovel it drops snowballs that make a snow block to seal a dug shelter; meet_needs SHALL plan with that list.

#### Scenario: Snowy ground
- **WHEN** the bot is on snowy ground with the default goals
- **THEN** a shovel comes right after the shelter blocks, and with planks to hand the plan is sticks then a wooden shovel

#### Scenario: Other ground
- **WHEN** there is no snow around
- **THEN** the goal list is unchanged

### Requirement: No empty plan for an unmet goal
`planRequirements` SHALL NOT return an ok plan without steps for a goal that is not met; such a plan SHALL come back as a "can't" with the reason, so `nextRequirement` skips that goal and `meetRequirements` never runs a missing first step.

#### Scenario: The planner finds nothing to do
- **WHEN** a goal is not met but planning it yields no steps
- **THEN** the plan is not ok, its missing list says the plan came out empty, and meet_needs goes on with the next goal instead of crashing
