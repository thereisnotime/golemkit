## REMOVED Requirements

### Requirement: Risk-based retreat
**Reason**: Replaced by the safety planner (safety: Fight or get away by the numbers; Everyone asks the planner). retreatCheck now leaves a fight when an escape scores below fighting on.
**Migration**: `retreat.hits`, `retreat.floor`, `retreat.hysteresis` and `retreat.shieldBlocks` are gone; tune `safety.*` instead (`safety.shieldBlocks`, `safety.stick`).

### Requirement: Escape routes
**Reason**: The route order and its refusal ladder are replaced by the planner's ranking (home, bunker, wall in, pillar, sprint by score). The route runners (sprint steering, breaking contact, closing doors, hitting from the pillar) are unchanged.
**Migration**: `retreat.routes` and `retreat.homeRadius` are gone; switch options off with stay_safe options or `safety.*` costs.

### Requirement: No open fight when poorly placed
**Reason**: Night, armour and numbers are part of the planner's scores; defend goes home when the planner prefers it.
**Migration**: `retreat.avoidOpen`, `avoidFactors`, `minArmour`, `outnumberedAt`, `avoidRoutes` are gone.

### Requirement: Stand against one or two slow melee mobs
**Reason**: Generalised into the planner's fight and flee scores for any mob mix.
**Migration**: `retreat.standGround`, `standMobs`, `standMargin`, `standFists` are gone; `retreat.standLanded` and `standTurnHits` are now `safety.landed` and `safety.turnHits`.

### Requirement: No sprint escape when too hungry to sprint
**Reason**: Part of the planner's flee score (one more hit per mob within 6 when food is 6 or less).
**Migration**: none.

### Requirement: No running from faster mobs
**Reason**: The planner refuses fleeing from mobs that outrun the bot; the low-health and water back-offs are gone.
**Migration**: `combat.fightFastMobs`, `reflexes.retreatBelow` and `reflexes.waterFightAbove` are gone.

### Requirement: Creeper technique
**Reason**: `auto` now asks the planner (safety: Everyone asks the planner); `hit` and `bait` still force a technique and baiting near the base is still refused.
**Migration**: `combat.creeper.hitMinHealth` and `combat.creeper.minWeaponDamage` are gone; `safety.baitCost` weighs baiting.

### Requirement: Eat before a fight
**Reason**: Eating is the planner's eat-then-X option, used by defend before engaging and by the fight loop in a lull.
**Migration**: `combat.eatBeforeFight` still switches it off.
