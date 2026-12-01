# No dawn to wait for

## Why
Production Pax played on a server whose day/night cycle was stopped at night (gamerule
doDaylightCycle false, not ours to change). It dug in and held the shelter for about 18 hours,
logging "it is night, I look for sheep by day" every few minutes: the shelter waited for dawn, and
so did every gate that waits for daylight. A dark cave underground has the same problem, there is
no morning there to wait for.

## What changes
- `src/core/clock.ts`: `clockStalled` (pure: samples of the world time that stood still for a
  window), `timeFrozen(agent)` (the adapter's `WorldTime.frozen`, from Mineflayer's
  `bot.time.doDaylightCycle`, or the agent's own samples), `dawnComes(agent)`. Toggles
  `clock.detectFrozen` (on) and `clock.frozenAfterS` (90).
- safetyPlan: `frozen` and `sealedS` in the snapshot. At a frozen night or in the dark by day the
  horizon is the day's, carrying on is scored where it stands (dark ground at nightDps, lit ground
  as by day), shelter is refused with no mob within 16 blocks and carries `untilDay: false`, sleep
  is refused at a frozen night, holding in the dark spares nothing, and sealed in past
  `safety.frozenHoldMinutes` (10) holding is refused unless a mob is within 8 blocks. The snapshot's
  `dark` reads the light where it stands at a frozen night too.
- `bunker` and `shelter` stop waiting for the day when the clock is stopped (the mobs leaving, at
  most frozenHoldMinutes); a sealed pit no longer blocks travel at a frozen night.
- The daylight gates use `nightThatEnds` (`src/skills/daylight.ts`): the requirements snapshot's
  `night`, find_food and find_target scouting, keep_fed and farm chores, the wood, lighting and
  storage behaviours, the needs layer's searches, trips' daylight rule, start_over (`frozen` in its
  step facts: packs, leaves and walks as by day).
- Scenario setup gets `gamerules` (only `doDaylightCycle`, put back after) and per-run `settings`;
  new safety scenario `frozen_night`.
