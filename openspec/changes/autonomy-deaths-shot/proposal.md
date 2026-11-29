# Low health without armour: rest before chores, and don't charge skeletons naked

## Problem

1. Nothing in golemkit makes a hurt bot stop and heal. With `reflexes.retreatBelow: 0` (stand
   ground) stay_safe's `low_health` never fires, and even with it on it only backs off from mobs
   already close. Chores (upgrade_tools mining, check_chests, start_farm, find_food's ladder, the
   night walk home) keep running at 2 to 6 health, often underground or in the dark.
2. `rangedResponse` charges a shooter with any melee weapon at health 14+ and at most 2 shooters,
   whatever the armour. With no armour a skeleton arrow does about 4 (normal/hard), so crossing
   10 to 15 blocks of rough ground under fire costs 8 to 12 health, and the bot arrives at 2 to 6.

## Evidence

Pax, 2026-11-29: 31 deaths, 10 of them shot by skeletons or strays. No armour all day, stone or
wooden sword. Health when the first arrow landed: 13 (16:28, start_farm/find_food 85 blocks from
home), 10 (16:34), 8 (17:54), 2.2 (10:19, check_chests at y 22), 2 (10:17, upgrade_tools mining
cobblestone at y 34; prepare_trip refused trips with "health 2/20"). Skeleton hits: 14 in 4,
12 in 3, 13 in 3, 11 in 3. Food was 0 to 2 most of the night, so health never came back by itself.

## Proposed change

- stay_safe (or a new core `rest_up` behaviour): at `restBelow` health (default 10) with nothing to
  eat, hold still by day while natural regeneration works (food >= 18), dig in at night (bunker,
  walking out of a protected area first), until `restUntil` (default 16). Score above chores and
  the night walk home (70), below fights (88+) and keep_fed (90). Too hungry to regenerate by day:
  leave it to keep_fed. Pax carries this as `src/restUpPlan.ts` (`restStep`, `needsRest`) and
  `src/skills/restUp.ts`; the planner can move as-is.
- `rangedResponse`: require some armour (or a gear score) for `charge`, e.g. a `chargeMinArmor`
  (default 5) or `chargeGear` setting, else hide (cover, wall, dig in) as it does without a weapon.
- `bunker` with `untilDay: true` leaves at once by day; a `untilHealth` option would let a resting
  bot stay sealed in by day too when underground or in the shade, where daytime skeletons are.

## How to test

- Unit: `restStep` (hold by day with food 18+, none by day when starving, bunker at night, hold
  under cover, hysteresis between restBelow and restUntil). `rangedResponse` with a stone sword,
  health 20, armour 0 and one skeleton returns a hiding act, with armour 15 returns `charge`.
- Live, on a test server away from spawn and players: drop the bot to 8 health by a fall, no food
  on it: it should stop its chore and wait until 16; at night it should dig in.
