# Design

## One guard, one choke point
The guard is pure over a block reader so it is tested without a server, and so `safeStep`, the
dodge leap check and the controller share it. The controller wraps the keys, not the pathfinder:
the pathfinder already pays for hazards in its step cost and presses its own keys, which the
controller never touches. It remembers what it pressed; when the real control state differs (the
pathfinder took over, holdStill's typing pause) it drops its own ask instead of pressing again.

## Redirect, don't turn
Executors aim the head at a target (fight, creeper). A refused step is turned aside with other keys
relative to the current yaw, so aiming is untouched. Without a safe direction within 90 degrees it
stops, and presses the opposite key while velocity still points at the hazard.

## Lava within a block
Lava spreads and knockback pushes: a cell next to lava is not safe to stand in. Moving along or
closer is refused, moving away is always allowed (comparing the lava count around the target with
the one where it stands), so a bot already by lava is never frozen in place.

## Stable layer
`air.ts` (stable) steers through the controller, so `steer.ts` and `stepGuard.ts` join the stable
layer (`src/core/reload/layers.ts`); `burnNeed` lives in survival.ts (reloadable) because it reads
clutch.ts.

## Trade-offs
The guard costs a few hundred block reads a tick while keys are held, more when it searches a safer
direction. `localMove` is unguarded: its plans already refuse drops into or beside lava and a stalled
planned step would replan forever.
