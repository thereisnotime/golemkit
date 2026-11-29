# Autonomy: a bare "replaced" or "suspended" abort is not a failure

## Problem

`src/core/autonomy/detect.ts` skips failures stopped from outside with
`/\b(aborted|preempted|interrupted|cancell?ed|stopped|busy:|superseded|replaced by)\b/i`. That
catches the NPC controller's own abort ("replaced by keep_fed (...)"), but not the reason the
action itself returns. When the controller switches behaviour it sends `npc_interrupt` through
`Agent.act`, and `Agent.act` aborts the running action with plain `replaced`
(`src/core/agent.ts`, `cur.controller.abort('replaced')`). The journal records that as
`go_home failed (brain:behaviors): replaced`, and the detector counts it as a failure. So every
behaviour switch during a long trip counts as a failure of the trip's action. `statusTracker.ts`
already treats `^(replaced|suspended|...)` as not a failure, so the two disagree.

## Evidence

Pax, 2026-11-29: "go_home failed 47 times within 60 min: replaced", 178 in 24 h, all
`(brain:behaviors): replaced` at 520 100 382 and around it (home is 527 103 373). That started an
autonomy run (`failures:go_home:replaced`). Part of it was a real flip-flop in Pax's own
night_shelter, fixed in the instance (walkSlack hysteresis). The rest is ordinary switching
between go_home users (stay_safe, keep_fed, chores, light_home, storage, recover_drops), and none
of it is a go_home failure.

## Proposed change

Also skip the exact messages `replaced` and `suspended` (anchored, so a real message that only
contains the word still counts):

```ts
const NOT_A_FAILURE = /\b(aborted|preempted|interrupted|cancell?ed|stopped|busy:|superseded|replaced by)\b|^(replaced|suspended)$/i
```

Made in the worktree `.worktrees/autonomy-pax-20261129-190647-failures` (detect.ts plus a test in
test/autonomy.test.ts).

A possible follow-up, not done here: an interruption that happens too often is still worth knowing
about, as thrashing rather than as a failure. For example, a "thrash" problem kind that counts
`replaced` aborts per action and per caller and reports which behaviour took over, using the
controller's `lastTakeover`.

## How to test

`node --test --test-name-pattern=detect test/autonomy.test.ts`: the new test feeds 16 `replaced`
and `suspended` aborts in 25 minutes and expects no problem. It also expects
"replaced the table but no planks" six times to still be a `failures` problem. Then run
golemkit's full check.
