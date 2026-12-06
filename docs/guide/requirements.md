---
scope: minecraft
---

# Requirements planner

"Missing something it needs" used to be handled by a gate per behaviour, and each gate had its
own patch. On 29 Nov 2026 Pax waited hours with "no weapon, no food to take along" and never made a
sword; had no wood because the one tree it picked was out of reach; never made a bed for want of
wool; starved with nothing around. All of these are one problem, and the requirements planner is
the one answer: anything missing becomes a subgoal with a plan, not a refusal.

## How it plans

`src/skills/requirePlan.ts` is pure (tests: `test/require-plan.test.ts`). It works on a
requirement graph:

- **Recipes** from the game's data (minecraft-data / `bot.registry`). minecraft-data lists one
  recipe per member of a tag (`8 oak_planks`, `8 spruce_planks`, ...); the planner folds those into
  one recipe whose slots take any member (any planks, any cobblestone-like stone), the same
  recognition `mixedRecipe.ts` uses to craft a mixed grid.
- **Ways to get an item in the world**, each with what it needs:

  | method | needs | executed by |
  |---|---|---|
  | its own chests | known contents (container memory) | `withdraw` |
  | craft | the ingredients, a crafting table for 3x3 | `craft` |
  | smelt | input, a furnace, fuel (coal or charcoal 8 smelts, planks or logs 1.5) | `smelt` (walks to its furnace by home first in upgrades) |
  | mine a block | the block's harvest tool (stone pickaxe for iron ore), digging on | `chop_tree` (logs), `collect`, `gather_seeds` (grass), `dig_mine` (ore out of sight) |
  | kill a mob | hunting on; hostile mobs only when one is about and `attack` exists; a mob not in sight from a known place (walked to first) | `hunt`, `attack` (`goto` first) |
  | shear | shears | `shear` |
  | fish | a fishing rod, open water | `fish` |
  | ripe crops at a known place | its farm, a village farm, a remembered spot or a `foodPlaces` entry (walked to first) | `goto`, `harvest` |
  | farm | seeds, a hoe, water (slow: 25 minutes) | `tend_farm`, else `start_farm` |
  | berries, kelp | a ripe bush or kelp in sight | `forage` |
  | start over (food only) | starving at home long enough with nothing else to plan, start_over armed | `start_over` |
  | trade | the trade in the snapshot | not wired yet |

- **Costs** from a world snapshot (`requireWorld` in `src/skills/requirements.ts`): blocks and mobs
  within `requirements.radius` (48), known places with animals or ripe crops (its farms,
  remembered food spots, a village farm in sight, and places a caller adds such as [keep_fed](/guide/behaviors)'s
  `foodPlaces`; further than 64 blocks by day only), how long it has been starving at home,
  and whether they can be reached (a tree in the unreachable-tree
  memory, ore with no open face or deeper than safe mining allows, [protected areas](/concepts/world#protected-areas)), chests, a
  table or furnace nearby, water, night, hostiles about (walking costs more). Something not in
  sight can be searched for at a cost (trees, stone, grass, sand, farm animals; ore only by
  prospecting with `dig_mine` and only when safe mining says it is ready); by default not at night.
  A night with the day/night cycle stopped does not count as night here (it never ends, so "I look
  for sheep by day" would wait forever; [frozen time](../concepts/world#frozen-time-and-permanent-darkness)); the hostiles about still make walking cost more.
  A source whose step failed in the last `requirements.avoidMinutes` (10) is skipped, so the next
  plan takes another tree, another cow.

Given a goal it expands what is missing recursively on one simulated inventory (so the sticks for
a pickaxe and a sword are counted once), tries the alternatives cheapest-looking first and keeps
the cheapest plan (branch and bound, a budget of node expansions), cuts cycles (iron ingot to block
to ingot, dyeing beds), and returns ordered steps with the reason for each, or a clear "can't":

```
stone_pickaxe: chop 3 oak log, then craft 8 oak planks, then craft 4 stick, then craft 4 oak planks,
  then craft 1 crafting table, then craft 1 wooden pickaxe, then mine 3 stone for 3 cobblestone, then craft 1 stone pickaxe
bed: take 12 string from my chest, then craft 3 white wool, then craft 1 white bed
diamond_pickaxe: can't: a diamond pickaxe or better: diamond for diamond pickaxe: no diamond ore in sight, and I'm not ready to mine for it
```

The executor runs only the first step and plans again with a fresh snapshot, so whatever happened
meanwhile (a tree it couldn't reach, a cow that ran off, wood someone gave it) changes the next plan.

Two rules keep the goals from getting in each other's way:

- **What is at hand before a search.** Within a plan, gathering what is in sight comes before a
  step that goes looking for something (`certainFirst`: the birch right below before scouting 128
  blocks for sheep). Across goals, when the first goal's next step is a search, a later goal whose
  next step is right here and that doesn't spend what the first one needs goes first
  (`nextRequirement`); `keep_spawn_bed` leaves a bed that starts with a search to `meet_needs`. In
  the scenarios the bot scouted for sheep for three minutes with the trees for its tools in sight,
  and night fell before it was back.
- **Reservations.** A goal planned on its own (`keep_spawn_bed` for the bed, `upgrade_tools` for a
  tool tier) keeps back what the goals before it in `requirements.goals` will use from what it holds
  (`reservedFor`; all the survival goals for a tool tier, but not a goal one item meets for both,
  like `pickaxe` and `wooden_pickaxe`): the planks for the bed are not made into a pickaxe's sticks.

## Goals

| goal | needs | band |
|---|---|---|
| `weapon` | any sword or axe | survival |
| `food` | `requirements.foodPoints` (20) food points carried (keep_fed asks for what a meal takes) | survival |
| `bed` | any bed (skipped while the respawn point is a bed at home) | survival |
| `pickaxe` | any pickaxe | survival |
| `shelter` | `requirements.shelterBlocks` (16) cobblestone, dirt or planks | survival |
| `stone_tools` | stone pickaxe, sword and axe or better | tools |
| `iron_pickaxe`, `iron_tools`, `diamond_tools`, `bucket` | | tools |
| `shield`, `iron_armour` | | gear |
| `<tier>_<tool>` (`stone_sword`) | that tier or better | tools |
| any item name | that item | tools |

`requirements.goals` is the order (default `weapon, food, bed, pickaxe, shelter, stone_tools,
iron_pickaxe, shield, iron_armour, iron_tools`). A goal that can't be had now (no sheep at night)
doesn't block the ones after it; its reason shows in the debug log and in `obtain plan_only=true`.

## Who uses it

- **`meet_needs`** (behaviour): the needs driver. Plans the first goal in the list that is missing
  and possible, runs one step through `ctx.act` at `requirements.survivalScore` (33),
  `toolsScore` (27) or `gearScore` (22) by band, plans again next run.
- **Trips**: `prepare_trip` declares a missing weapon or food as goals and gets them before it
  decides; only what is still missing afterwards keeps it home ([Trips](./behaviors#trips)).
- **`keep_spawn_bed`**: no bed in hand, in its chests or on the floor at home: goal `bed`.
- **`upgrade_tools` / `keep_tools_upgraded`**: the tier order (`upgradeGoals` in
  `progression.ts`: wooden pickaxe, a wooden sword while there is no cobblestone, stone tools, a
  shield first when safe mining asks for one, the iron chain, diamond) planned goal by goal;
  diamonds only from ore in sight or diamonds held.
- **`craft`**: short of an ingredient it can make from what it carries (planks from logs, sticks
  from those) it makes the chain the planner works out (`craftChain`).
- **`keep_fed`** (behaviour): with nothing to eat, the food goal for what eating up to `until`
  takes; raw food carried, cooked versions of it. Starving at home (`settings.starve`) the food
  goal searches out to `starve.wideRadius` and at night after `starve.widenMinutes`, and becomes
  a start-over after `starve.relocateMinutes` when nothing else can be planned
  ([food](./behaviors#food-keep-fed-and-farm-setup), [start over](./start-over#starving-at-a-poor-home)).
- **`obtain`** (action): `obtain iron_pickaxe`, `obtain bed`, `obtain food plan_only=true`, for
  players and LLMs.

## What it replaced

| before | now |
|---|---|
| `tripRemedies` (core) and the trip behaviour's remedy (upgrade_tools for a sword, find_food) | `prepare_trip` meets `weapon` / `food` goals |
| `prepare_trip` crafting a sword only from what it carried | the same goals (from a tree if need be) |
| `nextBedStep`'s wool chain: craft from wool, wool from chests, string (`spawnBed.fromString`), shears from iron, shear, hunt, sheep search rings | goal `bed` |
| `nextToolUpgrade` / `ironStep`: wood for the pickaxe, sticks, the table, cobblestone for the furnace, fuel and charcoal choice, the shield-takes-the-first-ingot rule | `upgradeGoals` + the planner |
| `upgradeTakes`, `chestWants`, `chestTopUp`, `gearWant` (what to take from its chests for upgrades) | the planner's chest method |
| `getWood` (chests, then a tree in 32, then 64) and `collectOre` | the planner's chest and mine methods, `chop_tree`, `dig_mine` |
| `craftShortfall` (planks from logs in the craft action) | `craftChain` |
| keep_fed's food ladder (`planFood`: rungs, search rings, the gear rule, trips to known food places, the starving range) and `starvePlan` (widen, relocate) | the food goal with known places and the starving rules |

## Settings

```yaml
settings:
  requirements:
    enabled: true
    goals: [weapon, food, bed, pickaxe, shelter, stone_tools, iron_pickaxe, shield, iron_armour, iron_tools]
    foodPoints: 20
    shelterBlocks: 16
    radius: 48
    searchAtNight: false
    avoidMinutes: 10
    maxSteps: 12
    survivalScore: 33
    toolsScore: 27
    gearScore: 22
```

All of them are live toggles (`!config_set requirements.goals weapon,food,pickaxe`), see
[live config](./live-config).
