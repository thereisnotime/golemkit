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
The executor SHALL run one step through the existing actions (withdraw, craft, smelt, chop_tree, collect, gather_seeds, dig_mine, find_target, find_food, hunt, attack, shear, fish, tend_farm, start_farm) and plan again. A step that fails SHALL put its source (the block, the mob, fishing, the farm) on an avoid list for `requirements.avoidMinutes` (10) so the next plan takes another.

#### Scenario: A tree that can't be felled
- **WHEN** chopping the planned birch fails
- **THEN** the next plan skips birch for 10 minutes and takes another tree or a search

### Requirement: obtain action
`obtain <goal>` SHALL get an item or goal through the planner (up to `requirements.maxSteps` steps) and report what it did, what is next and what can't be had; `plan_only` SHALL only explain the plan.

#### Scenario: Plan only
- **WHEN** a player says "obtain bed plan_only=true" and its chest holds 12 string
- **THEN** the bot answers with the plan: take 12 string, craft 3 white wool, craft a white bed
