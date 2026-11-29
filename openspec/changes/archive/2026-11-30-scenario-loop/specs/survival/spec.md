## MODIFIED Requirements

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
