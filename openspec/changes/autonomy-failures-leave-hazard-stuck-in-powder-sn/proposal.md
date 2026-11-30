# Local planner: get out of powder snow (deep, sunken, in strips)

## Problem

leave_hazard failed 14 times in a row at 535 101 182 (11-29 20:22, "stuck in powder snow: no safe
spot within 4 blocks", an older escape), and since it moved onto the local planner it still fails
in a powder snow field ("still in powder snow: no way within the window (dry ground)" at 546 109
165 on 11-30, 44 ms, so the search found nothing at all).

## Category

Movement: can't get from here to there (powder snow).

## Cause (src/skills/localPlan.ts)

1. Every label in a hazard cell counted as "in the hazard": no jumping, no pillaring, slowed. But
   every label other than the start got into that cell by digging its feet and head (walk, up and
   pillar clear them; drops and gaps never land in one). So from a patch sunk a block into the
   ground it dug the snow ahead and still could not step up out of it.
2. Powder snow under powder snow is not a floor. In snow 2 or more deep it had no move at all:
   no walk (no floor next door), no drop (not air below), no dig down (not on the ground).
3. A dry stand could not have powder snow, a cobweb or a berry bush beside it (hazardBeside). On a
   snowy slope with patches every dry cell has some beside it, so there was no goal in the window.
   Only being inside those hurts; lava and cactus beside still rule a stand out.

## Change (in the golemkit worktree, branch autonomy-pax-20261130-195201-failures)

- Labels carry `inHaz` (only the start can be in the hazard); a hazard cell a later label stands
  in is air for it (`bodyK`). Dominance prefers out of the hazard over in it at the same cell.
- New move from the start in a hazard: dig the hazard at the head, the feet and everything of it
  below down to the floor, then stand (or fall clear). It reuses the `digDown` step, so the
  executor (localMove.ts) is unchanged. In a 1x1 shaft of powder snow it clears and pillars out.
- `Grid.hurtsBeside` (lava, cactus, magma, campfire, dripstone) for the dry-stand goal;
  `hazardBeside` stays for drops and landings.

## Scenario generator

`scripts/scenarios/generators/movement.ts` `powder_snow`: the bot spawns inside powder snow, a
drift on the ground or a hollow sunk into it (1 to 4 deep, 3x3 to 13x13, solid or in strips with
dry ground between) or a 1x1 shaft, with nothing, blocks or a shovel; it walks to a point 10 to 16
away. The old powder_snow scenario was dropped because mineflayer's physics walks over powder snow
(its collision shape is a full block). This one starts inside the snow, as Pax was.

## How to test

- `node --test test/local-plan.test.ts`: new cases for a sunken patch, a pit 2 to 4 deep, a 1x1
  shaft (blocks, no digging) and a field of strips. All 41 pass.
- `just testserver up`, then `just scenarios movement --runs 3` (powder_snow among them). Not run
  in this session: shell access to the test server was not available.
