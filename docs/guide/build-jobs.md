---
scope: minecraft
---

# Build jobs

Every big build runs as a build job: the [ice palace](./ice-palace), and any [blueprint](/guide/goals-and-building#blueprint-format) of at
least `build.jobMinBlocks` blocks (1500) that `build` puts up in creative, a big library
blueprint or a generated design such as a fortress keep. The job is kept in storage
(`build.jobs`): one active job (running or paused) and a short history of finished and stopped
ones. Status, pause, edits and upkeep are the same commands for all of them. Base projects keep
their own queue and `project` command (they are short sessions of a survival bot, not one long
build).

| file | what |
|---|---|
| `buildJobPlan.ts` | the job model, migration, progress and ETA, the owner's operations, re-planning a changed design, who changed a block (pure) |
| `buildJobStore.ts` | the registry in storage, the designs a job can be re-made from, the runners per kind |
| `bigBuild.ts` | builds a job section by section (creative), the final recheck, upkeep |
| `buildJob.ts` | the actions, the `build` route, the area watcher and the upkeep timer |

## A job

A job has an id (`ice_palace-<time>`), the blueprint name, origin, facing, its sections (boxes
of layers and columns, bottom-up), which are done or skipped, timings and blocks still missing
per section, the generated design and its knob values (one entry per design version), block
swaps, the cells players were seen building, and the last upkeep result.

## Status

`build_status [job]` (also `!build_status`): phase (building section 13/29, paused, finished),
sections done/total, blocks placed/total and percent, blocks missing so far, the rate in blocks
per minute over the last five sections and an ETA, player-made cells left alone, swaps and
design changes, and the last upkeep. Without a job it shows the active one, else the last;
`job` takes an id, a blueprint name, `last` or a history number (1 = newest). The plain
`status` answer carries one line while a job is active ("build ice_palace 41% (12/29
sections), ETA 3.2 h"); skills give it through `SkillDef.headline`. `palace_status` shows the
palace's phase and its job.

## Control

`build_job <op> [args]` (owners for anything that changes the job):

| op | what |
|---|---|
| `pause` | a real pause: saved, the running build is cancelled, nothing restarts it (a castle job or a resume after a preemption sees it) until `resume` |
| `resume` | sets it running and starts it again (the palace through `palace_build`, a library job through `build_job_run`) |
| `stop` | ends the job; what is built stays, the job goes to the history |
| `skip <n>` | section n counts as finished without being built |
| `redo <n>` | section n is built again (a finished job opens again) |
| `sections` | the list: boxes, blocks, done/skipped/now, time taken |
| `swap <old> <new>` | a block for another in the sections not built yet (built ones keep theirs, so upkeep does not "fix" them) |
| `change <knob=value ...>` | a generated design made again with new knobs (`change scale=0.8`): finished sections stay on the old design, the new design's cells outside them are cut into new sections |

`job=<id>` in args picks another job than the active one.

## Player-made blocks

With `build.watch` on, the bot watches the area of the active job and of the last finished one.
A block change there is a player's when a player stood within reach and swung an arm just then
(or stood within reach while the bot was too far to have done it), the block is not in the
bot's own placement memory, and it is not the world's doing (water to ice, snow, grass, crops,
leaves, falling sand). Those cells are saved with the job and never dug, also when they look
natural (dirt, stone, snow, ice); the cell is forgotten when it is empty again. Cells it never
saw change fall back to the natural-block rule (`respectBuilds`). The bot's owners don't count
as players here: an owner ordered the build, so a block they put on its site is not marked and
falls back to that rule too (dirt or snow they dropped gets dug like the ground).

## Upkeep

With `build.upkeep` on, every `build.upkeepMinutes` (30) the bot re-checks the last finished job
against its blueprint and repairs missing or wrong blocks (creative only, when idle and within
160 blocks; chunks not loaded are not counted). It never removes player-made blocks. It records
the counts (checked, missing, repaired, left, player-made kept) with a fingerprint of the design
(`designPrint`: a hash of the blueprint's blocks, description and meta left out) and whispers an
owner when it repaired something. `build_upkeep` runs it now.

Two things make it go before the interval is up. When the design as the loaded code makes it no
longer matches the last pass's fingerprint (a reload changed the generator), upkeep runs at once
and builds the change. And when the last pass left blocks it couldn't repair, each code load gets
one go at them straight away, since new code may be what fixes them. A pass cut short by a
reload or another action carries on from its last section as soon as the bot is free.

## The whole box is the build's

With `build.clearArea` on (the default) every cell inside the design's box that the design leaves
empty, above its lowest solid layer, counts as air. A stone bridge, a leftover wall or water there
is dug out or soaked up with sponges like any other air cell, by the clear pass, the final check
and every upkeep round. The ground layer and what is under it are left as they are.

## Evicting hostile mobs

A mob standing in a build cell makes the server refuse the placement, and hostile mobs attack the
builders. With `build.evictHostiles.enabled` on (the default) a creative builder with an active
build site (its own running or paused job, or its group's job) sends the hostile mobs near the
site far away with a server command, so it needs operator rights. Every `every` seconds (60) it
looks for the mobs that damage a build (`types`: creeper, enderman and ghast by default; the
builders are in creative, so other hostiles can't hurt them, and every command is announced to
every operator) in its own entity list within `radius` blocks (8) of the site box, takes
the nearest `perRun` (6) and sends each with `/spreadplayers <x> <z> 0 16 false <uuid>` to a spot
`distance` blocks (200) from the site centre, in the direction that keeps them furthest from
players (the server puts them on safe ground there). One log line per run says how many and which
types (`evict hostiles`).

With `friendly` on (the default) animals, neutral mobs and untamed pet kinds on the site go too
(cows, sheep, untamed wolves, horses), because anything in a cell stops a placement.

It never attacks anything and only teleports. Players, villagers, wandering traders, golems, allays,
armor stands, tamed animals (an owner or the tamed flag), named (name tag) and leashed mobs are
never touched; with `friendly` off neither are animals, pets or neutral mobs (endermen, piglins)
unless `types` lists them, nor bosses and structure mobs (dragon, wither,
elder guardian, shulker, warden). `types` (comma separated) limits it to those mob names. With
`withoutSite` on it also runs around the bot when there is no build site. It only runs in the
Overworld (`/spreadplayers` picks the top block, the Nether's roof). In a group only one bot does
it for the shared site: the first by name of the members seen on the board in the last two
minutes. When the server refuses the command (not an operator) it logs that once and waits
`backoffMinutes` (60) before trying again. The rules are in `src/skills/evictPlan.ts`
(`planEviction`, unit tests in `test/evict-plan.test.ts`), the timer in `src/skills/evict.ts`.

## Migration

The first read after the update turns the palace's old `palace.build` (and the site from
`palace.state`) into the active job with the same sections done, so a palace in progress
resumes at the same section. `palace.build` is left in storage but no longer written.

## Toggles

`build.upkeep`, `build.upkeepMinutes`, `build.watch`, `build.jobMinBlocks`, `build.sectionBlocks`,
`build.evictHostiles.*`
(see [live config](./live-config)).

## Several bots on one build

Bots of one [group](./groups) (`group:` in golem.yaml) build one big design together from a
shared work board: units instead of sections, claims with leases, the final check by one bot.
`build_status` shows the group job first.
