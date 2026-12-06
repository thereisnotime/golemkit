# Food trips at any health when nothing can heal the bot

## Problem

Pax refused the same food trip 11 times in 24 h (7 within an hour):

    prepare_trip failed (brain:behaviors): not ready for a trip (searching 250 blocks out for food):
    health 1/20 (needs 6) (holding stone_sword) at 517 65 78

It was at 1 health with a food bar under 18 and no food carried or in the pantry. Health only
regenerates at a bar of 18 or more, so waiting never brings it to 6, and the only way to get the
bar up is the food trip it refused. keep_fed retried every 20 s, the planner picked the same search,
and prepare_trip refused again. A gate that waits forever.

## Category

needs (food). The gate is in golemkit's trip planner `planTripPrep` (src/core/trip.ts), which the
requirements planner and keep_fed's food runner go through for every walk of 64+ blocks.

## Planner change

`planTripPrep` already lowered the health floor for food trips under a bar of 18 to
`trips.foodMinHealth` (6) for the same reason (28 Nov 2026). That only moved the dead end down: any
floor is unreachable when the bot also has nothing to eat. Now a food trip with a bar under 18:

- carries food or can take some from the pantry: needs `trips.foodMinHealth` (it can eat and heal first);
- has nothing to eat at all: no health floor (health can only come back through the trip's food).

Other trips and food trips at a bar of 18+ keep `trips.minHealth`. The budget (daylight, food turn
back) and the safety planner still apply on the way. `trips.foodMinHealth` keeps its meaning for the
case it can still be met.

## Scenario generator

`scripts/scenarios/generators/needs.ts`: `food_far_hurt`. Health 1 to 5, food 7 to 14, no food,
sometimes a stone sword; the bot at one edge of its cell and the only herd (3 to 5 cows, pigs,
sheep) 120 to 150 blocks away at the other, on a random axis, so getting food is a search trip
through prepare_trip. Goal: food 4 higher within 8 minutes. Before the change it times out on the
refused trip; after it the bot goes, hunts and eats.

## Tests

- `test/trip.test.ts`: for every health 0.5 to 20 and bar 7 to 17 with nothing to eat a food trip
  goes and lists no health lack; with pantry food it waits for foodMinHealth; at bar 18 minHealth
  holds; other trips keep their floor.
- `test/scenarios.test.ts` checks the new generator's commands, area and positions.
- Live: `just testserver up`, then `just scenarios needs --runs 3 --bot ../golemkit-mc-pax`
  (local test server only). Not run from this autonomy session.

Docs: behaviors.md (trips), live-config.md (trips.foodMinHealth), scenarios.md (needs table),
openspec/specs/trips/spec.md (two new scenarios).
