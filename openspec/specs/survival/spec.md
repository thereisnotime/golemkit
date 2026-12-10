# survival Specification

## Purpose
TBD - created by archiving change air-wide-shore. Update Purpose after archive.

## Requirements

### Requirement: Shore from the middle of a lake
After getting air, when the local planner's window shows no way out, the drowning reflex SHALL search along the open water surface above the bot (not around the height of its feet) out to `reflexes.airShoreRadius` (48), then 96 and 128 blocks, for the cheapest way out (the swim plus the price of getting out): ground level with the water, a bank or ice edge one block above the surface, or a bank two above it that it can dig a step into or step up onto with a block placed in the water. It SHALL swim there at the surface, going back up for air when it runs low, climb out with the local planner, and try the next exit (up to three) when one fails. Banks three or more above the water SHALL NOT be exits.

#### Scenario: big lake
- **WHEN** the bot gets air 30 blocks from the nearest shore
- **THEN** it swims to that shore instead of sinking again

#### Scenario: Sunk below the bank's reach
- **WHEN** the bot has sunk 9 blocks below the surface of deep water with the bank 8 or more blocks off at sea level
- **THEN** it still finds the bank from the surface above it, swims there and climbs out

#### Scenario: Steep bank
- **WHEN** the nearest bank is two blocks above the water and the bot carries blocks but can't dig it quickly
- **THEN** it places a block in the water by the bank, climbs onto it and then onto the bank

### Requirement: Bunker not by water
bunker SHALL refuse a spot with water or lava in or beside the opening, and SHALL remember the opening until the bot is out again.

#### Scenario: By a pond
- **WHEN** water lies beside the cell the bot stands in at dusk
- **THEN** bunker fails with the water's position

### Requirement: Stuck watchdog
With `unstick.enabled` on, when the bot stays within `unstick.radius` blocks for `unstick.minutes` while at least `unstick.failures` actions failed, more than worked, and it is not sheltering in a sealed pit at night, the reflexes SHALL log the 3x3x4 blocks around its feet and run one unstick step every `unstick.stepSeconds`: the local planner (out of water or a hazard, off a tree or perch, up to the sky), a short random walk, and a whisper to an online owner at most every `unstick.reportMinutes`, then start over (boxed in, boxed_in runs instead; see Boxed in). A bot that is dry, not up a tree and has room to walk around SHALL only walk. The `unstick.noopRepeats`-th success in a row of the same action with the same result in that spot, and every one after it, SHALL count as a failure (0 turns this off).

#### Scenario: Four hours in a shaft
- **WHEN** the bot has not moved for 10 minutes in a flooded shaft while go_home and upgrade_tools keep failing
- **THEN** the planner gets it out of the water and up, and it tells its owner if it is still there after the ladder

#### Scenario: Standing at home
- **WHEN** the bot stands at home on open ground while its chores fail for 10 minutes
- **THEN** it only takes a short walk, it never digs through the roof

#### Scenario: Stuck in a tree
- **WHEN** the bot has stood on a tree top for 10 minutes while its walks fail
- **THEN** the planner gets it down to the ground before anything else

#### Scenario: The same success over and over
- **WHEN** flee keeps returning "got away from pillager" for 10 minutes without the bot moving
- **THEN** the watchdog counts those runs as failures and starts its ladder

### Requirement: Getting down from heights
get_down SHALL be the local planner with the goal "ground that is not leaves or a log, with room to walk off"; a walk that sticks up high SHALL get down through the pathfinder fallback.

#### Scenario: Tree top at world spawn
- **WHEN** the bot stands on the top leaves of a spruce 6 blocks up inside spawn protection with 20 health and goto fails
- **THEN** the planner walks it off the canopy, without digging, and the walk goes on

#### Scenario: Too hurt to drop
- **WHEN** the only way down is a hurting fall, the bot may not dig and has no health above the margin
- **THEN** get_down says there is no way and the bot stays

#### Scenario: Water below
- **WHEN** the bot stands on a pillar 20 blocks above water at 5 health
- **THEN** it drops into the water

### Requirement: Bigger drops when health allows
With `descend.enabled` on, the pathfinder's longest planned fall SHALL follow the bot's health: the longest fall that leaves at least `descend.healthMargin` health, at most `descend.maxDrop` blocks, never less than 3. Falls that hurt SHALL cost the pathfinder 4 per point of damage so it only takes them when there is no better way.

#### Scenario: Full health
- **WHEN** the bot has 20 health with the defaults
- **THEN** the pathfinder may plan falls of up to 10 blocks

#### Scenario: Low health
- **WHEN** the bot has 4 health
- **THEN** the pathfinder plans no fall that hurts

### Requirement: Local movement planner
The bot SHALL get from where it stands to a nearby goal (a cell, any of a set of cells, open sky, dry safe ground, ground off a tree or perch, closer to a far target, or a breath with the head out of water) with a planner over a window around it (`localMove.radius`, `localMove.height`) that walks, steps up, sprint-jumps gaps of up to 3, drops, swims, climbs ladders, pillars (also in water, raising the floor under it) and bridges with the blocks it carries, and digs. A dig's time SHALL count where it digs, five times with the head under water and five times afloat; standing on the bottom in water or on a block it placed there SHALL NOT count as afloat. Past 0 air drowning SHALL cost a point of damage every 10 ticks, counted with the falls against `localMove.healthMargin` (none at all with `localMove.allowDamage` off; fall damage ceil(fall - 3) times the landing's multiplier, none into water). A plan SHALL never land in or beside lava, powder snow, fire, magma, cactus, berry bushes or cobwebs, and SHALL never dig an unbreakable, protected, spawn-protected, refused or no-break block, a block next to lava, or one slower than `localMove.digCapSeconds`. The search SHALL stop at `localMove.maxNodes` nodes or `localMove.maxMs`; a goal beyond the window SHALL be approached by partial plans, up to `localMove.maxReplans` plans, re-planning whenever the bot ends up off the plan or a dig is refused.

#### Scenario: Tree top in spawn protection
- **WHEN** the bot stands on a spruce top 6 blocks up inside spawn protection with 20 health
- **THEN** it walks off the canopy and drops down, without digging

#### Scenario: Flooded sealed shaft
- **WHEN** the bot is at the bottom of a 7 deep flooded 1x1 shaft under a cobblestone lid, in walls it can't dig, with blocks and a stone pickaxe
- **THEN** it raises the floor with blocks and digs the lid standing, within its air; without blocks it has no plan at 10 health, since digging the lid afloat would drown it

#### Scenario: Pit without blocks
- **WHEN** the bot is 4 blocks down a stone pit with no blocks
- **THEN** it carves stairs up; with digging off it reports there is no way

#### Scenario: Under the ice
- **WHEN** the bot is under the ice of a frozen lake with bare hands and a hole 4 blocks off
- **THEN** it swims to the hole instead of breaking ice afloat

#### Scenario: Water over the lid
- **WHEN** the bot is sealed 3 blocks down by day with a pond over the lid and full air
- **THEN** it digs the lid, swims up and steps out; with almost no air it carves its way out through dry stone instead

#### Scenario: Flooded shaft with the rim out of reach
- **WHEN** the bot floats in a flooded 1x1 shaft whose rim is two above the water, without blocks
- **THEN** it digs a step into the wall at the surface and climbs out

#### Scenario: Cliff over water
- **WHEN** the bot stands on a 20 block cliff over a pond at 5 health
- **THEN** it drops into the water and swims ashore

### Requirement: Pathfinder fallback
With `localMove.enabled` on, when the pathfinder fails, stops short of its goal or stalls while the bot moved at most 2 blocks, or a walk to a fixed point gets no block closer for 30 s wherever the bot wandered meanwhile, goto SHALL run the local planner toward the pathfinder's goal and then try the pathfinder once more; after a run that got nowhere, no fallback SHALL run from the same spot within a minute.

#### Scenario: Wedged in a cliff face
- **WHEN** the pathfinder digs a few blocks into a cliff and then neither moves on nor fails
- **THEN** after 30 s goto stops it and the local planner takes over from there

#### Scenario: Home straight above a cave
- **WHEN** the bot stands 54 blocks under its home in a shaft and go_home's walk finds no path
- **THEN** the planner climbs it toward home window by window and the walk goes on from there

### Requirement: Out of the fire, into water
Burning out of the fire block with no water bucket, the reflexes SHALL run `leave_hazard` at once when water is within 4 blocks (it heads into it) or fire or lava is within 2 (it heads for standable ground 2 or more blocks from any).

#### Scenario: Burning by a lava stream with a pond close
- **WHEN** the bot burns beside lava with water 3 blocks off and no bucket
- **THEN** it walks into the water

### Requirement: Bunker never digs by lava
`bunker` SHALL look again before every block it digs and SHALL stop before a block with lava on any side, below, above or diagonally beside it, or with lava at the opening by then.

#### Scenario: Lava beside the second block
- **WHEN** the second block down has lava beside it
- **THEN** the bunker stops digging there

### Requirement: Bunker never seals itself in
`bunker` SHALL NOT place the lid where the local planner, with the lid in place, the dig cap on and one block fewer to build with, finds no way back out to the ground or the sky; it SHALL leave the hole instead (by hand through anything breakable if need be) and fail with why. The final climb out SHALL fall back to digging by hand past the dig cap.

#### Scenario: Ore walls and no blocks
- **WHEN** the shaft is walled with iron ore, it has no pickaxe and the lid would use its last block
- **THEN** it does not seal the hole and climbs out

### Requirement: Boxed in
When the bot has stayed within `unstick.radius` blocks for `unstick.boxedSeconds` (default 40) in a pocket of 4 cells or fewer to walk on, not sheltering on purpose, and the local planner finds no way down to the ground or up to the sky with what it may do there (walking, dropping, jumping, swimming, digging where it may break, pillaring where it may place), the reflexes SHALL run boxed_in at once, whatever failed or not, above behaviours, hooks and the LLM and below a player's command and the other reflexes. boxed_in SHALL first try the planner's ways out. Any block but the unbreakable ones (bedrock, barrier, end portal frame, reinforced deepslate, command, structure and jigsaw blocks, light) SHALL count as breakable for getting out, by hand if need be and past `localMove.digCapSeconds` (stone 7.5 s, deepslate 15 s, obsidian 250 s), the cheapest way first: where only such slow blocks keep it in, boxed_in SHALL dig out itself, logging each block it breaks, after crafting a pickaxe from what it carries when that is quicker overall, and SHALL NOT ask. Only where protected ground, unbreakable blocks or no digging keep it in, it SHALL ask once, to the online owners or in chat when none is online, with its coordinates ("I'm boxed in at X Y Z in protected ground and can't dig here; could you break a block next to me or move me?", or why it can't get out when the ground is not protected), hold the body without retrying, look every `unstick.boxedCheckSeconds` (default 10) whether a way opened and take it, and remind at most every `unstick.boxedRemindMinutes` (default 30).

#### Scenario: Pax at 543 84 67
- **WHEN** the bot stands in a one-cell pocket under a lid it may not break or place in, for 40 seconds
- **THEN** it asks once with its coordinates within about a minute, starts no other action while it waits, and walks out once the owner breaks a block next to it

#### Scenario: Pax at 573 84 45
- **WHEN** the bot is boxed in by stone, deepslate or ore with no pickaxe, on open ground, carrying spruce logs and cobblestone
- **THEN** it crafts a stone pickaxe when that is quicker, else digs by hand, and gets out without asking anyone

#### Scenario: Not protected after all
- **WHEN** the pocket is boxed in only by the inferred spawn square and the server lets a test break through
- **THEN** it digs out without asking anyone

### Requirement: No plan ends in a cage
A local plan to a cell, or a partial plan toward one, SHALL never end where the rules (no breaking, no placing) would keep it in: a cell it could not leave by walking, dropping, jumping or swimming and could neither dig nor pillar out of, while it could if the ground were not protected.

#### Scenario: A hole in spawn protection
- **WHEN** the goal is the bottom of a 1x1 hole 4 deep in protected ground
- **THEN** the planner does not drop into it; a partial plan stops at the rim

### Requirement: Drops while health can't come back
With food under 18 (no natural healing), the pathfinder SHALL plan a drop that hurts only while the bot's health stays 6 above `descend.healthMargin`, never one costing more than one point, and SHALL cost each point of fall damage four times as much as with healing. When a hurting fall or hunger lowers the drop limit while it walks a path, the rest of the path SHALL be planned again.

#### Scenario: Hungry walk down a hill
- **WHEN** the bot at 17 health and food 6 walks down a 48 block hill with steps of 4 to 6 blocks and a longer walk round
- **THEN** it takes falls of at most 4 blocks and stops taking hurting ones at 12 health

### Requirement: Deep water at low health
Under 14 health the pathfinder SHALL cost a block of deep water (water under it too) more the lower the health, so a dry way round wins where there is one.

#### Scenario: Food search across a bay
- **WHEN** the bot at 9 health walks to a food spot across deep water with a dry way round
- **THEN** it takes the way round
