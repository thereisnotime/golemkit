# Design: group builds

## Board

One JSON document per group: `{ version, group, job?, history }`. The job holds its kind, name,
spec (design, knobs, origin, facing, box), who posted it and who ordered it, status, units,
player-made marks, members (last seen, unit held) and the final-check lease. History keeps the
last five jobs without their units.

Every change is a pure function `(board, ...) -> board` in `boardPlan.ts`; `boardStore.ts`
applies it under a lock: `open(lock, 'wx')` (O_EXCL) with a token, read, change, write to a temp
file and `rename` over the board, remove the lock if it still holds our token. A lock older than
10 s, or one whose pid (on this host) is gone, is broken. Reads need no lock (the rename is
atomic). A local socket was the other option; a file needs no server process, survives every bot
exiting, and is easy to inspect and reset by hand.

## Units

`planSections` gives bands of layers (a big layer becomes its own band). Each band is cut along
the same strips (as many as fit `minWidth` columns, at most `strips`, default 4 and 10), so
every cell is in exactly one unit and there are no slivers. Level = band index; dependencies =
the unit of the nearest lower band in the same strip (its support). Waiting for the touching
strips too was tried first: on the live test it made one bot idle for minutes while the other
finished a slow underground unit. Units without cells are dropped; weight = solid blocks.

## Claims and leases

`claimUnit` clears expired leases, returns the unit the bot holds (renewed) or the lowest-level
ready unit, preferring the one farthest from units other bots hold (`spreadScore`) so they don't
stand on each other. Lease 60 s, renewed every 15 s by a Scope timer inside `group_build`; a
refused renewal aborts the unit's build (the bot drops it). A failure releases the unit with a
backoff (30 s doubling, at most 10 min); after five it is skipped (the final check retries it).
Completion is accepted from any bot (the blocks are in the world). An aborted run (preempted,
reload, stop) releases at once.

## Posting

Either bot hearing the owner posts. `postJob` joins instead when the same job (design, origin,
facing, knobs) is live, or when another bot posted within 30 s (the same chat line heard twice,
even if the owner's position differed by a block); a paused same job is resumed; anything else
replaces the live job (archived as stopped).

## Running

`group_build` (long running) loops: claim, build the unit with `buildCells` (the section builder
factored out of `buildBig`, unchanged for single-bot jobs), mark it done; with nothing ready for
20 s it ends and the skill's timer starts it again when something is ready. Priority:
`PRIORITY.behavior - 1`, so keep_fed and stay_safe and reflexes come first, idle chores, NPC
routines and the LLM after. Not creative: the timer whispers the owner once per job.

## Player-made blocks

The build-job watcher also watches the group job's box. Marks go to the board (union), so both
bots leave them alone. Group members are left out of the player list, and the nearest member
counts as "the bot" when attributing a change, so a mate building next to a player is not taken
for the player.
