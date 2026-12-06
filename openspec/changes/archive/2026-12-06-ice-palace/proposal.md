# Ice palace and big creative builds

## Why
The owner wants a second bot, a builder, to put up a big ice and snow castle in the style of a
fairy-tale ice palace once he has put it in creative. The builder handles a house in one go, but
a palace is tens of thousands of blocks: one build would take hours without saving progress, more
materials than an inventory holds, and an ordering pass that grows with the square of the cells.
It also has to pick a good snowy spot away from spawn and other people's things, and ask first.

## What changes
- `src/skills/icePalacePlan.ts` (pure): a parametric, symmetric ice palace (terrace, staircase,
  gatehouse, translucent walls, corner and gate towers with spires, frozen courtyard with ice
  spikes, a tiered keep with podium, arched windows, turrets, balcony, crown and spire), lights
  added until every spawnable surface is lit, plain ice kept away from light; `validatePalace`
  (fits, held, lit, reachable, no melting ice, no falling blocks); blueprint conversion; top and
  front text previews.
- `src/skills/bigBuildPlan.ts` (pure): sections (layer bands, big layers in strips, block and
  stack limits), the creative restock, progress and rate-limited whispers.
- `src/skills/bigBuild.ts`: `buildBig` runs construction's build on one section at a time, creative
  only, progress in storage, a recheck pass at the end. Survival refuses with the block count.
- `construction.ts`: `build` takes a blueprint made in code (`blueprint`, not in the action schema).
- `creative.ts`: `clearCreativeSlots`, `cruiseTo` (long flights in legs).
- `src/skills/palaceSitePlan.ts` (pure): ring points, places to avoid (spawn, a list, other bots'
  stores), the site verdict, `settings.palace`, the owner's answer.
- `src/skills/palace.ts`: the `icePalace()` skill: `palace_plan`, `palace_scout`, `palace_answer`,
  `palace_build`, `palace_status`. Not in the standard sets.
- `palace.*` toggles; `scripts/palace-test.ts` (`just palace-test`) on the local test server only;
  docs/guide/ice-palace.md.

## Not in scope
Survival gathering for the palace, commands or WorldEdit (never used), interior furniture.
