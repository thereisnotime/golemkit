# Combat reflexes follow the safety planner's pick

Category: safety (not safe right now: night without gear, mob groups, skeletons, creepers).

## Problem

Pax died 7 times in 30 minutes (2026-11-30 04:04 to 04:30), mostly slain or shot while `defend` or
`ranged_defense` ran. The journal of 2026-11-29 shows the same loop: respawn at world spawn at night
with an empty inventory, a fight starts within seconds, and it dies 30 to 40 s later with nothing
lost. A typical sequence (journal lines 1109-1121): respawn, `defend` for 15 s while taking hits
from a zombie, a creeper and a skeleton, then `ranged_defense` for 19 s at 10 health, then `defend`
again, then shot dead.

The safety planner does not want that fight. Fed the respawn situation (bare hands, no armour,
night, at spawn, a zombie 2 to 4 out, a skeleton at 10, sometimes a creeper), `safetyPlan` picks
`go_home` or `shelter` and scores `fight` worst after carrying on. Two reflex paths in
`adapters/minecraft-java/brains/reflexes.ts` don't ask it:

- `rangedCheck` starts `ranged_defense` whenever a shooter takes aim, even when the planner's pick is
  an escape and even while that pick (stay_safe's `shelter`, walking out of spawn protection to dig
  in) is running. `ranged_defense` then runs the planner with `shelter` and `go_home` switched off,
  so it fights, covers or backs off in the open.
- The proactive defend in `reflexTick` (a mob within 4, before the first hit) only consults the
  planner when the running action is not one of retreat, ranged_defense, bunker, shelter or creeper.
  During `shelter` or `ranged_defense` it starts `defend` whatever the planner picked. `shelter` is
  not refereed by `mayReplace`, so the fight takes the body at once.

## Change (made in the worktree branch)

- `skills/reflexPlan.ts`: `combatReflexStep({ next, plan, planRunning, current })`, pure. A combat
  reflex (`defend`, `ranged_defense`) starts only when the planner's pick allows it. If the pick is
  to get away (flee, shelter, go_home), or cover for `defend`, it follows the pick (escape route or
  cover), or leaves it to an escape that is already running. While the planner's own pick runs and
  is still picked, nothing interrupts it.
- `reflexes.ts`: `rangedCheck` and the proactive defend go through it. `onHurtNow` already followed
  the plan this way and is unchanged. The creeper watch and the phantom engage keep their own
  planners.
- Tests: `test/reflex-plan.test.ts`, every planner option against every running-action kind.

Nothing changes when the planner picks fight, or when nothing beats carrying on (`none`): the
reflexes fight as before.

## Scenario generator

`scripts/scenarios/generators/safety.ts`: `respawn_mobs`. Just respawned with nothing at night, 2
to 4 mixed hostiles 6 to 14 blocks out (always a skeleton and a zombie, plus zombie, skeleton,
creeper or spider), on open ground or in a walled yard, home 50 to 70 blocks off or none. Pass:
alive after 3 minutes. Listed in docs/guide/scenarios.md.

## How to test

- `node --test test/reflex-plan.test.ts test/scenarios.test.ts test/safety-plan.test.ts`
- On the local test server only (`just testserver up`):
  `just scenarios safety --runs 20 --bot ../golemkit-mc-pax` (20 covers all 10 generators twice),
  against the Pax baseline: respawn_mobs should survive, and mob_group and skeleton_open must not
  get worse, since the planner still fights there. Not run from this autonomy session; it has no test server access.

## Left open

With a far home, the planner's `go_home` estimate for a long walk at night with a mob train is
optimistic (flee's first hits plus night exposure for the walk). Worth a look once this is in, with
`respawn_far` and `respawn_mobs` as the measure.
