# Idle chores stay put while sealed in a pit at night

## Problem

On 2026-11-29 Pax logged `go_home failed: sheltered in a sealed pit, staying until morning` 9
times in 24 h. Two clusters were at 535 101 186 and 527 103 174, about 220 blocks from home. Each
failure took 0 ms, and they came in pairs a few seconds apart with `range: 2` and `range: 3`. Those
are the idle chores `rest_by_bed` (go_home range 2, night) and `go_home` (range 3, any time). The
journal shows the same sequence each time: stay_safe's shelter or hold is cut short (`replaced`),
the controller drops to the idle band, and the needs layer picks a night chore. That chore walks
home, `assertNotSheltered` refuses the walk, the chore cools down for a minute and the other chore
takes its turn.

## Category

Needs: the needs layer's idle chores picked work the body can't do right now. It isn't movement.
The walk wasn't trying to get somewhere and failing, it was refused on purpose. The safety
planner's decision (hold in the sealed pit until morning) is right. The idle planner was ignoring
it whenever stay_safe let go of the body for a tick.

## Change (golemkit worktree, branch autonomy-pax-20261130-191131-failures)

- `src/skills/needPlan.ts`: `ChoreState.sheltered?` (sealed in a pit at night). In `choreIdle`,
  sealed in means every chore except `look_around` returns "sealed in for the night". This is one
  rule in the pure chore planner, so it covers every chore that walks (go_home, rest_by_bed, and
  any later one), not just these two.
- `src/adapters/minecraft-java/needs/chores.ts`: the chore state reads `shelteredHere(bot)`, the
  same check that makes travel refuse, so the planner and the refusal always agree, including at
  dusk and dawn.
- `test/idle-chores.test.ts`: sealed 230 blocks from home, every chore but look_around is idle with
  that reason. Out of the pit, go_home is a chore again. The night pick is look_around or nothing.
- `openspec/specs/idle-chores/spec.md` and `docs/guide/needs-and-idle.md` describe the rule.

## Scenario generator

- `scripts/scenarios/mc.ts` / `driver.ts`: a setup can set `failLimit: { match, max }`. More than
  `max` failed actions whose message matches `match` is a violation.
- `scripts/scenarios/generators/safety.ts` `night_shelter_needs`: half the runs now have a home 30
  to 44 blocks off (past idle.radius, inside the cell), and every run sets
  `failLimit: { match: 'sealed pit', max: 2 }`. That covers the family: sealed or open ground,
  needs pending (no bed, hungry, sheep far off), a zombie or not, home far or none. A bot whose
  chores keep walking at the pit wall now fails the run, not just a bot that leaves the pit.
  (The generator sits with the safety ones because its main pass condition is surviving the
  night, sheltered.)

## How to test

- `node --test test/idle-chores.test.ts test/scenarios.test.ts` (passes)
- `tsc -p .` (clean)
- With the local test server up (`just testserver up`):
  `just scenarios safety --only night_shelter_needs --runs 3 --bot ../golemkit-mc-pax`.
  This wasn't run from the autonomy session (no test server here).

## Not covered

Other behaviours that call go_home outside the idle band (keep_spawn_bed, recover_drops,
keep_fed's walk home) still reach the same refusal if they ever outscore stay_safe while it's
sealed in. The journal shows none of them did here. If one shows up, the general fix is the same
idea one level up: the controller treats "sealed in at night" as a reason not to start behaviours
that need to travel.
