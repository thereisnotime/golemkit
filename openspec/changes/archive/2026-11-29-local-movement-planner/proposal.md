# Local movement planner

## Why

Every movement failure got its own patch: climb_out's climb steps, the pit and bunker checks before
walking (escapeBox), the flooded-shaft exit in the air reflex (escapeShaft), get_down's descent
planner and travelOrGetDown, leave_hazard's nearest exit, go_home's climb-first when home is above,
the stuck watchdog's climb / dig out / swim up ladder. Each fixed one incident (a tree top in spawn
protection, a sealed and flooded 1x1 shaft, water over a bunker lid, a frozen lake, powder snow,
the pathfinder's drop limit) and missed the next. They are one category: the pathfinder found no
way from here to there, and a player would dig, pillar, bridge, swim, climb or drop a few blocks.

## What changes

- A pure local planner (`src/skills/localPlan.ts`): A* over a voxel window around the bot
  (17 x 24 x 17 by default) with walk, step up, sprint-jump, drop (vanilla fall damage, hazards
  refused, a health margin over the whole plan), swim (air budget), ladders, pillar and bridge
  (blocks counted), and dig (time from hardness, the best tool, in-water and afloat penalties;
  protected, spawn-protected, refused and no-break blocks and blocks next to lava never). State:
  cell, blocks left, air left, damage taken. Goals: a cell, a set of cells, open sky, dry ground,
  ground off a tree or perch, toward a far target (partial plans across windows). Budgeted and
  deterministic.
- An executor (`src/skills/localMove.ts`) that runs a plan with the controls, digs and places, and
  plans again after a deviation or a refused dig.
- One wiring point: `goto` in the adapter's helpers asks the planner (through
  `setPathFailHandler`) when the pathfinder fails, settles short, or stalls without moving the bot,
  then lets the pathfinder try once more. Every walk gets it; the pathfinder keeps long distances.
- climb_out, get_down, leave_hazard, the air reflex's way out of the water and the stuck watchdog
  become thin calls into the planner. Removed: climbOutNow and its stair/swim helpers, escapeBox
  and the bunker mark, escapeShaft and shaftExit, planDescent and travelOrGetDown, hazardExit,
  climbForHome, the watchdog's climb/dig/swim steps (dig_out's openSide), climbOntoLedge.
- Settings: `localMove.*` (enabled, radius, height, maxNodes, maxMs, healthMargin, allowDamage,
  digCapSeconds, maxReplans). Removed: `climbOut.intoWater`, `climbOut.intoWaterAir`,
  `goHome.climbBelow`, `goHome.climbNear`, `goHome.climbMax`, `descend.radius`.
- Kept as policy, not movement: a sealed pit at night is where the bot stays (goto, go_home,
  chop_tree fail with "sheltered in a sealed pit").

## Non-goals

Combat escapes (retreat routes, the sprint escape, cover) keep their own planners; long trips stay
with the pathfinder and travel's legs.
