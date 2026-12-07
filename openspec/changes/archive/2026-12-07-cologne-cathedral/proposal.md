# Cologne Cathedral generated design

## Why
After the colosseum and the Cathedral of Brasília the owner wants a gothic showpiece the creative
group (Jax, Rax, Gex) builds together: "jax rax gex build cologne here". It is our own design,
generated and parametric like the others, with the real proportions at scale 1.

## What changes
- `src/skills/cologneCathedralPlan.ts` (pure, new): `designCologne` (scale 0.5 to 1, 0.6 by
  default: 61x97 and 98 high; scale 1 is 95x156 and 161 high with the towers at 157),
  `validateCologne` (fits, nothing falls, held, every block placeable bottom-up, lit, the nave,
  the choir and both tower halls reachable from the plaza, no unreachable place to stand, walked
  stairs with head room), counts, blueprint, previews. Knobs: scale, spires, buttresses, interior.
  Ground layer 1 (layer 0 is footing).
- `src/skills/cologneCathedral.ts` (new): registers `cologne_cathedral` as a generated design
  (loaded from `src/skills/index.ts` and by the blueprint viewer).
- `src/skills/groupBuildPlan.ts`: a build order for a group names another design even when it
  also says one of the group's own words ("build the cologne cathedral here" to the Brasília
  group); "cathedral" alone, now shared by two designs, names neither and stays the group's own.
- Tests: `test/cologne-cathedral.test.ts`; group order tests; the viewer test lists the design.

## Not in scope
- Stairs up the towers and the roof walks (the upper stages are ornament: their tops are capped).
- The real ground plan's every irregularity (the towers are square, the chapels equal).
