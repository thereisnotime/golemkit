# Snowy ground: dig in only where the hole can be sealed

## Why
Production Pax on a snowy grove and slopes (6 Dec 2026, 08:20-08:23 UTC) left a fight for "dig
in and seal the hole beats fighting on (84.8 vs 15)", died in the half-dug hole, then retried
`shelter: dig` on the same ground; on earlier days "ground here is too thin or unsafe to dig a
shelter", and once a pillar refused "the block is still powder_snow". The shelter check thought
the ground would give it a lid where it can't: `snow_block` was on the hand-drop list (by hand it
drops nothing, with a shovel snowballs, never the block), ice drops nothing, snow layers were
read as the floor or as nothing, and powder snow under the surface ended the shaft at once.

## What changes
- New pure read `sealRead` (`src/skills/sealPlan.ts`): the column under the feet and what it
  carries say whether a dug shelter can be sealed and how (carried filler, a dug block that is
  filler with the tools carried, snowballs for a snow block, or none with the exact reason),
  with snow layers as a removable top that never counts as depth, powder snow in or under the
  shaft as no spot, and rough dig seconds. FILLER moves there from localMove.
- The safety snapshot's `diggable` is that read (plus `digS` for the shelter score and
  `digSpot`, the walk to the nearest ground within 8 blocks that can be sealed); the planner adds
  that walk to digging in or picks another way, and never digs in where nothing seals.
- `bunker`: walks to the nearest sealable spot when the one it stands on can't be sealed or a
  bunker failed there (spots that did not end sealed are passed over for 10 minutes), clears snow
  layers first, never digs into or over powder snow, crafts a snow block lid from snowballs, fails
  with the precise reason. Walling in digs snow layers of 2 or more out of the cells first.
- Requirements: `shovel` goal; on snowy ground (`ReqWorld.snowy`) `terrainGoals` puts it among the
  survival goals after the shelter blocks; meet_needs uses it.
- Scenario generator `snow_dig_in` (safety).
