## Why
Pax started over and settled in a snowy grove: no grass for seeds, frozen water, a few rabbits. It starved to 1 health, died to a zombie villager with 223 items from the old base on it, and since it never placed a bed every death put it back at world spawn, 270 blocks away at night, where it died again (3 deaths in 3 minutes). The site rules let the grove through (the profile allowed snow), nothing made the bed urgent, the precious items stayed in its bag, and keep_fed's food floor kept it sitting at home at food 0.

## What Changes
- Spawn first: keep_spawn_bed scores `spawnBed.score` (42, above gear, farm and wood) while there is a home and the respawn point is not a bed at it; white wool from string (4 each) when short of wool; start_over clicks the bed right after placing it on settling.
- stash_precious: precious items (`stash.kinds`) go into a chest at home right after a start-over settles, and whenever the bot is weak (health, food, night, no armour) with `stash.carryAbove`+ of them.
- Site food check: start_over scores the food around a place (animals by size, grass plants, crops, berries, open water, a village; cut by `coldFood` where water freezes) and needs `minFood`; the fallback needs `fallback.food`; `maxMinutes` bounds the search.
- Starving at home: after `starve.widenMinutes` at food `starve.food` or less with nothing on the ladder, keep_fed widens the hunt; after `starve.relocateMinutes` it starts over (not while crops grow).
