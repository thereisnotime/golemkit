# An iron gate on Hard

## Why
The fortress gate was a wooden oak door in the stone wall. On Hard, zombies, husks, zombie
villagers and vindicators break wooden doors, so the enclosure that is meant to keep mobs out lets
them in on exactly the difficulty where that matters most.

## What changes
- `fortress.gate` (auto | wood | iron, default auto): auto is iron on Hard (or when the difficulty
  is unknown), and on any difficulty when the bot has an iron door or 6 ingots to spare; wood
  otherwise; once iron it stays iron. The difficulty is read from `bot.game.difficulty` when the run
  settles and again while it builds (`gateKind`, `difficultyOf`, `decideGate`).
- The iron design: iron door in the wall, a lever on the wall face next to it inside and one
  outside (levers power the wall block, which powers the door), lip continuous over it. No pressure
  plate (zombies trigger it) or wooden button (arrows press it). Light computation unchanged.
- `validateFortress(m, { difficulty })` also checks the door kind fits the difficulty, the levers
  (one each side, on a full wall block next to the door), nothing else by the gate, and that no fence
  or fence gate is part of the perimeter (only full blocks and the door count as wall).
- Materials: `gateBill` (iron door from 6 ingots, levers from a stick and a cobblestone each); the
  stage `gate_upgrade` (after walls) gets its items through the requirements planner (`obtain`).
- Base-project stages get `strict` (role to item: an upgrade stage, the stand-in another stage
  accepted is swapped, only once the item is carried) and `obtain`. The walls take any door, so a
  wooden one stands in and the build never waits for iron.
- Walking through: `src/skills/gatePlan.ts` (pure) and `gate.ts` own every walk through a base's
  gate: a wooden door by hand, an iron door by the lever on the bot's side, then the same lever off
  from the other side. Base projects' inside stages use it, the survey remembers the gate
  (`base.gate`) and `go_home` walks through it when home is inside the walls.
- Lever on a wall is placed as a wall-mounted block (`familyOf`).
