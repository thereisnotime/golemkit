# build-jobs Specification

## Purpose
TBD - created by archiving change build-jobs. Update Purpose after archive.

## Requirements

### Requirement: Build job registry
Every big build SHALL run as a build job saved in storage with its blueprint, origin, facing,
sections, finished sections and timings; one job is active and finished or stopped jobs go to a
history.

#### Scenario: Migration of a palace in progress
- **WHEN** the bot starts with `palace.build` holding 13 of 29 sections done and no job registry
- **THEN** the active job is the ice palace with the same 13 sections done and the next run builds section 14

### Requirement: Generic status and control
`build_status` SHALL report the phase, sections and blocks done with percent, blocks missing, the
current section, the rate and an ETA for any job, and `build_job` SHALL pause, resume, stop,
skip, redo, list sections, swap a block and change a generated design's knobs for any job, the
changing operations for owners only.

#### Scenario: Pause lasts
- **WHEN** an owner pauses the active job
- **THEN** the running build stops and no castle job, resume after preemption or restart builds it until an owner resumes it

#### Scenario: Change keeps what is built
- **WHEN** an owner changes a generated design's knobs mid-build
- **THEN** the finished sections stay as built and only the cells outside them are built with the new design

### Requirement: Upkeep
With `build.upkeep` on, the bot SHALL re-check the last finished job every `build.upkeepMinutes`
and repair missing or wrong blocks, never removing player-made blocks, and record the counts.

#### Scenario: A block went missing
- **WHEN** upkeep is due and a block of the finished build is gone
- **THEN** the bot places it again and reports how many it checked, found missing and repaired

### Requirement: Player-made blocks
With `build.watch` on, the bot SHALL record block changes in a job's area made by a player and
never remove those blocks, whatever their type; cells it never saw change fall back to the
natural-block rule.

#### Scenario: A player puts dirt in the palace
- **WHEN** a player within reach swings and a dirt block appears in a palace cell
- **THEN** the cell is marked player-made and the bot builds around it instead of digging it
