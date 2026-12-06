# Every steered step checks for hazards

## Why
Production Pax (06 Dec 2026, 08:20 UTC, near 557 66 3) fought a zombie during `defend`, right after
a flee and a shelter attempt, walked through a lava stream, caught fire ("damage 557 67 2 fire")
and died to the zombie at 554 63 -1 with fire damage in its last seconds. Only the pathfinder
(hazard step cost) and the local planner avoided hazards. The fight, pvp, dodge, creeper, escape,
air, project, woodcutting, idle-antics and scene code steered with `bot.setControlState` and looked
at most at the cell straight ahead: no lava beside it, no lava under a drop. The bunker looked for
lava at the opening once.

## What changes
- `src/skills/stepGuard.ts` (pure): the step guard. For a position, a direction and a block reader:
  is the next 1 (walking) or 2 (sprinting, jumping) blocks of travel safe? Hazard blocks at the
  feet or head, a step up onto one, drops onto or through one (lava under a 1 block drop), the
  void, falls past the health margin, lava within 1 block (flowing or not) unless it already stands
  by more, unloaded cells. Already in a hazard: every move allowed. `saferDirection` picks the
  closest allowed compass direction within 90 degrees. Also `burnRefuge` / `burnMove`.
- `src/skills/steer.ts`: `drive(bot, keys, opts)` / `halt(bot)`, the one choke point for movement
  keys. While a movement key is held the guard runs every physics tick and turns the step aside
  (strafe keys, no head turn) or stops and brakes; the keys come back when the way is clear. A key
  someone else changed ends the guarded steer. `localMove` drives `unguarded` (planned already).
- Every direct `setControlState` / `clearControlStates` in `src/` converted; `scripts/steer-lint.ts`
  (rule in `src/core/lint.ts`, part of `just check` and the autonomy check) fails on new ones.
- `safeStep` (fight.ts) and the dodge leap check use the guard.
- Burning out of the fire with no water bucket: the hazard reflex runs `leave_hazard` at once, into
  water within 4 blocks or away from fire or lava within 2. The safety planner counts burning as
  damage over time (`burningS`).
- `bunker`: no block with lava on any side, below, above or diagonally beside it, and the opening
  looked at again, before every block (`hazardPlan.lavaDigRefusal`).
- Scenarios: setup `noFire` (burning or in lava fails the run); safety generators `lava_fight` and
  `lava_flee`.

Category: movement and safety. The guard is the movement category's one rule for steered steps;
the burn damage is the safety planner's.
