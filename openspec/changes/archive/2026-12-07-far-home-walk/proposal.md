# The walk home from thousands of blocks away

## Why
Production Pax (7 Dec 2026): home at -3141 105 861, it died and respawned at world spawn (575 86 43),
3803 blocks away, with no spawn bed at home, and sat there. Every trip it started turned back at
once ("650 s of daylight left and 1268 s of walking home (3803 blocks)"), since the daylight rule
measured a walk home that no single day allows. stay_safe kept picking go_home (score 95): the
planner capped a walk longer than its horizon at the horizon, so a 3800-block walk looked like a
run plus a little night, and go_home kept finishing with nothing changed until the no-progress
guard passed it over. Nothing owned the long journey, and the LLM that could have was down.

This is a movement problem (can't get from here to there): the fix is in the trip planner and a
movement planner for the walk home, not a special case.

## What changes
- `core/trip.ts`: `homeBeyondDay` / `dayWalkBlocks`. A trip that sets out more than a day's walk
  from home (`farHome`) has no daylight rule, and a turn-back does not walk home (actionTrip.finish,
  tripRun). New setting `trips.homeLeg` (256).
- `skills/homewardPlan.ts` (pure, tested): `homewardStep` from position, home, daylight left,
  sealed, shelter fails and blocked legs: a leg towards home by day as long as the daylight before
  dusk allows (at most `trips.homeLeg`), detours after blocked legs, shelter at night, wait at dusk
  or when sealed, `arrive` (go_home) for the last stretch.
- New behaviour `head_home` (adapter behaviours, score 50 by day, 64 at night) and internal action
  `homeward_leg` (navigation). Armed in profiles/pax.yaml.
- `go_home` refuses a home more than a day's walk away for anything but an owner's order, with
  data `{ farHome }`, so keep_spawn_bed, trip turn-backs and stay_safe don't start the journey from
  inside other work.
- Safety planner: going home is refused when the walk takes longer than the horizon; at night it
  digs in instead.
- keep_spawn_bed: while home is more than a day's walk away it waits ("the bed waits until I am
  back"); its back-off ends when the bot is back within a day's walk. Once home it sets the bed as
  before.
- Scenario generator `home_far` (movement).
