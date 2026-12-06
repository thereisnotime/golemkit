# Group builds

## Why

A big build (the Brasília cathedral is about 17k blocks at scale 0.6, 40k at 1) takes one
creative builder hours. Two or more bots should be able to build it together, faster, and the
build must not stall or lose work when one of them dies, disconnects or exits. The bots run as
separate node processes on the same machine, so they need something they all see.

## What changes

- `group: <name>` in golem.yaml (a name, or `{ name, dir, leaseS, renewS, strips, minWidth }`),
  validated by the profile schema and so by the instance check; lands in `settings.group`.
- A group work board shared across processes: one JSON file per group
  (`~/.local/share/golemkit/groups/<group>/board.json`, `$GOLEMKIT_GROUPS_DIR` or `group.dir`
  move it), changed only under a lock file with an atomic rename. Pure planner
  (`src/core/group/boardPlan.ts`) and I/O adapter (`boardStore.ts`).
- A group job is a big build cut into units: the big-build sections' bands of layers, each split
  west to east into strips, a unit waiting for the unit under it in its strip.
  A bot claims the lowest ready unit, renews a 60 s lease every 15 s, builds it with the normal
  section builder and marks it done; an expired lease puts the unit back, a refused renewal drops
  it. When all units are done one bot runs the final check under a lease.
- Player-made cells the watcher sees are kept on the board, so no bot of the group removes them;
  the group's own bots are never taken for players.
- `build_status` shows the group job: units done/total, percent, who works on what, ETA.
- New skill `groupBuilds()` (actions `group_post`, `group_build`, `group_control`, a timer that
  joins the group job) and `groupBuildBrain` for the owner's chat order. A group task runs just
  under the armed behaviours: above idle work, never above safety.
- Not in any stock variant: instances opt in (Pax and Gex don't change).

## Out of scope

Boards across machines, upkeep rounds of a finished group job, water (bucket) placement by the
hand builder (group builds of the cathedral use `pool=false`).
