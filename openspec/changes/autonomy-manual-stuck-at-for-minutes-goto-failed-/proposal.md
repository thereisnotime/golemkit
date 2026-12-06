# Local planner: look wider on "no way", thinner margin when stuck and unable to heal

## Problem

Pax was stuck for minutes at 543 84 67, which is inside spawn protection, about 14 blocks above
the spawn ground and 21 above sea level. It was most likely on a tree top, since it had been
chopping there. The journal shows:

- `unstick failed: no way within the window (down on the ground) ...; no way within the window (open sky)` every minute from 16:43 to 16:48
- `goto failed: stuck at 543 84 67, 108 blocks left`
- chop_tree failed 14 times with "replaced", because behaviours kept taking turns failing from the same spot
- 7 hp, food 14, no food carried, 1 dirt, no tools

## Category

Movement: protected ground plus drops. The original guess was needs, which is wrong. The missing
wood, tools and food were symptoms of being unable to get off the perch.

## Cause (src/skills/localPlan.ts, localMove.ts)

1. Window: a `ground` goal leans the window 2/3 of `height` (24) downward, so 16 blocks. `land()`
   treats a fall past the window bottom as no landing. A drop into water (or onto anything else)
   deeper than 16 blocks is never seen.
2. Health margin: at 7 health with `healthMargin` 6 the planner allows 1 point of damage, which
   rules out any drop past 4 blocks. Spawn protection blocks digging and placing. Natural
   regeneration needs food 18+, and the bot had nothing to eat. Health would never recover, so
   the watchdog kept rerunning the same plan, which kept failing.
3. Everything that moves the bot failed from that spot, so behaviours kept replacing each other.
   That is a symptom: once the bot can get down, the churn stops.

## Change (made in the golemkit worktree, branch autonomy-pax-20261206-165110-manual)

- `localPlan.escalations(settings, { canHeal, risky })`, pure: the settings as they are, then a
  wider window (`localMove.maxRadius` 12, `localMove.maxHeight` 48, 4x nodes and time), and for a
  risky caller that can't heal, the wider window with `localMove.stuckHealthMargin` (default 2).
- `localMove` re-plans down that list whenever a plan returns no way, and keeps the wider look
  for the rest of the run. The default for every caller (goto fallback, get_down, climb_out) is
  the wider window only.
- `unstick` (survival.ts `moveOut`, the stuck watchdog) passes `risky: true` and
  `canHeal = food >= 18 || carries food`.
- New settings listed in toggles.ts and docs/guide/live-config.md.

## Scenario generator

`movement/protected_tree_top` in scripts/scenarios/generators/movement.ts: a tree top inside
protected ground (told or server), nothing carried, food 6. Two variants:

- `tall_water`: a tree 16 to 26 tall with a 3-deep pool at the canopy edge on a random side.
- `low_health`: a tree 6 to 9 tall at 7 to 9 health. The only way down hurts more than the usual
  margin allows.

Species and canopy are random too. The watchdog is set to 1 minute so it fires within the
240 s limit.

## How to test

- `node --test test/local-plan.test.ts` (new escalation tests: trees 17/20/24 tall with water on
  either side are seen only by the wider look; trees 5 to 7 tall at 7 health get down only with
  the stuck margin, leaving at least 2 health)
- `just testserver up`, then `just scenarios movement --only protected_tree_top --runs 3 --bot ../golemkit-mc-pax`
  (local test server only)
