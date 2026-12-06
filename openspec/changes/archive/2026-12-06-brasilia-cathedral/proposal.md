# Cathedral of Brasília generated design

## Why
After the ice palace and the colosseum the owner wants a modernist showpiece for the creative
builder: Oscar Niemeyer's Catedral Metropolitana de Brasília, recognisable at a glance (the
hyperboloid crown of 16 curved ribs pinched at a waist and flaring into an open crown, stained
glass between the ribs, the reflecting pool, the sunken nave entered by a dark ramp, the bell
tower and the baptistery). No usable schematic exists, so it is generated, parametric like the
colosseum and built by the same big-build section loop.

## What changes
- `src/skills/brasiliaCathedralPlan.ts` (pure, new): `designBrasilia` (scale 0.6 to 1.5, 96x87
  and 44 high by default), `validateBrasilia` (fits, nothing falls, held, every block placeable
  bottom-up, lit, the nave and the baptistery reachable from the plaza, walked stairs with head
  room, the pool water enclosed), counts, blueprint, previews. Knobs: scale, pool, bell_tower,
  statues, glass (peretti or clear).
- `src/skills/voxelPlan.ts`: `stairsWithoutHeadRoom` moves here from `icePalacePlan.ts` (the
  palace output is unchanged), and `hangingCells` / `hangingBlocks` count blocks with nothing
  under or beside them when their layer goes in (hanging only from above, or touching only
  diagonally).
- `src/skills/brasiliaCathedral.ts` (new): registers `brasilia_cathedral` as a generated design
  (loaded from `src/skills/index.ts` and by the blueprint viewer).
- Tests: `test/brasilia-cathedral.test.ts`; the viewer test lists the new design.

## Not in scope
- Placing water by hand with buckets (the command method places it).
- The hanging angels inside the nave (they hang from the roof, which the bottom-up rule avoids).
