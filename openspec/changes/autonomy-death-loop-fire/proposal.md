# Safety planner: count fire (burning zombies, the bot on fire)

## Problem

Death loop on Pax, 2026-12-03 (fingerprint `death_loop:fire`):

```
09:26 died: fire (Zombie) at 529 98 373 while defend; "Pax was burned to a crisp while fighting Zombie"
09:32 died: fall at 531 101 364 while go_home; "Pax hit the ground too hard"
09:55 died: explosion (Creeper) at 533 81 218 while creeper; "Pax was blown up by Creeper"
```

The fire death came in the morning, fighting a zombie. Zombies burning in the sun set whoever they
hit on fire (vanilla `Zombie.doHurtTarget`: chance 0.3 x difficulty, 2 x difficulty seconds), and
that fire goes through armour. The safety planner (`src/skills/safetyPlan.ts`), which the defend
reflex, retreat and stay_safe all follow, had no idea of fire: a burning zombie was scored like any
other zombie, it did not know the zombie would burn to death on its own within about 20 s, and
when the bot itself was on fire the fire still to come was not counted against its health. So it
kept standing and trading hits while burning.

## Category

Safety: not safe right now (mobs around, health running out to fire).

## Change (made on branch `autonomy-pax-20261204-085801-deathloop` in the golemkit worktree)

- `SafetyThreat.burning` (entity flag bit 0) and `SafetySituation.burning` (the bot, `clutch.burning`),
  read in `readSituation`.
- `dps`: a burning zombie kin (zombie, husk, drowned, zombie villager, zombified piglin; not under
  water) adds the fire its hits keep lit, at most 1/s, less what a shield blocks. `afterburn` adds
  the fire left after contact ends, from the hits landed. Both by difficulty (easy 0.3/2 s,
  normal 0.6/4 s, hard 0.9/6 s).
- `burnLife`: an undead burning in daylight (not at night, in the dark or in water) is in contact
  only until the sun has burnt its health away. Used by `undefended` (carry on) and `fight`; in
  `flee` a slow mob burning down does not count as following.
- The bot on fire, out of water: main already counts it (`burningS` from `burningSeconds`: 8 s
  after fire, 15 after lava, added to every option), so the `safety.burnS` setting this change
  first added was dropped when it was rebased onto main.
- Spec: `openspec/specs/safety/spec.md` "Fire is a cost".

Effect over 960 day situations (1 to 3 zombies at 1.2 to 12 blocks, health 4 to 20, fist to iron
sword, bare or iron armour): making the zombies burn turns a fight into flee or shelter 87 times and
never the other way. Non-burning cases are unchanged.

## Tests

`test/safety-plan.test.ts`, three generated tests:
- a burning zombie never makes fight, flee or carry on cheaper at night (any mix, gear, difficulty);
- zombies burning by day never make a fight the pick where the same zombies not burning would not,
  and do change some fights; a hurt bot with a wooden sword keeps off a burning zombie; a plain
  zombie in reach is still fought;
- the bot burning (`burningS`) adds its fire to every option and never lowers a death chance; in water nothing
  changes.

## Scenario generator

`scripts/scenarios/generators/safety.ts` `burning_zombies`: sun up (time 300 to 2000), 1 to 3
zombies or zombie villagers without helmets 5 to 12 blocks out (they catch fire), 30% a husk set
alight (`Fire:600s`, does not burn out by itself), 6 to 14 health, no sword or a wooden or stone
one, 30% leather armour, open ground or a walled yard; survive 90 s, all of them gone ends it early.
Listed in `docs/guide/scenarios.md`.

## How to test

```
node --test test/safety-plan.test.ts test/toggles.test.ts
just testserver up
just scenarios safety --runs 3 --bot ../golemkit-mc-pax     # burning_zombies among them
```

Scenarios were not run in this autonomy run (no shell access to the test server from here).

## Not covered here

The fall at 09:32 (go_home) is a movement problem and the creeper at 09:55 is handled by the
existing creeper hard rule and bait/hit choice; both are separate fingerprints if they repeat.
