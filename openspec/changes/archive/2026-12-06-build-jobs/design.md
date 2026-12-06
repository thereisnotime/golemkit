# Design

## Model

`buildJobPlan.ts` (pure) holds `BuildJob` and `JobRegistry`. Sections are stored as boxes
(`y0..y1`, `x0..x1`) with a `design` index. A cell belongs to the first section in the plan whose
box holds it (`sectionOf`), so after a design change the kept (finished) sections come first and
keep their cells; the new design's cells outside them are cut by `planSections` into new
sections after them. Swaps are stored with the section numbers that were unbuilt when asked, so
built sections keep their blocks and upkeep doesn't replace them.

## Concurrency

Every change goes through `updateJob(agent, id, fn)`, which reads the registry fresh from
storage. The section loop in `buildBig` re-reads the job before every section, so a pause, stop,
skip, swap or change from another action takes effect between sections. Pause and stop also
cancel the running build actions (`agent.cancelActions`). A design change while building cancels
and restarts the runner because section numbers change.

## Runners and designs

`buildJobStore.ts` has two small registries filled at module load: designs a job can be re-made
from (`registerJobDesign`, palace.ts registers `ice_palace` with its scale and useIce knobs;
generated library designs work through `runGenerated`) and runners per kind (`palace` through
palace.ts's build with its site and whispers, `library` straight to `buildBig`). `build`'s action
asks a route set by buildJob.ts first (construction does not import the job code).

## Who changed a block

`attributeChange` is pure. Facts are taken when the `blockUpdate` arrives (players within 12
blocks with their distance and the time since their last `entitySwingArm`, the bot's distance)
and judged 1.2 s later, when the bot's own placement is in its memory (`ownBlocks` or the
in-memory `placedRecently`). Removals and plants are not kept; natural transitions (fluids and
ice, dirt and grass, snow, leaves, crops, copper, falling blocks) are the world's. A player's
mark needs a player within reach who swung just then, or a player within reach while the bot
was too far. When unsure it is not marked: the natural-block rule still protects the rest.
`cellState`/`diffCells` take a `foreign` predicate that makes a cell blocked whatever its block;
big build sections pass the marks and `skipBlocked`, so such cells are left out instead of
failing the section.

## Migration

`migrateRegistry` runs when `build.jobs` is missing: `palace.build` becomes a `palace` job with
the same done list, the site from `palace.state` goes to meta. The first run fills the section
boxes from the blueprint and keeps the done list when the count matches (29 for the full
palace at 1400 blocks a section, checked in the test).
