# food Specification

## Purpose
How keep_fed gets a hungry bot fed: it eats what it carries (cooking raw food first), gets food through the requirements planner's food goal (chests, crops, remembered animal spots and food places, hunting, fishing, foraging, a search, a farm, starving rules), reports honestly when nothing can be planned, and farms between meals. Farm upkeep, seeds and food sources are here too.

## Requirements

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

### Requirement: Seed gathering
gather_seeds SHALL keep breaking the nearest grass it may break, working outwards up to its radius from where it started, until it has the seeds it wants, its time limit runs out (keep_fed: `seedMinutes`, default 4), the breakable grass runs out, a break budget of about 24 blocks per seed (48 to 400) is used, or 12 grass blocks in a row can't be reached. Grass in protected areas or near the world spawn SHALL be skipped without hiding grass further out. After each break it SHALL walk over the drops next to the broken block. Its result SHALL say how many grass blocks it broke, how many seeds it got of how many wanted, and why it stopped. A seeds chore or step that came back short while breakable grass is still in reach SHALL be paused 3 minutes instead of the usual pause.

#### Scenario: No seed in the first 18 grass
- **WHEN** gather_seeds wants 5 seeds and has broken 18 grass in 108 s with no seed, and grass is still around
- **THEN** it keeps breaking grass

#### Scenario: Nearest grass protected
- **WHEN** the nearest 64 grass blocks lie inside a protected base and more grass lies further out within the radius
- **THEN** gather_seeds breaks the grass further out instead of saying there is none

#### Scenario: Short run, grass left
- **WHEN** a seeds chore got 1 of 5 seeds when its time ran out and breakable grass is still in reach
- **THEN** the seeds chore is offered again after 3 minutes, not 20

### Requirement: Seeds from its chests
gather_seeds (`fromChests`, default true) and tend_farm (`fromChests`, when the farm is short of seeds) SHALL first take the farm's seed (wheat seeds for gather_seeds) from its own and configured chests near home, up to what is wanted, chests known to hold seeds first, then ones it never looked into, and break grass only for the rest. The between-meals chores SHALL count seeds seen in those chests (container memory) like grass in reach.

#### Scenario: Seeds in the pantry
- **WHEN** the 9x9 farm has 1 seed planted short of 80 cells, no grass is in reach and the pantry by home holds 35 wheat seeds
- **THEN** the seeds chore runs, gather_seeds takes the seeds from the pantry and tend_farm plants them

### Requirement: Reaching animals
When hunt can't get to an animal on foot (and `reach` is on, the default), it SHALL try once more with the budget from the pure `reachEffort`: up to 16 scaffolding blocks it carries (dirt, cobblestone and other stone, planks) for bridges and, for an animal above it, a pillar, and digging through or down when digging is allowed, within 45 seconds. It SHALL refuse, and say why, for an animal in a protected area or a remembered danger zone, by lava, more than 48 blocks away or more than 24 blocks above or below, or when it may neither dig nor place (or has no blocks and may not dig). While trying, the pathfinder SHALL NOT break or place in a protected area or danger zone, SHALL NOT walk through a danger zone, and SHALL NOT break a block with water or lava under it. An animal it still can't reach SHALL be left alone for 5 minutes and the hunt result SHALL say what it tried.

#### Scenario: Chicken across a gap
- **WHEN** a chicken is 20 blocks away across a ravine, the bot carries 30 dirt and the pathfinder finds no way on foot
- **THEN** hunt bridges with at most 16 dirt and kills the chicken

#### Scenario: Chicken deep in a cave
- **WHEN** a chicken is 51 blocks below the bot
- **THEN** hunt does not dig down to it, leaves it alone for 5 minutes and says it is 51 blocks below (more than 24)

#### Scenario: Animal in a protected area
- **WHEN** the only animal in range stands in a protected area
- **THEN** hunt places and digs nothing there and says it is in a protected area

### Requirement: Work while searching
While searching, find_food SHALL stop as soon as huntable animals (beyond the breeders) or a village farm come into view and remember the spot, SHALL note water, and when keep_fed asks for seeds SHALL break grass next to its path (no detours) until it has them. A waypoint over water or lava SHALL be replaced by dry ground closer in or a little round the ring, and SHALL only be skipped when every nearby candidate is known to be wet.

#### Scenario: Seeds on the way
- **WHEN** the farm fallback is on and the bot has 3 seeds with minSeeds 8
- **THEN** keep_fed asks find_food to pick up 5 seeds

#### Scenario: Waypoint at sea
- **WHEN** a waypoint lies on open water and the ground 16 blocks closer to home is dry
- **THEN** find_food walks to the dry point instead of skipping that direction

### Requirement: Farm upkeep and growth
tend_farm SHALL decide its cells with the pure `planFarmWork`: plant bare farmland first, then till and plant dirt inside the farmland's current square, then add cells a ring at a time towards the target size (default 9x9 around one water block), nearest the water first. It SHALL only till cells it has seeds for, SHALL NOT use the last `seedReserve` seeds for growth, and SHALL NOT till cells out of the water's reach, blocked or protected. When the centre water is gone and it has a bucket, it SHALL put the water back. start_farm SHALL only till as many cells as it has seeds for.

#### Scenario: Pax's small farm
- **WHEN** a farm has 7 farmland cells, 5 of them bare, and the bot carries 3 seeds
- **THEN** tend_farm plants 3 bare cells next to the water and tills nothing

#### Scenario: Trampled cell
- **WHEN** a cell inside the farm's square was trampled back to dirt and the bot has seeds
- **THEN** tend_farm tills and plants it before growing the farm

#### Scenario: Growing with a reserve
- **WHEN** a fully planted 3x3 farm has dirt around it and the bot carries 12 seeds with seedReserve 4
- **THEN** tend_farm adds the 8 cells of the next ring and keeps 4 seeds

#### Scenario: Water gone
- **WHEN** the farm's water block is gone and the bot has a water bucket
- **THEN** tend_farm pours the water back and the plot can be tilled again

### Requirement: Parallel farming
With `growFarm` on, between meals (food at least `farmAbove`, default 14), the pure `farmChore` SHALL pick at most one chore at a time, by day and out of danger: tend and grow its farm within 128 blocks, break grass when the farm is smaller than `farmSize` and short of seeds, start a farm once it has `minSeeds` even while food sources exist, and breed animals near home. Each chore SHALL rest a few minutes after it ran.

#### Scenario: Seeds and no farm
- **WHEN** the bot is fed, has no farm and carries 9 seeds while animals are around
- **THEN** keep_fed starts a farm

### Requirement: Breeding near home
Between meals, with `breed` on, keep_fed SHALL breed a pair of animals within 64 blocks of home (anywhere without a home) when it has their food: wheat for cows and sheep, seeds for chickens (keeping `minSeeds` seeds), carrots, potatoes or beetroot for pigs. `keepBreeders` SHALL still spare `keepAtLeast` adults of each kind when hunting.

#### Scenario: Wheat and two cows at home
- **WHEN** the bot is fed, by day, near home, with 4 wheat and two adult cows within 24 blocks
- **THEN** keep_fed breeds them

### Requirement: Shared danger signals
keep_fed SHALL treat as danger stay_safe's ranged danger (shooters calling for cover), 3 or more hostiles within 6 blocks, hostiles within 10 blocks at 8 health or less, and standing in a remembered danger zone. find_food SHALL NOT walk towards a waypoint in a remembered danger zone or whose straight way from the centre passes through one, and keep_fed SHALL NOT go to a remembered food spot inside one. These checks SHALL read the agent's core danger memory directly, whether or not the combat or ranged skills are loaded, and each check SHALL read it once.

#### Scenario: Two zombies at a distance
- **WHEN** two zombies are 6 blocks away and health is full
- **THEN** keep_fed still searches

#### Scenario: Zone to the east
- **WHEN** a remembered danger zone lies 60 blocks east of home
- **THEN** find_food skips the eastern waypoints beyond it

### Requirement: Farm water on cold ground
When start_farm finds no open water it may use, no remembered water spot and no bucket, and
farming.iceWater is on (default) and digging is allowed, it SHALL look for surface ice with land
next to it within its radius, then out to 96 blocks. The ice SHALL have air or snow above it, no
roof, and water or a solid block under it. It SHALL score each site like a water site, counting the
ice as water and not as a hazard. It SHALL break the centre ice standing on the shore, with a tool
that has no Silk Touch or a bare hand, never in the Nether, and SHALL check that water is there
afterwards. Water in a cold biome (temperature below 0.15), whether open, poured from a bucket or
from broken ice, SHALL be kept from freezing as farming.protectWater says. In auto, that is a cheap
block over the water, placed against a helper block on the shore cell next to it that it takes back;
it carries two cheap blocks or takes them from its chests. Without the blocks it uses a torch on that
shore cell, which gives the water light 12, and without either, two dirt dug from just outside the plot. In cover or torch mode it uses only that one. With off,
or with neither, it SHALL not use the site and SHALL say why. Protected areas, spawn clearance,
builds nearby, bad farm sites and lava stay ruled out.

#### Scenario: Pax's frozen lake
- **WHEN** home is by a frozen lake in a snowy biome, the bot has no bucket and no torches, and its chests hold dirt
- **THEN** it takes 2 dirt from its chests, breaks the shore ice for a water source, puts a dirt block over the water and starts the farm there

#### Scenario: A torch instead
- **WHEN** it has no cheap blocks but carries torches
- **THEN** it breaks the ice and puts a torch on the shore cell next to the water, which is then not tilled

#### Scenario: Nothing to keep it open
- **WHEN** it has no cheap blocks and no torches anywhere
- **THEN** it leaves the ice alone and the failure says the water would freeze again and what it lacks

### Requirement: Seeds from its chests for a new farm
start_farm SHALL take wheat seeds from its own chests near home before it breaks grass for them.

#### Scenario: Seeds in the pantry
- **WHEN** it has 0 seeds and its pantry holds 35
- **THEN** it takes the seeds it needs from the pantry and breaks no grass

### Requirement: Shore farms judged on their land
A new farm SHALL remember which cells of its square were land when it was made, where its water came
from, and what keeps the water open. Site health SHALL count only those cells when it decides whether
the farm is flooded. A frozen centre SHALL mark it bad, and so SHALL half of those cells turned to
water or ice. Farms without the record SHALL be judged on the dry field left: half the square wet
counts as flooded only when fewer than 8 dry cells (farmland or tillable) remain.

#### Scenario: Lake beside the farm
- **WHEN** a shore farm has half its square on the lake and its centre water is open
- **THEN** the site check says it is fine

#### Scenario: The water froze
- **WHEN** the centre of a shore farm is ice
- **THEN** it is marked bad ("the water froze")

#### Scenario: An older shore farm
- **WHEN** a farm without a land list has 46 of 80 cells water or ice and 34 farmland
- **THEN** the site check says it is fine

### Requirement: Food sources in order
farm_setup SHALL pick its long-run food source from settings food.sources (default repair, farm,
plot, animals, fish, forage): the first one the bot and the area allow. A lasting source (repair,
farm, plot) whose farm already stands SHALL win in its place and be tended; one that is not set up
yet SHALL be set up. A stock source (animals, fish, forage) SHALL run only while the food items it
carries plus those in its chests near home are below food.stock (default 12). A source that failed
SHALL be skipped for food.retryMinutes (default 60). A source left out of the list SHALL never be
used. The choice SHALL be reported with the reason for each source skipped before it, in
farm_setup's results, the food_sources action and the food skill's observation.

#### Scenario: Frozen shore, no farm, a base plot
- **WHEN** the bot has a bad farm it gave up on, start_farm failed 12 minutes ago, it has 3 seeds and its base keeps a farm plot
- **THEN** the active source is plot, and the status says why repair and farm were skipped

#### Scenario: Plenty of food
- **WHEN** fishing is the first source that fits and the bot has 20 food items
- **THEN** fish is the active source but no fishing session runs

### Requirement: Bad farms repaired or moved
When one of its farms is marked bad, repair_farm SHALL decide by farming.badFarm (default auto):
put it back when it reads fine now; in auto repair it when the job is small (at most
farming.repairMaxBlocks, default 16, flooded cells to fill with dirt; frozen centre water that can
be broken without Silk Touch and kept open; the centre water put back only with a bucket) and move
otherwise; in repair never move and tell the owners when it can't; in relocate never repair; in off
do neither. Water running over most of the field from above SHALL mean moving. After
farming.repairTries (default 2) repairs that didn't take it SHALL give up on that farm. A repaired
farm SHALL go back on its list, with its land cells recorded when it had none.

#### Scenario: Frozen centre
- **WHEN** a farm's centre water froze and it has a cheap block or a torch
- **THEN** it breaks the ice, keeps the water open and the farm goes back on its list

#### Scenario: Big flood
- **WHEN** 30 field cells are under water
- **THEN** in auto it starts a new farm elsewhere, in repair it leaves the farm and tells the owners

### Requirement: The base's farm plot
plot_farm SHALL turn the plot kept by the farm_plot base project into a farm when farming.plot is
on (default). With farming.plotWater auto (default) it SHALL use water within 4 blocks of every cell
(at its height or one above); on a plot of 5 and up it SHALL then pour water in the middle from a
water bucket it carries, one from a container it may take from, carried ice broken without Silk
Touch, an empty bucket filled at water near home, or a bucket crafted from 3 iron ingots (carried or
stored) and filled, in that order; a smaller plot keeps water in reach, else ice; without any of
these it SHALL make a dry plot with a torch in the middle. The result SHALL say where the water came
from or why there is none. Short of seeds for the cells the plot can take, it SHALL take them from
its chests, then break grass within farming.plotSeedRadius (default 32) of home, outside protected
areas and away from somebody's build. It SHALL till only as many cells as it has seeds and plant
each at once. It SHALL put torches up until every crop cell has light 9 or more, and in a cold biome
under the sky a torch close enough to give the middle water light 10. Stone or sand cells SHALL be
swapped for dirt only with farming.plotSwap on, with dirt from its inventory, its chests or the
material sources. When the plot grew past its plot farm, the food source SHALL run plot_farm again
and the farm SHALL keep its name and be extended onto the new square. The farm SHALL be tended like
any farm but never grown past the plot.

#### Scenario: Pax's plot
- **WHEN** the plot is grass inside open walls in a snowy biome, there is no water near and no ice item, and it has 3 seeds and torches
- **THEN** it puts a torch in the middle, tills and plants 3 cells and saves the farm as a dry plot

#### Scenario: A grown plot with a water bucket in a chest
- **WHEN** the plot grew from 3x3 to 7x7 around farm:2, a chest at home holds a water bucket and the plot has no water in reach
- **THEN** plot_farm takes the bucket, pours the water in the middle, plants the new cells and saves farm:2 as a 7x7 plot with bucket water

#### Scenario: No bucket, two iron ingots
- **WHEN** a 7x7 plot has no water in reach and the bot has no bucket, no ice and 2 iron ingots
- **THEN** the plot is dry and the result says "no water bucket, no bucket and 2 iron ingots (3 make one), no ice"

### Requirement: Own builds are not somebody's build
With farming.ownBuilds on (default), blocks it placed, its torches, its finished builds, its farms
(healthy or bad, with the fence ring) and farming.ownBaseRadius (default 12) blocks around its base
SHALL NOT rule a farm site out as somebody's build. A site ruled out for a build SHALL name the block.

#### Scenario: Its own torches by the lake
- **WHEN** the only placed blocks near a shore ice site are torches it put up
- **THEN** the site is not ruled out as somebody's build

