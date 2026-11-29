# By day it leaves the shelter

## Why
Production Pax walled itself in at night and then held there for several Minecraft days: the
night-shelter rule scored carrying on as the open "at night or in the dark", and a sealed cell is
always dark, so holding stayed the pick by day too.

## What changes
- safetyPlan `none`: only the time of day makes carrying on count as the open, never the light.
- The snapshot's `dark` (a cave by day) leaves out its own sealed cell.
- New safety scenario `dawn_leave`: sealed in a hole just after dawn, it must be out within 90 s
  (goal type `not`).
