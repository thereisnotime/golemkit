## ADDED Requirements

### Requirement: Food from the requirements planner
keep_fed SHALL NOT have a food ladder of its own. When hungry (food below `below`, or health below `healBelow` with food under 18) it SHALL eat ready food it carries; with only raw food it SHALL ask the requirements planner for cooked versions of it and eat those, and eat safe raw food (never raw chicken) when that fails and `eatRaw` is on; with nothing to eat it SHALL run the planner's `food` goal for what eating up to `until` takes plus `foodPoints`, through ctx.act, and eat what that brought. The planner's food methods SHALL include its chests, crafting (bread), smelting, ripe crops at a known place (its own farms, a village farm in sight, remembered village farm spots, the profile's `foodPlaces`; harvested and replanted), animals in sight or at a remembered animal spot (hunted sparing 2 adults of each kind), fishing, berries and kelp (forage), a search for animals out of sight (out to keep_fed's `searchRadius`), and a farm. Known places further than 64 blocks SHALL be used by day only, and walks of 64 blocks or more SHALL run as trips. keep_fed's options SHALL switch methods off (chests, hunt, cook, fish, scout, harvest) and limit the animals it hunts.

#### Scenario: Raw beef and a furnace to make
- **WHEN** a hungry bot with a cow nearby, 8 cobblestone, logs and a crafting table has nothing to eat
- **THEN** it hunts the cow, crafts a furnace, smelts the beef and eats until fed

#### Scenario: A village far away
- **WHEN** nothing is in sight or carried and the profile lists a village with crops 2977 blocks away
- **THEN** it walks there by day, harvests and eats

#### Scenario: A remembered animal spot that is empty
- **WHEN** the hunt at a remembered animal spot finds nothing
- **THEN** the spot is marked empty and the next plan takes another source

## MODIFIED Requirements

### Requirement: Rotten flesh as a last resort
With food at or below `eatRottenAt` (default 6; 0 turns it off), nothing to eat and no food the planner could get, keep_fed SHALL eat rotten flesh it carries.

#### Scenario: Starving with rotten flesh
- **WHEN** food is 5, nothing else edible is carried or can be got, and it has 18 rotten flesh
- **THEN** it eats rotten flesh

### Requirement: Critical report
When food is at or below 6 and the planner can plan no food, keep_fed SHALL tell its owner through the help desk what the planner says is missing and what would help (food, seeds, a pair of animals), at most once an hour. Between tries a starving bot SHALL hold the body near home (score 45: above chores, below stay_safe's night trip home) and wait 20 s when a plan exists for later, 3 minutes when none does, less when its food-related inventory changes.

#### Scenario: Nothing anywhere
- **WHEN** food is 6, no animal, crop, chest or water is around and searching is not possible
- **THEN** it is still hungry, never touches a villager, and the owner gets one message saying it is starving

### Requirement: Starving at a poor home
The starving clock (storage `requirements.starve`) SHALL run while food is at or below `starve.food` at home (within `starve.homeRadius`) and the planner has no food plan, and stop otherwise, keeping the last starvation start-over. The requirements snapshot SHALL carry the minutes on the clock, and the planner SHALL decide: from `starve.widenMinutes` its food searches go out to `starve.wideRadius` and at night too; from `starve.relocateMinutes`, when even that plans no food and a start-over can be carried out (the start_over behaviour armed and none under way, `starve.relocate` on, no crops growing on its farm, none in the last `starve.relocateCooldownHours`), the plan SHALL be a relocate step that starts over. A start-over SHALL reset the clock and keep its time for the cooldown.

#### Scenario: Widened
- **WHEN** the bot has starved at home for 10 minutes at night with no animal in sight
- **THEN** the plan searches for animals out to 1000 blocks, at night

#### Scenario: Start over
- **WHEN** it has starved at home for 31 minutes, nothing can be planned and start_over is armed
- **THEN** the plan is to start over somewhere with food

#### Scenario: No start_over
- **WHEN** the same, but start_over is not armed
- **THEN** there is no plan and it asks for help

### Requirement: Parallel farming
With `growFarm` on, between meals (food at least `farmAbove`, default 14), the pure `farmChore` SHALL pick at most one chore at a time, by day and out of danger: tend and grow its farm within 128 blocks, break grass when the farm is smaller than `farmSize` and short of seeds, start a farm once it has `minSeeds` even while food sources exist, and breed animals near home. Each chore SHALL rest a few minutes after it ran.

#### Scenario: Seeds and no farm
- **WHEN** the bot is fed, has no farm and carries 9 seeds while animals are around
- **THEN** keep_fed starts a farm

## REMOVED Requirements

### Requirement: Ladder order
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Widening search rings
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Far rings need gear or hunger
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Starving comes first
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Trips to known food places
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Breeders kept
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Farm fallback
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Rung-dependent wait
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Decisions logged
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Forage stopgaps
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Starving takes the closest sure food
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Fishing near home
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: Bread from wheat in its chests
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: The night scout the ladder picks actually runs
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.

### Requirement: A refused trip step rests
**Reason**: keep_fed's own food ladder is gone; getting food is the requirements planner's food goal.
**Migration**: see Food from the requirements planner; ladder options (rings, farRingsFrom, scoutGear, scoutHungerAt, scoutFoodFloor, riskyRingsFrom, ringMemoryMinutes, scoutRadius, scoutAtNight, starvingRangeAt, starvingRange, trips, tripRange, radius, chestPlace, anyCrops, keepBreeders, keepAtLeast, fishRange) are rejected; use searchRadius, foodPoints and the method switches.
