# stay_safe: don't walk a long way home at night

## Problem

`stay_safe` with `homeAtNight` sends the bot home at night however far home is. After a death
without a bed, the bot respawns at world spawn with no armour, weapon or food. If home is a few
hundred blocks away, it walks there in the dark and dies on the way. Then it respawns and does it
again. `shelterUnprepared` (bunker until day) only applies when there is no home at all, and the
bunker refuses inside spawn protection, which is exactly where the bot respawns.

## Evidence

Pax, 2026-11-29: home at 527 103 373, no bed (`spawnBed: lost, respawned ... with no bed set`),
respawn point world spawn ~545 80 45. Between 18:28 and 18:34 it died 8 times. Each respawn was
followed by `go_home {range: 4}` from `brain:behaviors` (stay_safe 'night'), and it died 50 to 100
blocks south of spawn, on the mountain at y 110, to zombies, spiders and skeletons, lostCount 0
each time. That makes 28 deaths that day, most of them in the same respawn-then-walk pattern.

## Proposed change

In `src/adapters/minecraft-java/behaviors/safety.ts`:

- New options `maxNightWalk` (default 48) and `maxNightWalkUnready` (default 24). In `assessDanger`,
  when home is farther than the limit (the unready one when `nightUnready(bot)`), return 'shelter'
  instead of 'night'. Shelter is allowed with a home too, not only without one.
- Shelter in a protected area: walk to the nearest point outside it (search outward along a few
  directions, the home direction first, plus a margin), then bunker. Hold position when there is
  no way out within `maxExitWalk`.
- When the bunker fails on a spot (water beside it, bare stone with nothing to seal), try a spot a
  few blocks away, a limited number of times per night, then hold position. Don't fall back to the
  long walk.

Pax carries this as an instance behaviour (`night_shelter`, src/nightShelterPlan.ts with
`nightStep`, `exitPoint` and `retrySpot`, plus src/skills/nightShelter.ts). It scores 72, above
stay_safe 'night' (70). The planner can move into golemkit as-is, and Pax's copy can go once
stay_safe has the options.

Also worth checking: `recover_drops` (maxDistance up to 400) and trip behaviours starting long walks
at night right after a respawn.

## How to test

- Unit: `assessDanger` with night, home at 330 blocks, unready → 'shelter'; home at 20 → 'night';
  geared up with home at 40 → 'night'; unready with home at 40 → 'shelter'. `exitPoint` on a round
  protected zone lands outside it, on the home side when that isn't much farther.
- Live, on a test server away from spawn and players: set home 300 blocks off, sleep-skip off,
  die at night (fall, not admin commands). The bot should walk just out of spawn protection,
  bunker, and head home at daybreak.
