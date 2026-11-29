## ADDED Requirements

### Requirement: Known places
The snapshot SHALL list places away from here with animals or ripe crops: its own farms (ripe when in sight, due 20 minutes after it last tended them when out of sight), remembered food spots (animals, village farms) and a village farm in sight, outside danger zones, plus places the caller adds (keep_fed's `foodPlaces`). A mob not in sight SHALL be had from a known place with it before a search (walk there, then hunt or shear), and ripe crops at a known place SHALL be harvested there with no growing time. Places further than 64 blocks SHALL be used by day only (unless searching at night is allowed). A failed step at a place SHALL avoid that place, not the mob.

#### Scenario: A remembered cow spot
- **WHEN** no cow is in sight, searching is off and a remembered animal spot with cows is 300 blocks away by day
- **THEN** the food plan walks there and hunts

#### Scenario: Ripe wheat at its farm
- **WHEN** its farm 40 blocks away has ripe wheat and a crafting table is near
- **THEN** the food plan harvests there and bakes, well under the 25 minutes a new farm takes

### Requirement: Starving rules in the food goal
With the snapshot saying it has been starving at home with no food plan for `minutes`, the food goal SHALL search out to `starve.wideRadius` and at night too from `starve.widenMinutes`, and SHALL be a relocate step (start over somewhere with food) from `starve.relocateMinutes` when nothing else can be planned and a start-over can be carried out. The clock itself SHALL be pure (starveClock).

#### Scenario: Nothing even widened
- **WHEN** it has starved at home 31 minutes, nothing can be planned and a start-over can be carried out
- **THEN** the plan is one relocate step

## MODIFIED Requirements

### Requirement: Replanning and failed sources
The executor SHALL run one step through the existing actions (withdraw, craft, smelt, chop_tree, collect, gather_seeds, forage, dig_mine, find_target, find_food, goto, hunt, attack, shear, fish, harvest, tend_farm, start_farm, start_over) and plan again. A step that fails SHALL put its source (the block, the mob, fishing, the farm, a known place) on an avoid list for `requirements.avoidMinutes` (10) so the next plan takes another.

#### Scenario: A tree that can't be felled
- **WHEN** chopping the planned birch fails
- **THEN** the next plan skips birch for 10 minutes and takes another tree or a search
