# Rollercoaster generated design

## Why
The owner wants a rollercoaster that actually rides: you get into a minecart at a station, it runs
the whole track and comes back to the station without stopping, derailing or flying off. Rails
are fussy in vanilla (the game picks a rail's shape from its neighbours as it goes in, slopes
can't curve, powered rails need power), so the design has rules the tests enforce and a ridden
minecart is simulated round it.

## What changes
- `src/skills/rollercoasterPlan.ts` (pure, new): `designCoaster` (a turtle lays the circuit: the
  station with a two-rail braking slope, boosters, a lift hill of powered rails, the top run, a
  drop, a square helix of one and a half turns round a core column, the return), knobs height,
  length, helix, theme, station; `validateCoaster` (closed circuit, every rail joined only to its
  two neighbours, slopes on straights only, flat curves, beds, redstone under boosters, no power
  into the brakes, head room, held and bottom-up), counts, blueprint, previews. Ground layer 1.
- `src/skills/rollercoaster.ts` (new): registers `rollercoaster` (loaded from
  `src/skills/index.ts` and by the blueprint viewer).
- `src/skills/blockstate.ts`: rail shapes turn with a blueprint (`rotateRailShape`);
  `src/skills/blueprint.ts`: rail shapes are valid state values.
- `src/skills/voxelPlan.ts`: a voxel design can say which blocks go in as attachments (the
  coaster's button and lanterns go in after the blocks).
- `src/skills/siteEntitiesPlan.ts`, `src/skills/bigBuild.ts`: a minecart standing on the design's
  own rails is not a stray vehicle (a cart parked at the coaster's station stays when the job's
  units are rebuilt or repaired).
- Tests: `test/rollercoaster.test.ts` with `test/coaster-helpers.ts` (vanilla rail placement and
  a ridden minecart, both pure); site entities; the viewer lists the design.
- `scripts/coaster-test.ts`, `just coaster-test`: builds the coaster on the local test server and
  rides it two laps.

## Not in scope
- Placing the minecart: blueprints are blocks; a rider brings one.
- The 1.21.2+ experimental minecart physics.
