# Fortress air gap

## Why
The owner: "the fortress must have some air next to its walls so we ensure nothing can jump in or
crawl". A hill rising against the wall, a tree whose leaves reach the merlons or blocks piled by
the gate let a zombie walk onto the wall or a spider climb past the lip.

## What changes
- `src/skills/basePlan.ts` (pure): `clearanceRing` (the air cells round the outer walls: columns
  within `width` of a wall, from the layer above the ground layer up to `above` over the highest
  block next to them, planned cells kept), `withClearance` (the blueprint with them, box grown
  evenly so the centre stays), `clearanceOf` (knob parsing), `isTreeBlock`. `surveyStage` counts
  air cells (done when empty, todo when something diggable stands there).
- `src/skills/stockFortress.ts` (new): registers `fortress` as a generated design wrapping
  `blueprints/fortress.yaml` with the gap; knobs `clearance` (2) and `clearanceAbove` (2) in
  `settings.fortress`.
- `blueprints/fortress.yaml`: a `clearance` stage (role air, after walls).
- `src/skills/projects.ts`: the base blueprint comes from the library with generated designs;
  `clearance` comes right after `walls` in the default order; tree trunks in the gap may be dug.
- Docs: base projects (the air gap round the walls), base safety, blueprints, the building table,
  config reference.
- Tests: `test/base-plan.test.ts`.

## Not in scope
- A gap for other bases (any blueprint can use `withClearance` through a generator).
- Filling holes in the ground under the gap.
