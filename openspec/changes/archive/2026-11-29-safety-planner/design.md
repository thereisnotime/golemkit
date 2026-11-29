## Context
Each safety rule answered one incident with its own thresholds, and the order between them was a hand-written ladder or a score table (stay_safe 92/91/88/78/70/66...). Adding a case meant another rung and another interaction to get wrong.

## Decisions
- **One loss function.** Every option is scored as expected damage over a horizon H (60 s by day; at night until dawn, at most 300 s) + `deathWeight` x P(damage >= health) + fixed costs (shelterCost, baitCost, escortCost). P uses a normal approximation with a spread of about one 3-damage hit per expected hit. Precedence falls out of the numbers: a zombie in reach makes "carry on" and cover expensive, a long night walk makes go_home expensive, a sealed hole makes everything but hold pointless.
- **The night as a damage rate.** Being out in the open at night (or in the dark by day) costs `nightDps` a second, scaled by armour (vanilla armour formula on a 3-damage hit), weapon (bare hands 1.5x, strong 0.6x) and regeneration (food 18+ halves it); under a roof half, sealed or at home nothing, `dayDps` by day. This one number replaces maxWalk / maxWalkUnready / unpreparedForNight / homeAtNight.
- **Fight** generalises standPlan to any mix: mobs killed nearest first with the best carried weapon (cooldown, invulnerability frames), each hitting from arrival until its death (melee x `landed`, shooters x 0.7 accuracy with a line), flyers take twice as long, a creeper adds `swellChance(hits)` x its blast at 2.5 blocks.
- **Flee** costs the turn hits of mobs in reach (`turnHits`), one more each when too hungry to sprint, arrows until out of range, one more hit per mob that keeps following; refused when a mob that outruns the bot (vindicator, ravager, wolf, piglin brute, hoglin, zoglin, flyers, babies, a drowned in water) is within 12.
- **Cover** only against shooters with a line: time to hide (known cover, a wall with blocks, digging in, else backing off), melee mobs keep hitting there, then the shooters are still there (min of fighting them or half of running) unless they are undead by day.
- **Shelter** is "enclose itself by any means": walk out of a protected area (exitPoint, from Pax's night_shelter), get to land when on ice or water unless it can wall in with carried blocks, then dig and seal (bunker), wall in (needs digging to get out again), or a pillar against melee mobs only. Refused by day with nothing around, after `maxShelterTries` failures, in a hazard, or with no way to seal.
- **Eat** is a prefix: 1.6 s of eating under whatever reaches it, then the best other option with the food (and sprint) it gives.
- **Hard rules** stay outside the scores: a lit creeper within 6 blocks (evade or shield, techniques.creeperEscape), then drowning. The reflex referee is unchanged.
- **Hysteresis** is `stick`: the running option is that much cheaper. Walking home no longer flips to digging in at a distance limit.
- **Movement**: shelter walks with goto (GoalNearXZ / GoalNear) to the exit or land spot; goto hands over to the local movement planner (localMove.ts, landed alongside) when the pathfinder fails. `walkTo` in safety.ts is the one place to change if shelter should call localMove directly.

## Risks
- The constants (nightDps 0.25, landed 0.5, turnHits 2) are estimates from the incident logs, not measurements; every one is a live toggle. With no home, the planner digs in at night unless well geared, which is more cautious than before.
- Strict behaviour options: profiles with removed stay_safe options fail validation until updated.
