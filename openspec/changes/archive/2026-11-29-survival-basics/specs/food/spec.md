## ADDED Requirements

### Requirement: Starving at a poor home
keep_fed SHALL keep a clock of how long food has been at or below `starve.food` at home (within `starve.homeRadius`) with nothing left on the food ladder. From `starve.widenMinutes` it SHALL widen the hunt (no food floor or gear rule for far rings, no starving range, `starve.extraRings` added). From `starve.relocateMinutes`, with `starve.relocate` on, the start_over behaviour armed, no crops growing on its farm and no starvation start-over in `starve.relocateCooldownHours`, it SHALL start over and tell the owner.

#### Scenario: food 0 at home for half an hour
- **WHEN** the bot has been at food 0 at home for 31 minutes, every ring empty and nothing growing
- **THEN** it starts over, packing the best things first
