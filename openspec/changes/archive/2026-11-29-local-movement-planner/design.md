# Design

## Planner

- Window: `localMove.radius` each way across, `localMove.height` high with a third below the
  feet; leaned down for "ground" and toward a cell goal far above or below. Read once into flat
  arrays (kind, flags, dig ticks, names); open sky beyond the window comes from a column scan.
- Search: A* (Dijkstra for sky/dry/ground) with Pareto labels per cell over (cost, blocks, air,
  damage), at most 8 per cell; ties broken by creation order, so a node budget gives the same plan
  every time. The time budget only cuts it short.
- World changes are not tracked beyond the one that matters for chaining: a label knows it stands
  on a block it placed (pillar, bridge). A dug block next to water counts as water from then on.
  Anything else the plan got wrong shows up as a deviation and a re-plan.
- Air: 300 ticks; half of each move's time is counted where it starts, half where it ends; -1 a
  tick with the head in water, +4 out of it; a plan never goes below 0 and pays extra under 60.
- Damage: falls only. All falls of a plan together leave `localMove.healthMargin`; with
  `allowDamage` off no fall may hurt. 20 ticks of cost per point of damage.
- Goals that need "room to walk off" (sky, dry, ground) want at least two sides to walk or step
  down onto, so a notch in a shaft wall or a block placed in a lake is not "out".
- Partial plans: for a cell, a set of cells, toward and sky goals, the closest reachable cell that
  isn't under water when the goal is out of reach and at least 2 blocks closer.

## Executor

Per step: dig the listed cells (best tool, swimming up while afloat), place (bridge: against the
current floor; pillar: jump and place underneath), then hold the controls toward the cell centre
until there. A refused dig is remembered for the bot and marked protected. A step that ends
elsewhere, or fails, re-plans from where the bot is. The controls are released through a Scope.

## Wiring

`goto` (stable layer) keeps a per-bot handler set by reloadable code (`setPathFailHandler`;
the survival skill installs it per session and its scope removes it). It runs when the pathfinder
rejects (not on a goal change or stop), or resolves with an empty path short of the goal, and the
bot moved at most 2 blocks; `gotoTimed` also runs it when its own timeout fires with the bot in the
same spot. The handler turns the goal into a cell (GoalBlock, GoalNear, GoalNearXZ, place goals),
runs the planner, and remembers a spot where that got nowhere for a minute (whatever the target, since a chase changes it every second). Re-entry is blocked.

## Trade-offs

- Running in goto means a probe loop over unreachable targets could move the bot; the
  "hasn't moved" rule and the one-minute memory keep that rare.
- The planner's physics is a model: jumps out of water only at the surface, no pillaring with wet
  feet, no flowing water currents. Re-planning covers the gap.
