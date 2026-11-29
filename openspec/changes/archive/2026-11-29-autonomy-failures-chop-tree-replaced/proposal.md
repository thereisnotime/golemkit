# Autonomy detector counts "replaced" (an action interrupted from outside) as a failure

## Problem

`src/core/autonomy/detect.ts` skips failures whose message matches
`/\b(aborted|preempted|interrupted|cancell?ed|stopped|busy:|superseded|replaced by)\b/i`.
An action that loses the body to a new exclusive action ends with the bare message `replaced`
(`Agent.act`, src/core/agent.ts:476 and :483). That covers every behaviour switch in the behaviours
brain: `abortRunning(..., true)` starts the interrupt no-op at the same priority, and the running
action (chop_tree here) returns `replaced`. Because the detector only skips `replaced by`, every
ordinary switch shows up as a failure. The status tracker
(`statusTracker.ts` NOT_A_FAILURE), retry (`retry.ts`), the LLM runtime, hooks, the intents brain
and the controller's FOREIGN_STOP all treat a bare `replaced` as an outside stop already. Only the
detector doesn't.

## Evidence (pax, 2026-11-29)

Autonomy run 20261129-194248-failures: "chop_tree failed 11 times within 60 min: replaced", 99 in
24 h, all with caller `brain:behaviors`, at a different spot each time (526 97 374, 593 80 329,
599 85 331, 605 92 331, ...). That's chop_wood_loop / chores walking to a tree and being taken over
by a higher-scoring behaviour, which is normal scheduling. The chop never failed. It cost an
autonomy run and a coding session on a non-problem, and the same fingerprint keeps coming back
after the cooldown.

## Proposed change (done in the worktree branch autonomy-pax-20261129-194248-failures)

`detect.ts`: also skip whole messages that start with an outside stop the agent or the behaviours
brain produces: `replaced`, `yield`, `suspended`, `session ended`
(`/^(replaced|yield|suspended|session ended)\b/i`, anchored so a real failure that mentions
"replaced" mid-sentence still counts).

## How to test

`node --test test/autonomy.test.ts`: new test "detect: actions ended by a switch or a new action
... are not failures". Twelve chop_tree events ending `replaced` / `yield` / `suspended` /
`session ended` / `replaced by ...` raise no problem. The same count of "no natural tree within
32 blocks" raises a `failures` problem, and so does a message with "replaced" mid-sentence.
The whole autonomy test file passes (23 tests).

Optional follow-up: if churn ever does matter (one behaviour cut off over and over), detect it from
the controller's takeovers (`lastTakeover` / "taken over after Ns by X") as its own problem kind,
not as action failures.
