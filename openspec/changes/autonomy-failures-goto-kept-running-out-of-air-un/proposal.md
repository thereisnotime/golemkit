# travel: water gets dearer after every air break, and air breaks are remembered by place

## Problem

Pax failed `goto` 8 times in 10 minutes on 2026-12-06 with "kept running out of air under water"
(near 512 62 662 going to 480 ~ 700, near 724 96 48 going to 1100 ~ 50, near 783 93 0 and
786 97 -8 going to 950 ~ -150). Each failure came in pairs or threes from the same spot.

## Category

Movement: can't get from here to there, with a lake or the sea in the way.

## Cause

`travelSurfacing` (src/adapters/minecraft-java/helpers.ts) stops the walk below 12 air, gets air,
and carries on, but with the same pathfinder costs. Water costs 3 a block (+2 submerged), so when a
leg's straight line crosses a lake the pathfinder plans the same dive along the same bed again;
after the third air break the trip throws `TravelUnderwaterError`. The bot is left afloat, the brain
starts `goto` again from the same spot, and the new trip has no idea the last one sank right here,
so it does the same thing. Nothing in the loop ever changed the plan.

## Change (made in the golemkit worktree, branch autonomy-pax-20261206-093113-failures)

- `src/skills/travelWaterPlan.ts` (new, pure): `settings.travel` schema and the rules:
  - after each air break water costs `waterCostFactor` (4) times more for the rest of the trip,
    at most `maxWaterCost` (80), never below the trip's own cost (`waterCostAfter`, `afterAirBreak`);
  - air breaks are remembered by place for `rememberMinutes` (30); a trip starting within
    `rememberRadius` (48) blocks of them starts with water that dear (`recentAirBreaksNear`).
    Remembered breaks only raise the cost, they don't count toward giving up, so a retry from the
    same shore still gets its own tries, round the water;
  - a trip gives up after `maxAirBreaks` (4) of its own.
- `helpers.ts`: `travelSurfacing` applies the plan (raises `movements.liquidCost` per break; travel
  already restores it when the trip ends). `bindTravelSettings(bot, getter)`; the adapter binds
  `settings.travel` at connect. Every `travel` caller gets it (goto, go_home, find_food, start over).
- `skills/movement.ts`: when goto gives up under water it swims to dry land nearby
  (`reachDryLand`, like find_food already does), so it doesn't end afloat and a retry starts from shore.
- `core/toggles.ts`: `travel.*` toggles for config_set; `core/reload/layers.ts`: the planner is in
  the stable layer (the adapter imports it, like airPlan.ts).
- Docs: concepts/world.md (goto), reference/config.md, guide/live-config.md, guide/scenarios.md.

This covers the family: any lake or sea crossing where a way round exists (the dearer water sends
the next legs and the detour angles round it), retries by the brain or by `retry.actions.goto` from
the same shore, and every other `travel` caller. Where there is no way round, the trip still makes
its own `maxAirBreaks` tries and then ends on land instead of in the water.

## Scenario generator

`scripts/scenarios/generators/movement.ts`, kind `lake_crossing`: a lake 8 to 20 wide and 3 to 8
deep between the bot and the goal, with dry land round one end, round both ends (9 to 23 across),
or spanning the whole cell; 40% of runs start on the lake bed a few blocks out. Pass: reach the far
shore. Expect the spanning variant to be the hard one (no way round: swimming across depends on how
well the pathfinder keeps to the surface).

## How to test

- `node --test test/travel-water-plan.test.ts` (settings fallback, cost monotone and capped, give-up
  only on the trip's own breaks, place memory with randomized spots and expiry).
- `node --test test/reload.test.ts` (layers rule), `npx tsc --noEmit`.
- With the local test server up (`just testserver up`): `just scenarios movement --only lake_crossing --runs 6 --bot ../golemkit-mc-pax`
  (not run in this autonomy session: no shell access to golemkit here).

Run here: the new test passes, reload.test.ts passes, tsc is clean, and the full suite has the same
7 failures as golemkit main when run from outside the repo root (profile and demo paths are
relative to cwd), none new.
