# ranged_defense: no "hiding" in the open when there is nowhere to back off to

Category: safety (shooters, with no way to get out of their sight).

## Problem

Pax died 10 times in 24 h "shot by Skeleton" (one Pillager), 8 of them during `ranged_defense`.
The journal (data/journal/2026-11-30.jsonl) shows the pattern: it respawns with nothing at world
spawn at night, inside spawn protection on snowy peaks (y 90-112). No blocks to build a wall, no
digging in protection, rarely a cover spot. Damage bursts of 16-20 in 4 hits, then death.

Two things in golemkit made that worse:

1. `safetyPlan.cover()` always had a last way to hide, "backing out of range" (4 s of fire),
   even when there was no room to back off. In `ranged_defense` the retreat is capped (24 blocks
   from where the shooting started, plus 16 as a last resort, and the origin persists across runs
   for a minute). Once the cap is used up `run` is null, and the retreat branch just
   `sleep(300)`s and loops: the bot stands in the open being shot until it dies or the 45 s run
   ends. The planner kept picking that "cover" over fighting back.
   On top of that, after a fight that went badly `hideUntil` switched fighting off even when there
   was no way to hide at all.
2. `ranged_defense` crashed with "Cannot read properties of undefined (reading 'id')" when an
   arrow was incoming but no shooter was active yet (`s.active[0]!`). Seen right after every
   respawn in the journal; the action ended at once instead of defending.

## Change (branch autonomy-pax-20261130-183100-deaths)

- `SafetySituation.backOff?: boolean` (default true). `cover()` only offers backing out of range
  when it can back off; with no spot, wall, dig-in and no room it is refused ("nowhere to hide and
  no room to back off"), so fight (or what else is possible) wins instead of standing still.
- `ranged.ts` computes the retreat point (`run`, the capped point or the +16 last resort) before
  planning, passes `backOff: !!run`, uses it for `possible('retreat')`, only rules fighting out
  after a bad fight while some way to hide exists, and with no pick and no way to hide charges or
  closes in behind a shield instead of picking an impossible retreat.
- With only an arrow incoming and no active shooter it dodges or waits a tick instead of crashing.

## Tests

- `test/safety-plan.test.ts`: a generated test (300 random situations: 1-3 skeletons, strays,
  pillagers or bogged at 5-16 blocks, any health, weapon, armour, day or night) where nothing hides
  it and it can't back off: cover is never scored, it is refused for that reason, and the pick is
  fight. With room to back off, cover is still "away".
- Scenario generator `shooters_cornered` in `scripts/scenarios/generators/safety.ts`: 1-3
  helmeted skeletons or strays, no blocks, a bedrock floor (no digging in), by day or night, a
  small walled pen with the shooters on ledges outside it (no room to back out of range) or an
  open field, no sword or a wooden or stone one. Pass: alive after 2 minutes or the shooters dead.

## How to test

```
node --test test/safety-plan.test.ts test/ranged.test.ts test/ranged-cover.test.ts test/scenarios.test.ts
just testserver up
just scenarios safety --runs 3 --bot ../golemkit-mc-pax   # only against the local test server
```

Not run here: the scenarios (no local test server was up in this run).

## Not covered

The bigger cause is needs: Pax keeps respawning at world spawn with no bed spawn point and no
gear, at night, in a protected area. keep_spawn_bed and meet_needs own that; worth a separate look.
