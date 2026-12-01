# A fortress to live in

## Why
Pax settled in a snowy grove with nothing there, no bed, so every death respawned it at world
spawn 330 blocks away (19 deaths in six hours). Its owner asked for "a new proper fortress with
farm, walls that spiders cant climb and live there". The shipped fortress blueprint has walls a
spider climbs, no farm, no house and a fixed shape that ignores the ground.

## What changes
- `fortressPlan.ts` (pure): a parametric fortress generated for the settings and the ground (walls
  4+ high from stone with a lip spiders can't climb, a gated door, computed lights so no spawnable
  cell is dark, a hydrated farm plot with a fence, a house with bed, chests, table and furnace, an
  optional pen), a validator proving those properties, the base-project blueprint `keep`, the bill
  of materials, the site rules (start-over facts plus flatness, water, protection and a spawn
  band), ring scouting round spawn and the run's state machine.
- Generated blueprints (`registerGenerated`, `agentLibrary`): `build`, base projects and base
  safety find `keep` by name.
- Base projects: a blueprint's own working order (`meta.order`), a drawn farm plot
  (`meta.plotGlyphs`), stages worked from inside (`inside`), the gate found among several doors,
  the interior taken from the floor's own layer, `approveProjects`, and no waiting for a dawn that
  never comes.
- The `fortress` action and behaviour (armed by default on the companion variant, fires with
  `fortress.go`): scout, settle (home, anchor, bed first, spawn, chest), hand the build to base
  projects, tell the owner the site and the milestones.
- Toggles `fortress.*`; needs scenario `shelter_bed_first`.
