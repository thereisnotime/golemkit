# Come when called, and no retreat loop at full health

## Why
Production Pax (07 Dec 2026, 21:24, near 533 109 143): pe4ka said "pax come here" and Pax replied
"can't: Path was stopped before it could be completed! Thus, the desired goal was not reached."
The defend reflex had just finished; the stop of its path landed on come's new path, and `come`
died on that first PathStopped and relayed mineflayer's text. Meanwhile the retreat reflex ran
every minute at health 20 because "a skeleton close": the safety planner rated "wall itself in (0
blocks)" at 3 against fighting at 44.9 (night), the shelter placed nothing ("walled in with 0
blocks"), waited a minute, and the next tick started it again. Pax stood in a closed cell with water
in it, which does not count as sealed, so the skeleton still counted as a threat. Retreats were not
fed to the no-progress guard, so it never ended.

## What changes
- `src/skills/comePlan.ts` (pure): reads a goto error (interrupted, no path, stuck, timeout,
  sheltered), decides walk again or give up, and words the reason for the player.
- `come` and `goto_player` walk through it: a path stopped or a goal changed while they hold the
  body is walked again (up to 8 times) from wherever the bot is, towards where the player is now;
  a real failure gets another go when the last walk got 2+ blocks closer (up to 2). Both are
  long-running, so a reflex that takes the body suspends them and they walk on afterwards. The
  intents brain says "coming" instead of "can't: preempted".
- `holdGoal` (follow) sets its goal again when something cleared or replaced it.
- Reflex referee (`reflexPlan.mayReplace`): a player's command is not taken over by `retreat` or
  `ranged_defense` while health is 16+ and nothing hurt the bot for 10 s.
- Safety planner: walling in with nothing open around it is refused ("walled in already"), and
  `enclose` itself fails rather than "succeeding" with 0 blocks. The situation counts waterlogged
  blocks, kelp, seagrass and bubble columns at the feet as water.
- A reflex `retreat` is noted for the no-progress guard as the route it took (shelter, go_home,
  flee), carried in its result data.
- Scenario generator `walled_skeleton` (safety).

Category: movement (come, follow) and safety (the retreat loop). The movement fix is in the
walk-to-player planner; the safety fix is in the safety planner and the reflex referee.
