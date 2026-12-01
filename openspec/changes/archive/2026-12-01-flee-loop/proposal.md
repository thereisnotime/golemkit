# One reach for threats, no loops of options that do nothing

## Why
Production Pax sat 27 hours 2 blocks down a pit it had dug by the world spawn (551 89 70) and ran
`flee {distance:20}` 4643 times, about every 20 s: "got away from pillager" 2299 times, "from
skeleton" 2035, creeper 308, plus 238 attacks stopped for a run. A pillager and a skeleton 15 to 25
blocks off on the surface had no line into the pit. The planner counted them (cover out to 24
blocks, flee without a line-of-sight test, the line of sight taken from the bot's eye), picked a
run, and `flee` returned success without a step ("20 blocks away", or the walk ended), so the planner
picked it again. The stuck watchdog only counts failures, so it never fired. Pillagers never burn:
near a patrol this lasts forever.

## What changes
- safetyPlan: `threatens(threat, situation)`, the one reach test: a shooter with a line of sight
  within 16 blocks, a melee mob with a way to the bot (`reachable`) within 16, nothing at a sealed
  bot. Fight, flee, cover, shelter by day, hold, go_home and bait count only such mobs; an
  unreachable melee mob never arrives in the scores.
- safetyPlan: `alreadyDone(option)` refuses an option whose goal holds (nothing that threatens for
  fight and flee, no shooter that sees it for cover, sealed for shelter, home for go_home).
- safetyPlan: the no-progress guard (`noteSafetyRun`, `ineffectiveOptions`, pure): the
  `safety.noProgressRepeats`-th (3) run in a row of one option within `noProgressWindowS` (120)
  with the same spot, mobs and health refuses the option for `noProgressCooldownS` (180), doubling
  each time in a row up to `noProgressMaxCooldownS` (1800). stay_safe notes its picks, the reflexes
  the safety actions they start; `readSituation` passes `ineffective`.
- Glue: `threatOf`/`threatsAround`/`threatensNow` (`retreat.ts`) read reach off the world: line of
  sight from the mob's eyes (`mobSees`), sealed in (walls and a lid at any time of day) or down a
  1-wide shaft (only creepers and flyers reach). `flee` runs from the nearest threatening mob and
  succeeds only when it no longer threatens.
- Stuck watchdog: the `unstick.noopRepeats`-th (3) identical success in a row in one spot, and each
  after, counts as a failure.
- Scenarios: `maxActions` (an action started too often fails the run), the `acting` goal; safety
  generators `sealed_patrol` and `ranged_far`.
