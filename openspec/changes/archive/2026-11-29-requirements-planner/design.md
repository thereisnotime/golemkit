## Context
Each behaviour used to decide by itself how to get what it lacked. The planner makes that one decision for everyone; behaviours only say what they want.

## Decisions
- **Knowledge from data, not lists.** Recipes come from minecraft-data (`bot.registry`); variants with the same shape and result are folded into one recipe whose varying slots take any member (the tag), the same recognition mixedRecipe.ts uses. Block drops (blockLoot, silk-touch split read as certain), harvest tools (`harvestTools`) and mob drops (entityLoot) are read from the data; smelting, shearing, fishing, farming and wool-from-sheep are a short hand table because the data lacks them.
- **Costs are seconds.** Walking (distance / 3, more with danger and at night), digging, crafting, smelting, kills, catches, a farm's growth, a search for something out of sight (by key: logs, stone, grass, animals; ore only by prospecting and only when safe mining is ready; not at night by default). Held items used up cost a little so coal beats planks.
- **Search.** Depth-first over methods and alternatives on cloned simulated inventories, keeping the cheapest; branch and bound on an absolute cost limit; a budget of node expansions; a recipe that uses anything up the current chain is skipped (cycles). Needs of a goal are planned one after another on the same inventory, so shared ingredients count once. Failures report the first (likeliest) alternative and the usual method first (smelting, mining natural blocks, then animals, then crafting), so reasons read "no iron ore in sight", not "no iron golem".
- **Replan every step.** The executor runs only the first step, then plans again from a fresh snapshot. A step that fails puts its source on an avoid list (`requirements.avoidMinutes`), so the next plan picks another tree or animal. This replaces the per-behaviour retry ladders.
- **Inline and through the lock.** The loop takes a runner: `ctx.act` from behaviours (the action lock decides), `runInline` inside actions (prepare_trip, upgrade_tools, obtain). Re-entry guards keep prepare_trip and autoUpgrade from recursing through the steps they start.
- **Order stays with the owner.** Progression keeps its tier order (`upgradeGoals`, ironChain) and safe-mining shield-first; the planner only answers how. Diamonds are never dug for in upgrades (as before).

## Trade-offs
- The shield no longer jumps ahead of the bucket when a spare ingot appears; it comes in chain order or when the items ahead can't be had (then the ingots go to it, as before).
- Fuel follows cost: planks over charcoal when that uses less wood and time.
- Trading is modelled in the planner but the snapshot lists no trades yet.
