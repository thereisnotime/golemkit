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

With `build.watch` on, the bot watches the area of the active job and of the last finished one (with `build.upkeep` on, of every finished building upkeep keeps, adopted group builds too).
A block change there is a player's when a player stood within reach and swung an arm just then
(or stood within reach while the bot was too far to have done it), the block is not in the
bot's own placement memory, and it is not the world's doing (water to ice, snow, grass, crops,
leaves, falling sand). Those cells are saved with the job and never dug, also when they look
natural (dirt, stone, snow, ice); the cell is forgotten when it is empty again. Cells it never
saw change fall back to the natural-block rule (`respectBuilds`). The bot's owners don't count
as players here: an owner ordered the build, so a block they put on its site is not marked and
falls back to that rule too (dirt or snow they dropped gets dug like the ground).

## Upkeep

With `build.upkeep` on, the bot keeps up every finished building it is responsible for, each on
its own `build.upkeepMinutes` (30) clock: its own finished jobs (the newest one per design, place
and facing) and its group's finished group builds (see below). It re-checks one against its
blueprint and repairs missing or wrong blocks (creative only, when idle and within 160 blocks of
the building; chunks not loaded are not counted). It never removes player-made blocks. It records
the counts (checked, missing, repaired, left, player-made kept; missing and left both count blocks to
place, blocks to dig and cells to clear, and each section's findings are logged with a few cells) with a fingerprint of the design
(`designPrint`: a hash of the blueprint's blocks, description and meta left out) on that job and
whispers an owner when it repaired something, naming the building.

Every minute it picks the job to look at (`upkeepPick` in `buildJobPlan.ts`), of those in range:
first a pass that was cut short (a reload or another action: it carries on after the last section
it got through), then a job whose design as the loaded code makes it no longer matches the last
pass's fingerprint (a reload changed the generator), then the job whose last check is longest ago
once its clock has run out, and last a job whose last pass left blocks it couldn't repair, which
gets one go per code load since new code may be what fixes them. A job that already ran in this
code load is due again by its cursor or its clock only, and one whose passes keep leaving the same
blocks (`UPKEEP_STUCK_MAX`, 2 passes in a row with no fewer left) is no longer retried on a load
until it gets some, or its design changes; its clock still brings it round. So a building that
always leaves blocks it can't place (Brasilia's ~1200) neither holds the others up nor runs on
every reload. The design fingerprints are worked out one building a minute after a load, the
nearest first.

A finished build whose box overlaps a newer one's is not kept up: the newer build stands there
now, and repairing the old one would tear it down. A build under construction (the bot's paused
job, the group's live job) is left alone. While the group's job runs, upkeep only fills the time
the bot has no unit to work: the group work comes first and cuts a pass short, which then carries
on from its cursor.

An owner can make a building strict with `build_upkeep {"job": ..., "strict": true}`: from then on
every block in its box that isn't in the blueprint goes on each pass (player-made blocks, lights,
chests; replaced with the design's block or dug), protected ground aside. `strict: false` turns it off.

`build_upkeep` runs a pass now: with `job` (an id, an adopted group build's id or design name) that
job, else the most overdue one wherever it is. `build_status` lists the buildings kept up, in
turn, with when each is next due and what the last pass left.

### Group builds

A bot in a [group](groups.md) with upkeep on also keeps up its group's finished group builds. The
group board's history holds finished jobs without their marks, so every 15 s the bot saves the
live job's player-made marks under its id (storage key `build.groupMarks`, the newest 12 jobs) and
adopts the finished build jobs of the history into its registry (`adoptGroupJobs`): one job per
design, origin and facing, the newest run, with the stable id
`group-<group>-<design>-<x>_<y>_<z>-<facing>`, kind `group`, the spec's knobs, box and section size,
and the marks saved for its runs as player-made cells. Adopted jobs live in a list of their own in
`build.jobs` (`adopted`, at most 20, the oldest go first), so they never push the bot's own
finished jobs out of its history (10) or the other way round, and they stay after the board's
history (5) has moved on. A later run of the same build brings its knobs, box and marks; the
upkeep record and the marks the bot's watcher noted since stay. The section boxes are worked out
by the first upkeep pass. `build_job` doesn't change an adopted job (`group_control` runs the
group's jobs). Bots of the group with upkeep off adopt nothing.

## The whole box is the build's

With `build.clearArea` on (the default) every cell inside the design's box that the design leaves
empty, above its lowest solid layer, counts as air. A stone bridge, a leftover wall or water there
is dug out or soaked up with sponges like any other air cell, by the clear pass, the final check
and every upkeep round. Water standing in the design's empty cells (ice that melted and ran into a
room, say) is soaked up with sponges nearest first before each part is built, since the builder
itself takes water for air. The ground layer and what is under it are left as they are.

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
