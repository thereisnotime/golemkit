# Out through the gate, and never through the wall

## Why
Review of the iron gate: the bot could walk in through the gate, but leaving still let the
pathfinder dig a wall block; the levers' wall block could in principle be a block that doesn't
carry power; reaching back for the far lever relied on the server allowing the use; and there was
no live scenario for gates.

## What changes
- A path prelude in the adapter's `goto` (`setPathPrelude`): navigation installs the gate walk
  (`installGateWalk`), so every walk to a fixed point on the other side of a known gate goes in or
  out through it first. go_home's own call is gone (one owner).
- The base's shell (walls stage and the stages upgrading it, `baseShell`) is no-break and no-place
  for the pathfinder (exclusion areas, Infinity) and the local planner (`shellOf` in its cells) once
  the gate is known; the gate's steps are no-place.
- The levers' host blocks get the role `lever_wall` (stone family and planks only); `conductive`
  and `roleConductive` in fortressPlan, checked by the validator.
- Reach-back fallback in `passGate`: from the doorway, then this side's lever when the door shuts
  in the way, else a note and the gate left open; never left in the doorway.
- Scenarios: `seq` and `block` goals, `tasks`, `storage` and `noDig` in the setup; movement
  generators `gate_iron` and `gate_wood`.
