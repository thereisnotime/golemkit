## Why
Pax died three times in four minutes on 2026-11-29, and a fourth time at 09:39 after fleeing two zombies at 11 health into powder snow, where a pillar can't be built, and freezing. It turned its back on a single zombie villager at 5 health (starving, no armour) and ran through home, a hole, a chokepoint and a sprint it couldn't do at food 0, taking a hit at every step; it hid behind cover from a skeleton with a zombie on it and lost 13 health; and it was blown up by a creeper while climbing out of a cave, because the creeper rules only ran inside a fight that had picked the creeper as its target.

## What Changes
- Fight or flee (standPlan.ts, retreat.standGround and five knobs): against one or two slow melee mobs it compares the damage of fighting them with its best weapon (bare hands included) against the hits running costs (turning in reach, no sprint when hungry, cornered), and stands when the fight leaves standMargin health or costs no more than running. Standing overrides the retreat estimate and floor, retreatBelow, avoidOpen, the underground climb-out and ranged cover with a zombie on it.
- The sprint escape route is refused at food 6 or less with a mob within 3 blocks.
- Creeper watch (creeperPlan.ts, creeper.ts, combat.creeper.*): every 250 ms during any action, run from or shield a lit fuse in blast range, hit (defend) or bait a creeper walking up, never bait near home. The reflex referee lets an urgent creeper take the body from anything but water_bucket. Real blast numbers (power 3, 6-block reach, exposure) in blastDamage.
- Bait as a selectable technique (combat.creeper.technique auto/hit/bait), also inside defend.
- The shield is crafted as soon as there is an ingot for it (and 6 planks of any kind); a shield it can make now ranks 0.7 in the gear need.
- defend eats before engaging when starving with the mob 5+ off (combat.eatBeforeFight); the lull rule eats at food 6 or less even at full health.
- Hazard blocks (hazardPlan.ts): pathfinder step cost for powder snow (unless leather boots), fire, magma, cactus, cobwebs and the like; no pillar or bunker in or on them; a leave_hazard reflex steps out of one.
