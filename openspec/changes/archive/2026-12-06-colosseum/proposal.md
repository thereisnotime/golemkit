# Colosseum generated design

## Why
After the ice palace the owner wants a second showpiece for the creative builder: a Roman
colosseum that is recognisably the Flavian Amphitheatre (elliptical, arcaded storeys with the
three orders, an attic with velarium masts, a stepped cavea round a sand arena), parametric like
the palace and built by the same big-build section loop.

## What changes
- `src/skills/voxelPlan.ts` (pure, new): the grid, the view and the checks the palace had inside
  `icePalacePlan.ts` (block light, spawn surfaces, cells reachable on foot, blocks held to the
  ground, lights added where dark, counts, blueprint conversion, top and front previews), with a
  `Materials` description per design (which blocks give light, let light through, can't be
  spawned on or stood on). The palace uses it unchanged in output.
- `src/skills/colosseumPlan.ts` (pure, new): `designColosseum` (options with defaults and a
  scale knob, 95x79 by default), `validateColosseum` (fits, held, sand on blocks, lit, the arena,
  top walkway and roof reachable from the main gate), counts, blueprint, previews. Knobs: scale,
  hypogeum, ruined, velarium.
- `src/skills/colosseum.ts` (new): registers `colosseum` as a generated design (loaded from
  `src/skills/index.ts` and by the blueprint viewer), so the library, `build template=colosseum`,
  build jobs (`build_status`, `build_job change scale=...`) and the viewer see it.
- Tests: `test/colosseum.test.ts`.

## Not in scope
- A scouting and asking flow like the palace's (`build` at a spot covers it).
