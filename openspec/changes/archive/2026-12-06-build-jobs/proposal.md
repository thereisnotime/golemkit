# Build jobs

## Why

The owner asked why the palace needs its own status command. Status, pause, edits and upkeep
belong to any big build, not to one structure. A big build in progress also needs a real pause,
an ETA, a way to change the remaining part, upkeep after it is done, and a reliable way to keep
blocks players add in its area, even ones that look natural.

## What changes

- A build job registry in storage (`build.jobs`): one active job and a history. Every big build
  (the ice palace, a library blueprint or generated design of `build.jobMinBlocks`+ built with
  `build` in creative) runs as a job with id, blueprint, origin, facing, sections, done set,
  timings per section, blocks missing, swaps, design versions and player-made cells.
- `build_status [job]`: phase, sections, blocks and percent, missing, current section, rate and
  ETA; the generic `status` line carries a one-line build headline (`SkillDef.headline`).
  `palace_status` shows the palace phase plus its job.
- `build_job pause|resume|stop|skip|redo|sections|swap|change` (owners): a persisted pause the
  palace and castle jobs respect; change re-makes a generated design with new knobs for the
  unbuilt sections only; swap replaces a block in the unbuilt sections.
- Upkeep (`build.upkeep`, `build.upkeepMinutes`): re-check the last finished job and repair it,
  never removing player-made blocks; `build_upkeep` runs it now.
- Watching (`build.watch`): block changes in the job area made by a player (within reach, arm
  swing, not the bot's own placement, not a natural change) are saved per job and never dug.
- Migration: `palace.build` / `palace.state` become the active job with the same sections done.
