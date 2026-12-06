# Walling in fails over and over: fix it in the safety planner

## Problem

Pax's `shelter` failed 8 times in 24 h, 6 of them within an hour, every time walling itself in:

```
12-06 11:53 walled in 2 of 2, 1 open at 535 74 119
12-06 11:59 walled in 4 of 9, 5 open at 531 80 112
12-06 12:02 walled in 0 of 1, 1 open at 535 75 119
12-06 12:03 walled in 3 of 4, 1 open at 535 77 120
12-06 12:39 walled in 1 of 6, 5 open at 201 64 414
12-06 12:40 walled in 0 of 5, 5 open at 201 64 414
```

## Category

Safety ("not safe right now": night, mobs). The failing part is the safety planner's shelter
option and the `enclose` method behind it (`src/skills/safetyPlan.ts`, `src/skills/safety.ts`).

## Causes

1. `enclose` worked out its cells from `position.floored()` at the start and counted again from the
   position at the end. Any move in between (placeAt walking to reach a cell, a zombie's knockback)
   or standing on a block lower than a full one (path, farmland: floored y is that block) moved the
   cells it was counting. "placed 2 of 2, 1 open" is that.
2. The body is 0.6 wide. Standing off the middle of its block, it pokes into the next column, and
   the server refuses a block placed there. Every error was swallowed, so "0 of 5" said nothing.
3. Cells were filled in a fixed order (sides at the feet, at the head, roof). A side over a drop has
   nothing to place against until the one above it is in, and some have nothing at all. The
   planner only compared the cell count with the blocks carried.
4. Nothing remembered that a method had failed. The planner picked the same `enclose` at the same
   spot until `maxShelterTries`, then gave up on shelter for the night.

## Change (in the golemkit worktree, branch autonomy-pax-20261206-124442-failures)

- `safetyPlan.encloseOrder(open, face)`: pure. Orders the open cells so each is placed against a
  solid block or an earlier cell; `stuck` lists the cells nothing reaches.
- `SafetySituation.encloseStuck`: with any stuck cell the planner doesn't offer `enclose`.
- `SafetySituation.shelterFailed`: shelter methods that failed tonight. The planner skips them
  while another way is left, and says so when none is. stay_safe fills it in and clears it at each
  change between day and night, as it already does for `shelterFails`.
- `enclose` in `safety.ts`: steps to the middle of its cell first (`localMove.centreInCell`), keeps
  one anchor cell (`feetCell`) for the whole build, places in `encloseOrder`, stops if pushed off
  the spot, and puts the first reason in the failure note.

## Scenario generator

`wall_in` in `scripts/scenarios/generators/safety.ts` (listed in `docs/guide/scenarios.md`):
nightfall, 12 to 32 dirt or cobblestone, 1 or 2 zombies; it starts against a wall on 1 to 3 sides
(walling in is cheap), on a dirt path or farmland, beside a 1-wide drop on 1 or 2 sides (those
sides are stuck, so it has to dig in or pillar), or on open ground, and 60% of the time off the
middle of its block. Pass: alive at 3 min, sheltered within 8 of the start at the end, at most 3
`shelter` runs.

## How to test

- `node --test test/safety-plan.test.ts`: two new randomized tests. A failed method is never
  picked again and a wall with a stuck cell is never picked (600 situations). encloseOrder places
  every cell against something and marks as stuck only the cells nothing touches (400 boxes).
- `tsc -p .` is clean. The full suite has 7 failures when run from outside the repo root (profile
  and demo tests that read paths relative to the working directory); none of them touch safety.
  Run it from the repo root to confirm.
- `just testserver up`, then `just scenarios safety --only wall_in --runs 3 --bot ../golemkit-mc-pax`
  (local test server only). I didn't run it in this session.
