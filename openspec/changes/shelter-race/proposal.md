# Shelter race

## Why
The first scorecard of the new main on the test server had safety at 9/16 (baseline 86%):
five of seven deaths were the bot digging in with a zombie on its way. The planner counted the
dig at 3.5 s (it takes 8 to 13 s on the server, the first block inside the hole takes 3 s or
more), a mob that arrived first only hit for the remaining build time, and the bunker sealed a
zombie in with it or waited in an open hole. By day it hid from helmeted zombies and husks that
were still at the hole afterwards. Once up a pillar it climbed down again, since the walkers below
still counted as threats.

## What changes
- safetyPlan shelter: dig counted at 11.5 s, walling in at 0.9 s a block; a melee mob that gets
  there before the shelter is closed hits for the rest of the horizon; by day mobs that don't burn
  (husks, helmeted undead: `burns` from the equipment) are fought afterwards.
- `digInRace` (pure): before each block the bunker gives up up to one deep when a melee mob will
  get there first; a hole it can't seal, or with a mob in it, fails instead of being waited in;
  the bunker stands in the middle of the cell before digging.
- `perched`: on a pillar the walkers below don't count, so it holds there; no digging the perch.
- The hurt reflex no longer skips `shelter` outright; it uses the same planner check as for the
  other stay_safe options.
- Flee counts as cornered under 8 blocks of run room (was 16): a 30-block yard is room to run.
- Scenario driver: built by day, mobs that spawned while the bot was placed are killed before the
  real bot joins; night_shelter_needs ends just before dawn.
- A creeper that reaches a shelter before it is closed counts its blast; running scores the rest
  of the night as a later shelter when one is possible (run first, then dig in), not the open.
- ranged_defense no longer throws when arrows are incoming but no shooter has a line to it.
- New generators from production deaths: mixed_night, skeleton_zombie, creeper_fight.
