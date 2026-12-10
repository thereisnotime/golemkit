---
scope: minecraft
---

# Movement, protection and combat

How bots get around, what they learn about the world, and how they fight. These live in the
Minecraft Java adapter (`src/adapters/minecraft-java/`: helpers, reflexes) and the standard
skills, so every [variant](/concepts/variants-profiles) gets them.

## Long-distance travel

Mineflayer's pathfinder can only plan through chunks the bot has loaded, so a target thousands
of blocks away used to "arrive" without moving. `travel()` (in
`src/adapters/minecraft-java/helpers.ts`, re-exported from core, used by `goto`) walks in legs:

```mermaid
flowchart TD
  S(["goto 3000 blocks away"]) --> D{"remaining<br/>≤ 64 blocks?"}
  D -- no --> L["leg: aim 64 blocks<br/>towards the target"]
  L --> P{"progress<br/>≥ 8 blocks?"}
  P -- yes --> D
  P -- no --> A["detour: try ±30°, ±60°, ±90°"]
  A --> P2{"progress?"}
  P2 -- yes --> D
  P2 -- "no, 3 times" --> F(["fail: stuck at x y z,<br/>N blocks left"])
  D -- yes --> FIN["final approach<br/>GoalNear / GoalNearXZ"]
  FIN --> V{"really there?<br/>(≤ range+1, |dy| ≤ 3)"}
  V -- yes --> OK(["ok: arrived at x y z"])
  V -- no --> F
  classDef a fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef d fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef g fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef r fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  class S,L,A,FIN a
  class D,P,P2,V d
  class OK g
  class F r
```

- `goto` is **long-running**: LLM brains start it in the background and get an `actionDone`
  follow-up with the real outcome; `!goto` in chat replies when it ends.
- It only reports arrival when the bot actually stands at the target.
- It watches the bot's air: the pathfinder walks along lake beds and a sinking bot drowns, so
  below 12 of 20 air the walk stops, the bot gets air the way the [air reflex](#air) does (up,
  through ice or a roof, or to the nearest opening), and the trip carries on with water dearer
  (times `travel.waterCostFactor` per air break, at most `travel.maxWaterCost`), so the next legs
  go round the lake where there is a way round. Air breaks are remembered by place for
  `travel.rememberMinutes`: a trip starting within `travel.rememberRadius` of recent ones starts
  with water that dear already (a retry from the same shore doesn't take the same dive). After
  `travel.maxAirBreaks` on one trip it gives up with "kept running out of air under water" and
  `goto` swims to dry land nearby (`src/skills/travelWaterPlan.ts`).
- The pathfinder prefers dry ground: water costs 3 per block instead of 1, a block of water with
  water above it 2 more, one under a roof within 4 blocks 10 more, and one under ice 30 more
  (`waterStepCost` in `src/skills/airPlan.ts`, set up in the adapter for every movement:
  `goto`, `travel`, `go_home`, `reachMovements`). `travel`'s `avoidWater` raises water to 12.
  Under 14 health, deep water (water under it too, nothing to stand on) costs 4 more plus 2 for
  each point under 14 (14 a block at 9 health; `deepWaterCost`), so a hurt bot takes a dry way
  round where there is one: a food search took Pax into deep water at 9 health on 10 Dec 2026.
- Drops follow health (`settings.descend`, `descendPlan.dropPolicy`): fed (food 18 or more) the
  longest fall that leaves `descend.healthMargin`, 4 a point of damage; hungry, health doesn't
  come back, so one point a drop at most, only while health is 6 above the margin, 16 a point,
  and a hurting fall plans the rest of the path again with the lower limit (Pax lost 8 health
  in 6 falls down a hill, hungry, the same day).
- [Retries](/guide/profiles#retries) (`retry.actions.goto`) re-run it after "stuck" failures.

```ts
await travel(bot, { x: 640, z: 60 }, signal, { stepBlocks: 64, onProgress: p => log.debug('travel', p) })
```

## Protected areas

Servers refuse block breaking in some places (spawn protection, claims). A refused break looks
like success to mineflayer: it marks the block as air, then the server restores it. Bots learn
these areas instead of looping:

```mermaid
---
config:
  sequence:
    width: 110
    actorMargin: 30
    diagramMarginX: 10
---
sequenceDiagram
  autonumber
  participant B as Bot
  participant S as Server
  participant P as protectedAreas
  participant PF as Pathfinder
  B->>S: dig dirt at 545 70 45
  S-->>B: block_change:<br/>dirt is back
  B->>P: markProtected(545 70 45)
  P->>P: a second refusal nearby,<br/>5 s to 5 min later:<br/>new zone (radius 20),<br/>save data/<br/>protected-host-port.json
  P->>PF: digging inside<br/>zones costs ∞,<br/>re-plan now
  Note over B,PF: collect / chop_tree skip blocks in zones,<br/>walk out once if everything nearby<br/>is protected
```

- One refusal is only a suspect: a lag rollback looks the same. A zone needs a second refusal
  within 8 blocks, 5 seconds to 5 minutes after the first (a rollback reverts several blocks at
  once, so refusals in the same burst count once), or a confirmed one (a refused placement inside
  vanilla spawn protection). The pure check is `refusalVerdict` in `src/core/protection.ts`.
- Crop, farmland and plant breaks (tilling and planting in `tend_farm` and `start_farm`, grass
  broken for seeds, kelp) never make a zone (`markProtected(pos, { crop: true })`): a harvest
  rollback during lag once put a false zone over Pax's farm.
- Zones are saved per server and loaded on every start, for every bot on that server: all of
  them share `data/protected-<host>-<port>.json`, so one bot's false zone stops the others too.
- On a server with no protection plugin or mod, set `settings.world.protection: spawn` in the
  profile. Only vanilla spawn protection refuses breaks there, so a break undone more than
  `world.spawnProtection` + 8 blocks from world spawn (on x or z) is lag and never makes a zone
  (`agent.markProtected`, world spawn from `adapter.worldSpawn()`). When the bot spawns it also
  drops the saved zones that far out (`ProtectedAreas.prune`), the ones learned before the
  setting or by a bot without it. One lag spike once made zones over the palace and the
  cathedral sites and stopped both builds.
- `agent.protectedAreas.isProtected(pos)`, `agent.markProtected(pos)` from code.
- `digBlock()` (skills/world.ts) throws `DigRefusedError` on a refusal; skills that dig use it.
- Only the dug block coming back counts. NeoForge echoes the block when digging starts and then
  sends air, and a creative build places the next block into a dug cell within 200 ms: neither
  is a refusal. In creative a sword (or trident, mace) is put away before digging, since a
  creative player can't break blocks with one.
- Vanilla refuses at the start of a dig: the block is sent back then and nothing after, while
  mineflayer has set the cell to air when it finished. That is a refusal too (`digBlock`,
  `watchRefusedDigs`), and the cell shows the block again; before, the bot thought it had dug a
  hole it could not walk into. mineflayer-pathfinder's `removeAllListeners('diggingCompleted', fn)`
  dropped every dig listener, so the pathfinder's own digs went unwatched; the adapter makes that
  call remove only the listener named.
- A dug block the server sent air for after the dig was let through (`watchRefusedDigs`'s
  `onAllowed`, `agent.markAllowed`). Near a zone (64 blocks) those are kept with the zones
  (`allowed`, one per 3 blocks, at most 128): one inside the inferred spawn-protection square turns
  the square off (`descendPlan.spawnSquare`), and a cell within 1 block of one is not protected for
  the [local planner](#local-movement-planner). A local move that finds no way, where there would be
  one with the square read as free, tries one break first (`guessedDig`: a block on the way out
  that only the square protects, or one beside it when the way needs placing): the server's
  answer settles the guess. Pax took 543 84 67 for spawn protection from a
  single refusal 16 blocks off the spawn, and sat 130 minutes in a bunker the server had let it dig.
- The local planner, `bunker` and `shelter` read protection the same way (`protectionAt` in
  `localMove.ts`: a zone, or the square), so a bunker never goes where the planner could not break
  its seal again.
- Delete `data/protected-*.json` if a server's protection changes (with `world.protection: spawn`
  the zones away from spawn go by themselves at the next spawn).

## Hostile mobs

`isHostile()` decides what bots fight. minecraft-data marks some aggressive mobs as plain
"mob", so they're added explicitly; neutral mobs are never targeted proactively.

| | mobs |
|---|---|
| hostile (data says so) | zombie, skeleton, creeper, spider, drowned, witch, ... |
| also hostile | phantom, ghast, slime, magma_cube, shulker, hoglin, ender_dragon |
| never targeted | enderman, piglin, zombified_piglin (neutral), evoker_fangs, skeleton/zombie horses |
| modded | from the [registry sync](/concepts/neoforge#_4-modded-item-and-entity-names); `ars_nouveau:wilden_*` built in, more via `settings.moddedHostile` / `MC_MODDED_HOSTILE` (NeoForge platform) |

**Flying mobs** (phantom, ghast, vex, blaze, breeze, ...) aren't chased on foot: the bot holds
position, tracks them and swings when they dive into reach. Reflexes look up to 20 blocks for
flyers that hit and climbed away, and never try to outrun them.

## Weapons

`fight()` picks what to hit with for each target and re-checks before every swing
(feature flags `combat.*`, live via [`!config_set`](../guide/live-config)):

- **adaptive melee** (`combat.adaptiveWeapon`): scores swords, axes, tridents, maces and tools by
  damage × attack speed with enchantments that apply to this target (Sharpness everywhere,
  Smite vs undead, Bane of Arthropods vs spiders); switches to the hardest single hit when one
  hit kills, and to an axe against a player carrying a shield (an axe hit on a raised shield
  disables it for 5 s). No mob blocks with a shield; vindicators and piglin brutes swing axes,
  which disable the bot's own shield instead. Off: the old fixed sword > axe order.
- **ranged** (`combat.ranged`): with a bow or crossbow and arrows, shoots flyers (phantoms,
  ghasts) and targets more than 6 blocks away, leading moving targets.
- **ranged aim**: arrows are aimed with real arrow physics (gravity 0.05, drag 0.99 per tick)
  and lead the target by its velocity, measured while the bow draws.
- **shield** (`combat.shield`): raises a shield against skeletons, pillagers, blazes and other
  ranged mobs while closing in, and between swings at point-blank archers. A shield already in
  the offhand counts (it used to be missed).

Unknown modded weapons count as a generic sword/axe by name.

## Fighting

`fight()` (loop in `src/skills/fight.ts`, pure decisions in `src/skills/tactics.ts`) runs at
50 ms ticks:

```mermaid
flowchart TB
  P(["defend: threats around"]) --> T["pick target<br/>lit/close creeper ›<br/>archer in sight ›<br/>nearest melee<br/>(never players, villagers,<br/>golems, pets, named;<br/>neutral mobs only<br/>while they attack)"]
  T --> L{"stop?<br/>outnumbered,<br/>health ≤ 4 with food,<br/>chased past maxChase,<br/>water/lava/drop/<br/>dark cave,<br/>no progress 3 s"}
  L -- no --> M["melee step<br/>(below)"]
  M --> L
  L -- "health ≤ 4,<br/>food" --> H["back off, eat,<br/>re-engage"]
  L -- outnumbered --> O["pillar 2 and hit<br/>from the top,<br/>or go home,<br/>or back off"]
  L -- "archer out<br/>of reach" --> LOF["back out of its<br/>line of fire"]
  H --> T
  H ~~~ LOF
  classDef a fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef d fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef g fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef r fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  classDef v fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
  class P,T a
  class L d
  class M v
  class H g
  class O,LOF r
```

A mob a fight leaves (down a drop, in water or lava, in a dark cave) is remembered for a minute:
the reflex that starts a fight before the first hit (a creeper within 7, a mob within 4) leaves it
alone in that time unless it comes within 3 blocks. A creeper in a hole by the base set that reflex
off 13 times in 20 minutes.

Each melee step:

```mermaid
flowchart TB
  M(["melee step"]) --> R{"in reach?<br/>eyes → hitbox ≤ 3"}
  R -- no --> A["approach<br/>pathfinder far,<br/>steer close by;<br/>archers: zig-zag<br/>or shield;<br/>spider on a wall: wait"]
  R -- yes --> C{"charged?<br/>1 / attack speed"}
  C -- "first hit" --> SK["sprint hit<br/>(knockback)"]
  C -- "≤ 300 ms left" --> J["jump"]
  J --> F["falling + charged:<br/>crit ×1.5"]
  C -- "not yet" --> S["spacing<br/>&lt; 2.2 back,<br/>&gt; 2.9 forward,<br/>else strafe<br/>(safe steps only)"]
  SK --> B["step back out<br/>of its swing"]
  F --> B
  B --> S
  S --> E{"lull and<br/>hungry?"}
  E -- yes --> EAT["eat"]
  A --> BK(["back to stop?"])
  E -- no --> BK
  EAT --> BK
  classDef a fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef d fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef g fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef v fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
  class M,A,BK a
  class R,C,E d
  class SK,J,F,B,S v
  class EAT g
```

- **Timing**: the swing waits for the held weapon's full charge (sword 625 ms, iron axe 1.1 s,
  stone axe 1.25 s). Switching items resets the charge, so the timer restarts too.
- **Crits** (`combat.crits`): jump when the charge has ≤ 300 ms left, hit once falling. Not in
  water, not under a low ceiling, not against a creeper (no time). The first hit of a fight is a
  sprint hit for knockback instead.
- **Spacing** (`combat.strafe`): zombies reach about 1.4 blocks between centres, the bot 3 blocks
  from its eyes. It keeps 2.2 to 2.9 blocks, strafes between swings, steps back after a hit.
  Every step is checked: no water, lava or fire, no drop over 2 blocks.
- **Archers**: shot with a bow when it has arrows; otherwise approached in a zig-zag sprint, or
  behind a raised shield. When it can't get closer for 3 s it backs out of the line of fire.
- **Spiders** on walls aren't followed; it waits on the ground for them to drop.
- **Chase limit** (`combat.maxChase`, default 16): measured from where the run of fights started
  (kept until 20 s pass without a fight), and `defend` walks back there afterwards, so reflex
  fights don't drag the bot away from shelter.
- **Creepers first**: a creeper coming within 5 blocks ends the current fight so it gets dealt
  with before its fuse. With a bow and arrows it shoots a creeper from 5+ blocks (not when a
  bodyguard's player is in the line); otherwise it hits once and steps back. A lit fuse within 5
  blocks sends it 7 blocks away until the fizzle (`creeperMove` in `tactics.ts`).
- **Outnumbered** (3+ melee mobs within 6, health under half): it leaves by an escape route, see
  the [safety planner](#safety-planner), also with `retreat.enabled` off or its escapes used up.
  Backing off to eat, or out of an archer's line of fire, is `flee`.
- **Sustain**: in a lull (nothing within 4 blocks) it eats when hunger blocks regeneration
  (food < 18), or a golden apple when health ≤ 10. With `combat.disengageToHeal` (default on)
  it leaves a fight when the [safety planner](#safety-planner) scores an escape below fighting on.
  With `retreat.enabled` off the old rule
  applies: at health ≤ 4 it backs off ~10 blocks, eats (or waits for natural regeneration) and
  re-engages.
- **Gear** (`combat.autoArmor`, default on): the reflexes run `gear_up` whenever the inventory
  holds better armour than what is worn (armour points, toughness, Protection; nearly broken
  pieces don't count), and put a totem (health ≤ 10 or no shield) or a shield in the offhand.
  Before this, bots crafted iron armour and never wore it. A piece of armour, a weapon, a shield or a totem landing in
  the inventory starts it at once (the inventory's slot event); the 2 s reflex tick, at most every
  10 s, is only the backstop.
- **Reacting**: reflexes start `defend` when hurt (also on any health drop, the backstop for a
  missed hurt event), and before the first hit when a creeper is within 7 blocks or any hostile
  within 4. Shooters out of reach get `ranged_defense` instead, see [Ranged threats](#ranged-threats).
- **Night**: `stay_safe` asks the [safety planner](#safety-planner): walk home when that is cheap,
  sleep with a bed close, otherwise shelter until morning (dig in, wall in), off ice and out of
  spawn protection first. A dug shelter is checked while the bot waits in it: a broken wall or lid is
  patched (nothing in reach) or the shelter is given up so `defend` can fight, and every 10 s the
  open is scored again against `safety.shelterCost`, so armour or food handed over in the hole
  bring it out. The shelter cost is the lever for how bad the night has to be: at 3 (default) a
  bot hides in full diamond; at 10 only an unarmoured or badly hurt one does.

### Safety planner

"Not safe right now" used to be a pile of special cases: stay_safe's danger ladder, the retreat
route order, a stand-or-flee rule for zombies, the night walk home, ranged cover, the creeper
technique, eat-before-fight, and Pax's own night shelter. On 2026-11-29 they contradicted each
other: Pax respawned at world spawn at night with nothing and walked 300 blocks home (and died,
many times), hid from skeletons in cover with a zombie on it, turned its back on zombies, was
blown up during `climb_out`, drowned while getting air, and sat on a frozen lake failing to
bunker (ice drops no block). They are now one decision, `safetyPlan` in
`src/skills/safetyPlan.ts` (pure, `test/safety-plan.test.ts`), with the glue in
`src/skills/safety.ts`.

It takes a snapshot (health, food, armour and shield, the best weapon carried, blocks and food in
the inventory, time to dawn, home and bed, the threats with distance, line of sight and fuse, the
ground: ice, water, a roof, sealed in, diggable, a protected area, how far to land or out of the
protected area) and scores a fixed set of options by the damage each is expected to cost over a
horizon (`safety.horizon`, 60 s by day; at night until dawn, at most `nightHorizon`, 300 s):

| option | how it is scored |
|---|---|
| `fight` | kill the threats nearest first with the best weapon (its damage and cooldown, never faster than the mob's invulnerability frames); each mob hits from when it arrives until it dies, melee at `landed` (0.5) of its swings, shooters while they see the bot; a creeper adds its blast times the chance it swells in reach (more hits, more chance); shooters and flyers 5+ blocks off are shot with a bow and arrows when that is quicker, a raised shield stops 90% of the arrows while it walks up to a shooter, a ghast without a bow is refused |
| `flee` | `turnHits` (2) per mob within 3 blocks as it turns, one more each when too hungry to sprint, arrows until out of range, a hit per mob that follows; refused when a mob that outruns it (vindicator, ravager, flyers, babies, a drowned in water) is within 12; cornered (less than 16 blocks of open ground to run on away from the melee mobs: a walled yard, a cliff edge, water; `runRoom`) the melee mobs land `landed` of their swings from when the room runs out |
| `cover` | shooters with a line to it: arrows until behind a block (the quickest of the cover spot `coverDist`, a wall `wallS` and digging in `digInS`, else backing off; `params.how`), the melee mobs that keep hitting it there, then what is left with the shooters still there (nothing by day for skeletons, strays and bogged, which burn) |
| `shelter` | close itself in: dig down and seal (`bunker`), wall itself in with carried blocks (`enclose`, only when it may dig its way out again) or a pillar (melee mobs only, no archers, spiders or flyers); on ice or in water it walks to land first (or walls in where it is with blocks), in a protected area it walks out first (at most `maxExitWalk`, 56); costs `shelterCost` (3); refused by day with nothing around |
| `go_home` | the walk (`walkFactor` 1.4 x the distance) exposed to the night, plus mobs in reach as for flee |
| `sleep` | at night with a bed within 32 blocks and no mob within 8 |
| `hold` | stay put: under a roof, sealed in, or resting at low health; refused with a mob close, unless sealed in (they can't get at it) |
| `eat` | 1.6 s of eating with the mobs that reach it meanwhile, then the best other option with the food (and sprint) it gives |
| `creeper` | bait an unlit creeper into blowing up out of reach (`baitCost` 3); never near the base |
| `none` | carry on: every threat hits undefended and the night does what it does; at night (one that ends, see [frozen time](#frozen-time-and-permanent-darkness)) carrying on counts as being out in the open wherever it stands, since the work behaviours that get the body walk out of a shelter. So sealed in at night, holding gains the whole night's cost and stay_safe keeps the body above every work behaviour until dawn: production Pax sealed itself in, a food search walked it out, and that happened eight times in one night |

Out in the open at night (or in a dark cave by day) costs `nightDps` (0.25) a second, scaled by
armour (the vanilla formula), weapon (bare hands 1.5x, a diamond sword 0.6x) and regeneration
(food 18+ halves it); sealed in, at home or guarding a player costs nothing. Roaming by day costs
`dayDps` (0.03), which is what makes a badly hurt bot rest. Each option's loss is its damage plus
`deathWeight` (30) times the chance that damage kills it (a normal spread around the estimate),
plus its fixed costs (shelter, bait, leaving an escorted player: `escortCost`, 10). The cheapest
wins when it beats carrying on by `minGain` (1); the option already running counts `stick` (1)
cheaper, so a walk home doesn't flip to digging in at the edge. Two hard rules come first,
whatever the scores: a lit creeper in blast range (get out, or face it with a shield when the
rest of the fuse is too short), then drowning (get air).

What falls out of it: respawned at spawn at night with nothing and home 300 blocks off, it walks
out of spawn protection and digs in until morning; with home 20 blocks off it walks home; with iron
armour and a diamond sword it walks 70. One or two zombies in reach with a sword: it fights at any
health above a hit or two, since turning its back costs more. A skeleton with a zombie on it: it
fights or runs, never hides. One skeleton by day: cover until it burns; hurt at night: dig in.
Phantoms at night without a weapon: dig in. On a frozen lake with no blocks: land first, then dig;
with blocks: wall in on the ice. A bed close at night: sleep. All knobs are `safety.*` toggles;
`safety.enabled: false` leaves only the hard rules.

Where it is used:

- **stay_safe** (behaviour priority 35) runs the pick through the existing actions: `defend`,
  `flee`, `ranged_defense { cover: true }`, `shelter`, `go_home` (60 s back-off after a failure,
  doubling), `sleep`, `eat`, `creeper`; its score is 40 plus 5 per health point gained, up to 95.
- **The reflexes** (priority 60) ask it when hit or with a mob within 6: an escape (flee, shelter,
  go home) starts `retreat`, cover starts `ranged_defense`, otherwise `defend`. When the action
  running is stay_safe's own pick (`shelter`, `go_home`, `flee`, `sleep`, `eat`, `defend`) and the
  planner still picks it, they leave it alone: a zombie walking up while it dug in at night made the
  defend reflex stop the dig half done, and the bot died in its own unsealed hole.
- **Leaving a fight** (`retreatCheck`, every fight tick): it leaves when an escape scores below
  fighting on. `retreat.enabled: false` keeps the old rule (back off to eat at 4 health).
- **Escape routes** (`escapeFight`, used by `retreat`, `defend` and `ranged_defense`): the
  planner's escapes in its order, each run by the action that does it: `home` is `go_home` (then
  shuts doors, `closeDoors`), `shelter` is the `shelter` action with the planner's method (dig in,
  wall in, or a `pillarHeight` 2 pillar it fights from until healed), `flee` is the `flee` action
  (`sprintDistance`, 24). `flee` sprints away from melee mobs steered by hand around drops and
  water (`sprintAway`, the one hand-steered executor; shooters and flyers get the pathfinder's
  back-off), and `shelter` sprints a few blocks off a melee mob within 3 blocks before it builds or
  digs, or the hits knock the bot off its spot. `retreat` runs `flee` when no route worked.
- **Before a fight** `defend` goes home first when the planner would rather walk home than fight
  here, and eats first (and in a lull inside a fight) when eating then fighting is cheaper
  (`combat.eatBeforeFight`).
- **Creepers**: the creeper watch and `defend` pick hit, bait or walk it away with `creeperChoice`
  (`combat.creeper.technique: auto`).
- **[keep_fed](/guide/behaviors)** treats "the planner would take cover from shooters" as danger.

After an escape it eats and waits until health is `returnAbove` (16), at most `healSeconds` (60);
with `comeBack` it then fights the mobs still around (anchored at home after going home).
`maxEscapes` (2) per `defend` run stops it running in circles. While an escape runs the reflexes
leave the bot alone. The log and the `defend` result say why it left and where it went, and the
status shows it as `event`.

The numbers are estimates, not a simulation: `landed`, `nightDps` and the death spread are
guesses from watching duels and the death log, and the planner knows nothing about terrain beyond
the snapshot. Not done: digging sideways into a wall as a shelter method. `shelter` walks to land
and out of protection with `goto`, which hands over to the [local movement
planner](#local-movement-planner) when the pathfinder fails (`walkTo` in `safety.ts`).

### Snowy ground and the seal

Whether a dug shelter can be closed is one pure read, `sealRead` in `src/skills/sealPlan.ts`,
shared by the snapshot's `diggable` (and `digS`, the seconds to dig and seal, which the shelter
score uses in place of a flat 3.5) and by `bunker`. It walks the column down from the feet: snow
layers at the top (`snow`, 1 to 8) are cleared first and never count as depth; the shaft stops
above anything that is not a full block, and powder snow in or under it makes the spot no good
(the bot would sink and freeze). The lid comes from a carried filler block, a dug block that is
one with the tools carried (grass and dirt by hand, stone only with a pickaxe), or four snowballs
crafted into a snow block in the inventory grid: snow blocks and layers dug by hand drop nothing,
with a shovel they drop snowballs, never the block, and ice drops nothing without silk touch.
Where nothing seals, or a bunker failed on that very spot (marked for 10 minutes until one ends
sealed), the snapshot carries `digSpot`, the walk to the nearest ground within 8 blocks that can
be sealed (standable, open sky, no water by the opening, not protected); the planner adds that
walk to the dig method or picks walling in, a pillar, running or fighting instead, and never digs
in where the seal source is none. `bunker` walks to that spot itself (`goto`, with the local
planner behind it), clears snow layers, crafts the snow block lid when it has snowballs and no
filler, and fails with the exact reason. On snowy ground the requirements planner puts a shovel
among the survival goals (`terrainGoals`). Production Pax, snowy slopes, 6 Dec 2026: it chose to
dig in, died in the hole, and kept retrying the same spot.

#### Frozen time and permanent darkness

Production Pax played on a server whose day/night cycle was stopped at night (gamerule
`doDaylightCycle false`). It dug in and held the shelter for about 18 hours, logging "it is night,
I look for sheep by day" every few minutes: everything that waits for dawn waited forever.
`src/core/clock.ts` notices a stopped clock: `timeFrozen(agent)` is true when the adapter says so
(`WorldTime.frozen`, from Mineflayer's `bot.time.doDaylightCycle`) or when the agent's own samples
of the world time (one every 5 s, the last 10 minutes) stood still for `clock.frozenAfterS` (90)
seconds; a `/time set` or a jump backwards starts the window again, and a lagging server that only
slows the clock is not stopped (`clockStalled`, pure). `dawnComes(agent)` is its opposite.
`clock.detectFrozen: false` turns all of it off.

The planner gets `frozen` in the snapshot. At a frozen night, or in the dark by day (a cave, dark
and staying so), waiting for the morning is no option: the horizon is the day's (60 s, no "until
dawn"); `none` counts where it stands (dark ground costs `nightDps`, lit ground, a torch-lit yard
included, costs like the day, sealed in or at home nothing) instead of the open; `shelter` is
refused unless a mob is within 16 blocks ("no dawn to wait for") and carries `untilDay: false`, so
`bunker` and `shelter` wait for the mobs to leave rather than for the day; `sleep` is refused (the
night does not end); holding in the dark spares nothing; and sealed in for longer than
`safety.frozenHoldMinutes` (10) holding is refused unless a mob is within 8 blocks. The `dark` of
the snapshot works at a frozen night too: the light where it stands is the block light or the sky
light less the night's 11. `bunker` and `shelter` stop waiting after `frozenHoldMinutes` when the
clock is stopped, and a sealed pit no longer stops travel at a frozen night (`assertNotSheltered`).

The other gates that wait for daylight ask `nightThatEnds` (`src/skills/daylight.ts`) instead of the
time of day, so a frozen night counts as day for them: `find_food`'s and `find_target`'s scouting,
the [requirements](../guide/requirements) snapshot's `night` (the danger still costs), keep_fed's
and farm_setup's chores, the wood, lighting and storage behaviours, the needs layer's searches
(`dawnComes`), trips' daylight rule (no daylight left to count) and
[start-over](../guide/start-over), which packs, leaves and walks on as by day.

#### Threat reach and options that do nothing

Production Pax sat 27 hours 2 blocks down a pit it had dug by the world spawn and ran
`flee {distance:20}` 4643 times, about every 20 s ("got away from pillager" 2299 times, "from
skeleton" 2035): a pillager and a skeleton 15 to 25 blocks off on the surface, with no line into
the pit. The planner counted them as threats and picked a run, `flee` took "20 blocks away" or "the
walk ended" for success and returned at once without a step, and the planner picked it again. The
stuck watchdog never fired because every action succeeded.

One definition of reach now serves the planner and the actions that carry out its picks:
`threatens` (`safetyPlan.ts`). A shooter threatens with a line of sight from its eyes to the bot
(`mobSees`, `fight.ts`) within 16 blocks; a melee mob with a way to the bot (`reachable`) within 16;
nothing threatens a bot sealed in. `threatOf` (`retreat.ts`) reads it off the world: sealed in
(walls and a lid, at any time of day) nothing gets at it, in a 1-wide shaft (walls at the feet and
head, open above) only a creeper and flyers do. Fighting, running and cover only count threatening
mobs, and so do shelter by day, holding, going home and baiting. `flee` runs from the nearest
threatening mob and succeeds only when that mob no longer threatens (or is `distance` off).

An option whose goal already holds is never picked (`alreadyDone`): fight and flee with nothing
that threatens, cover with no shooter that sees it, shelter when sealed in, go_home at home. Carrying
on wins, and the work behaviours get the body back (by day they walk it out of the pit).

Whatever the planner gets wrong, a no-progress guard stops a loop: every option stay_safe runs, and
every safety action the reflexes start, is noted with where the bot stood, the mobs about (names)
and its health (`noteSafetyRun`, pure; `noteSafetyOutcome` in `safety.ts`). The
`safety.noProgressRepeats`-th (3) run in a row of one option within `noProgressWindowS` (120 s) that
changed none of them makes the option "not working": refused for `noProgressCooldownS` (180 s),
doubling each time in a row up to `noProgressMaxCooldownS` (30 min); it measurably did nothing,
which is what carrying on does. Holding, sleeping and carrying on are meant to change nothing and
are left out. The stuck watchdog (`unstickPlan.ts`) counts the same success over and over in one
spot (same action, same result) as a failure from the `unstick.noopRepeats`-th (3) on.

#### Before the planner

**Live bench of the risk retreat that came before the planner** (guard-bench `--duel`, stone sword, no shield, no armour, 16 cobblestone,
standing its ground like Pax, 2 minutes per duel, one round each, server time kept; mobs
spawning naturally at night joined some runs, so the numbers are noisy):

| duel | old rule (deaths / damage / kills) | risk retreat (deaths / damage / kills, escapes) |
|---|---|---|
| 3 zombies | 2 / 82 / 15 | 1 / 82 / 14 (pillar 1, sprint 1); 1 / 66 / 14 (sprint 3) |
| zombie, skeleton, creeper (3) | 0 / 32 / 0 (8 mobs came) | 2 / 95 / 3 before the ranged fix; 1 / 75 / 6 after |
| 2 skeletons | 2 / 85 / 6 | 0 / 36 / 4; 1 / 64 / 2 (drowned after a fall into water) |

What the runs taught: the first version's pillar and bunker failed under every hit and the
pathfinder back-off couldn't shake two zombies, so the sprint is steered by hand and contact is
broken before pillaring; digging in under a crowd never worked, so bunker went last; a phantom
overhead blocked every sprint until flyers stopped counting as mobs that outrun the bot; and in
mixed fights `ranged_defense` kept building cover with a zombie on the bot. The sample is too
small to claim fewer deaths; the escapes themselves now work (sprint 16+ blocks clear, pillar up,
healed to 18-20 before coming back).

### Skilled-player techniques

What strong players do in the 1.9+ combat system, and what the bot does with it. The mechanics,
numbers and sources are on [Combat research](./combat-research); the decisions are pure functions
in `src/skills/techniques.ts` (unit-tested in `test/techniques.test.ts`), wired into the fight
loop, `defend` and the reflexes. Each one has a live toggle, on by default except PvP:

- **Hit styles** (`combat.sprintReset`, `combat.sweep`): before every charged hit the loop picks
  one of crit (jump, hit falling, x1.5), sprint hit (a knockback level more, no crit), sweep
  (sword, on the ground, not moving: every mob within a block of the target takes
  1 + damage x level / (level + 1)) or plain. A sweep wins when the extra mobs' damage beats a
  crit's +50% on the target (3+ bunched without Sweeping Edge, 1+ with Sweeping Edge III).
  Knockback wins against creepers, at 8 health or less and with 3+ melee mobs close, and
  whenever a crit isn't possible (water, low ceiling). The sprint hit is a **W-tap**: sprint goes
  off right after the hit (the server ends it anyway) and on again 150 ms before the next charge
  completes, so every such hit carries the sprint knockback, not only the first one.
- **Shield timing** (`combat.shieldMelee`): between swings, when the next one is more than 350 ms
  away, the shield goes up against the melee mob it fights (a shield needs 5 ticks to start
  blocking) and comes down 60 ms before the charge completes. Axe users (vindicators, piglin
  brutes, players with an axe) are blocked too: the axe hit does no damage, then the shield is
  disabled for 5 s, which the bot reads from the server's `set_cooldown` for the shield and
  waits out. A totem that went into the offhand for low health is not swapped out for it.
- **Creeper behind the shield**: a lit fuse the bot can't outrun is faced with the shield up
  while backing off; a blocked explosion does no damage. "Can't outrun": distance plus 2 blocks
  per second (walking away from a creeper that follows) over the rest of the 1.5 s fuse stays
  under the 7 blocks where the fuse stops. Otherwise it runs as before. Fighting one creeper
  while another lights its fuse within 5 blocks switches to the lit one.
- **Totem** (`combat.totem`): at 8 health or less (10 while on fire), or in a fall that would
  kill, a totem of undying goes into the offhand at once (on the health event, not on the 10 s gear check). It stays
  there until health is back above 14.
- **Golden apples** (`combat.goldenApple`): at 8 health or less (12 with three or more melee mobs
  within 4), not with a lit creeper close, it eats a golden apple on the spot while backing off
  (1.6 s; absorption and regeneration II), instead of waiting for a lull or for 4 health.
- **Water bucket** (`combat.waterClutch`): during a fall that would do 3+ damage (or kill), the
  reflexes start `water_bucket`: it holds the bucket and looks down, places water when the ground
  comes within bucket reach of its eyes (4.2 blocks), lands in it and scoops it back up. Burning
  on solid ground, it puts water at its feet and takes it back. Never in the Nether. Very fast
  falls (50+ blocks, close to 4 blocks per tick) can skip the placing window; Feather Falling
  is counted.
- **Enderman gaze** (`combat.endermanGaze`): every `bot.look` (pathfinder, fights, idle looking
  around) is checked against the vanilla rule (view vector vs the enderman's eyes, dot product
  above 1 - 0.025 / distance, within 64 blocks); when it would meet an enderman's eyes the
  pitch is lowered until it doesn't. Endermen already fighting the bot are exempt, and so is a
  carved pumpkin on its head. Arrows aren't wasted on endermen (they teleport away) or breezes.
- **Chokepoints** (`combat.chokepoints`): three or more melee mobs coming and health at half or
  more, `defend` looks for a cell within 6 blocks walled on both sides whose neighbour towards
  the mobs is walled on both sides too (a 1-wide corridor or doorway), walks there and fights
  without strafing, so the mobs reach it one at a time. Under half health the outnumbered rules
  (pillar, home, back off) apply as before.
- **No running from fast mobs**: the safety planner refuses to flee from mobs that outrun the bot
  (vindicators, ravagers, wolves, piglin brutes, hoglins, flyers): it fights or shelters instead.
- **Warden**: 500 health and hits through shields, so the planner's fight estimate never wins; it runs or shelters.
- Kept from before: weapon-cooldown timing, crit jumps, the sprinted first hit, spacing and
  strafing, hit-and-step-back, bow lead with arrow physics, shield against archers, pillaring
  when outnumbered, bunkering from phantoms, healing breaks.

Not done, and why: ender pearls (aiming a pearl to a safe spot needs landing prediction and
costs 5 HP; little use against mobs), building cover walls mid-fight against crowds (the
`ranged_defense` reflex already builds cover against archers), cobwebs against spiders, potions.

### Hazard blocks

Fleeing two zombies, Pax ran into powder snow, sank in, tried to pillar out ("Server refused to
place spruce_log ...: the block is still powder_snow") and froze to death. Powder snow has no
collision box, so the pathfinder took it for air. `hazardPlan.ts` (pure, tested) lists the blocks
that hurt or trap: powder snow (fine with leather boots, which hold the bot up), lava, fire,
magma, campfires, cactus, berry bushes, wither roses and cobwebs. Every path step into, onto or
under one costs 100 more (`hazardStepExclusion` on the pathfinder's Movements); `pillar`, the
pillar route and the bunker route refuse to start in or on one; and when the bot has been in one
(feet or head) for a second, the reflexes run `leave_hazard`, which asks the
[local planner](#local-movement-planner) for the nearest dry, safe ground (digging out of the
powder snow if it must; it never steps or drops onto a hazard). That step out takes the body from any reflex but `water_bucket`
and `air`.

#### The step guard: every steered step

The pathfinder and the local planner were the only movers that looked at hazards. Production Pax
(06 Dec 2026, by a lava stream at 557 66 3) fought a zombie during `defend`, right after a flee
and a shelter attempt, walked through the stream, caught fire and died to the zombie burning. The
fight, pvp, dodge, creeper, escape sprint, air, project, woodcutting, idle-antics and [scene](/guide/scenes) code
steered with `bot.setControlState` and looked at most at the cell straight ahead.

Now every movement key outside the pathfinder goes through one helper, `drive(bot, keys)` /
`halt(bot)` in `src/skills/steer.ts`. While any of forward, back, left, right, sprint or jump is
held through it, the step guard (`stepGuard.ts`, pure, `test/step-guard.test.ts`) runs every
physics tick on the direction the keys move the bot (holding only jump or sprint: the way it is
already moving), 1 block ahead walking and 2 sprinting or jumping, across the 0.6 wide body:

- feet or head into a hazard block (the list above), or a step up onto one (magma): no
- a drop: nothing fallen through or landed on may be a hazard (lava under a 1 block drop), no void,
  and the fall must leave 6 health (the fight's own `safeStep` allows 1 block, and no water)
- lava within 1 block of the cell it would stand in (all 8 sides, from the floor to above the
  head), flowing or not: no, unless it already stands by more lava (moving away is always fine)
- unloaded cells: no; a wall: fine, the collision stops it
- already in lava or fire: every move is allowed, getting out comes first

A refused step turns into the closest safe direction within 90 degrees by pressing other keys
(the head stays on the target), or stops: the direction keys and jump are let go and the
opposite key brakes while it still moves that way. The keys asked for come back as soon as the way
is clear. `{ redirect: false }` only stops; `localMove` passes `{ unguarded }`, since the local
planner plans its own moves around hazards. A key someone else changes (the pathfinder, the
typing pause) ends the guarded steer, so it never presses a key it did not press last.
`just check` runs `scripts/steer-lint.ts`, which fails on a direct `setControlState` or
`clearControlStates` anywhere in `src/` outside `steer.ts` (a line may carry `// steer-ok: why`).
`safeStep` (fight.ts) and the dodge layer's leap check use the same guard.

Burning out of the fire block, with no water bucket (that is the `water_bucket` reflex's), the
reflexes run `leave_hazard` at once when water is within 4 blocks (it heads into it) or fire or lava
is within 2 (it heads for standable ground 2+ blocks from any; `stepGuard.burnRefuge`). The
[safety planner](#safety-planner) counts burning as damage over time: a point a second for the fire
left (`burningS`: 8 s after fire, 15 after lava, none in water or with fire resistance) on top of
every option.

### Creepers

A creeper used to matter only inside a fight that had picked it as its target. Pax was blown up
climbing out of a cave at 10 health: `climb_out`, `retreat`, `ranged_defense`, mining and walking
never looked at one. The creeper watch (`creeperPlan.ts`, pure and tested; `creeper.ts` moves the
body; settings under `combat.creeper.*`) runs every 250 ms during any action.

The vanilla numbers it works from: a creeper starts its 1.5 s fuse when its target is closer than
3 blocks and stops walking while it swells; the fuse runs down again when the target is more than
7 blocks off or out of sight. The blast has power 3 and hurts entities within 6 blocks:
`((1 - d/6) * e)^2 + (1 - d/6) * e) / 2 * 42 + 1`, where `e` is the share of the blast's rays that
reach the entity (a block between them cuts it). On Normal that is 43 at the creeper, about 17 at
3 blocks, 10 at 4, 5 at 5, 1 at 6 and nothing past 6; armour applies, a raised shield facing it
blocks it all, difficulty scales it like a mob hit (`blastDamage`).

| creeper | watch does |
|---|---|
| fuse lit, inside 6 blocks | runs from it (turns and sprints when food allows, walks backwards or paths away when straight away is unsafe) until 7 blocks off, the fuse is out or it blew; with a shield and too little fuse left to get away (`techniques.creeperEscape`), faces it behind the shield |
| not lit, within `range` (6) | hits it (`defend`, below), baits it, or walks it away from the base, by `technique` |
| below the bot while it climbs out of a hole | nothing: going on up beats stopping |
| while `defend`, `attack` or `protect` fight (not while they run an escape route) | nothing: the fight loop has its own creeper rules |

A lit fuse in range, or a creeper inside 3.5 blocks, is urgent: the reflex referee lets it take
the body from anything but `water_bucket`, even from a reflex that just started and from
`climb_out` or `retreat`; while the `creeper` action runs only water and air take the body back.

Two ways a player deals with one walking up, both a technique (`combat.creeper.technique`):

- **hit** (`defend`, `fight.ts`): sprint into the first hit so the knockback throws it back out of
  fuse range, step back after every hit (knockback hits, no crit jumps against creepers), back off
  to 7 blocks when it swells anyway, shoot it from 5+ blocks with a bow. Kills it, so gunpowder and
  no crater, but needs a weapon (20 health is four stone-sword hits) and health for a mistake.
- **bait** (the `creeper` action): walk at it until the fuse starts, then back off to
  `baitDistance` (6.4) and stand there in its sight (inside 7 so the fuse keeps running, past 6 so
  the blast can't reach), step in if it drifts past 6.9, raise a shield at the end if it is still
  inside the blast. Up to three fuses. No weapon and no timing needed, but it costs a crater where
  the creeper stood, the gunpowder (a creeper killed by its own blast drops none) and anything
  dropped nearby, and a block in the way of backing off or a misjudged distance hurts.

`auto` (default) asks the [safety planner](#safety-planner) (`creeperChoice`): hitting costs the
blast times the chance it swells in reach (a diamond sword's three hits rarely let it, twenty
punches always do), baiting costs `safety.baitCost`, walking it away leaves it on its heels. So it
hits with a good sword, baits bare-handed or with a weak one, and within `baseRadius` (24) of home
it never baits (the crater, the chests): it hits, or keeps the creeper 7+ blocks off so it follows
the bot away. `technique: hit` always hits (bare-handed too),
`technique: bait` baits except near home. Not done: hiding behind a block to cut the blast (the
distance alone is enough at 6.4 and doesn't need a free block), a charged creeper's 12-block
blast (`blastDamage` knows it, the watch treats it like a normal one).

The shield helps against both creepers and skeletons, so the tool chain makes one early: with an
iron ingot and 6 planks of any kind and no shield, `upgrade_tools` crafts it before anything that
ingot isn't needed for right away, and the gear need ranks it 0.7, above armour and the bucket.

### Phantoms

Phantoms spawn at night over a player who hasn't been in a bed, or died, for three in-game days
(an hour of real time). Lying down in a bed resets that timer even when the night doesn't skip,
and phantoms, unlike zombies and skeletons, don't stop a player from going to bed. They circle
high, dive, hit and climb away. A bot that only fights back after a hit is always a dive late:
Pax, out of bed for days, stood under nine of them and took about ten hits.

The reflexes check every 2 s at night (`combat.phantoms`, planner `src/skills/phantomPlan.ts`):

- phantoms about, a bed within `bedRange` (16), no ground mob within `groundClear` (8), and no bed
  in the last `recentMinutes` (5): into bed and straight out again. The bed resets the timer; the
  phantoms already up still need fighting.
- no phantoms, but `insomniaMinutes` (30) without a bed or a death: to bed, and it stays there so
  the night can skip when the other players sleep too.
- in bed with a phantom within `engageRange` (16): out of bed.
- otherwise a phantom within `engageRange`: the fight starts now, before its dive. The fight loop
  holds still for flyers and swings when they come into reach (or shoots, with a bow).
- a refused bed (monsters nearby, not night) waits `retrySeconds` (60).

`combat.phantoms: false` (or `engageRange: 0, sleep: false`) is the old behaviour: fight back
after a hit only.

### Dodging

Most of Pax's deaths are arrows (38 of 126, 34 of them skeletons) and melee mobs (42, 31 of them
zombies), with creepers a distant third. Before this layer the fight loop only defended by
walking: a left/right strafe flipped on a random timer, a short walk back after each hit, and a
zig-zag on the way to an archer. It never looked at an arrow. The dodge layer
(`src/skills/dodgePlan.ts`, pure and tested in `test/dodge-plan.test.ts`; `src/skills/dodge.ts`
wires it to the world) owns how the bot moves during a fight. When to leave a fight stays with
`tactics.ts` and `combat.ts`.

The basic move is a **leap**. Vanilla only sprints forward, but a bot turns in one tick, so it
faces the way it wants to go, sprints and jumps, and snaps back to its target after `leapMs`
(200 ms). A sprint-jump covers about 1.5 blocks in 6 ticks, enough to take the 0.6-wide body out
of an arrow's path or out of a zombie's reach. Every leap is checked first: along the way and
where it lands there must be no wall, water, lava, fire, powder snow or harmful block, and no
drop deeper than `maxDrop` (2). The old `safeStep` only looked one step ahead.

The per-tick techniques sit in a small list (`DODGE_TECHNIQUES`). The first one with an answer
wins, and a new technique is one more entry in the list:

- **Draws** (`combat.dodge.draws`): a skeleton fires 20 ticks after it raises its bow, and the
  raised bow shows in its metadata (living entity flags, hand active). Close by (`drawRange`,
  10 blocks) an arrow is too fast to react to: at 8 blocks it arrives in about 5 ticks, and with
  50 to 100 ms of latency the bot sees it late and its move lands late. So it reacts to the draw
  and leaps a tick before the release, which is enough because the skeleton aims at where the
  bot stands when it lets go. A pillager's crossbow is less predictable: it fires 20 to 39 ticks
  after charging (`is_charging_crossbow` going off), so in that window the bot jukes sideways
  every few hundred ms instead.
- **Arrows** (`combat.dodge.arrows`): every projectile in flight is simulated with its own drag
  and gravity against the bot's box (inflated by the projectile's size and `arrowMargin`), with
  the bot's current motion included. The server sends arrow positions only every 20 ticks, so the
  layer moves each one forward itself from the spawn velocity. When one will hit, it works out
  how far it must move to each side to be clear and how far a leap gets in the ticks left (minus
  `latencyMs`), then leaps to a side that clears in time.
- **Melee timing** (`combat.dodge.meleeTiming`): zombies and most melee mobs swing at most once
  every 20 ticks. The layer notes each mob's swing (the arm-swing animation, or the hit it lands)
  and knows when it can swing again. Its reach comes from vanilla's attack box, which is its own
  box grown by 0.83 on each side and is axis-aligned, so a zombie reaches 1.43 blocks along an
  axis and about 2 on the diagonal. While every close mob is recharging the bot holds its ground
  and hits (no step back after its own hit). Before a mob's swing is ready (`meleeLeadMs` plus
  `latencyMs`) it gets out to the mob's reach plus `meleeMargin`, walking back if that is fast
  enough and leaping along the axis that clears the box soonest if not. The sprint for a W-tap is
  skipped while it does.

Draws and arrows also work outside the melee loop. Against archers without a bow or shield the
bot spends most of the time in `ranged_defense`, walking to cover or backing out of range, and
that is where the first bench showed it getting shot. Those walks now stop when an arrow or draw
leap is due (checked every 150 ms), the bot leaps, and `ranged_defense` decides again from where
it landed.

Which side to leap to is never fixed. Of the sides that are safe and clear in time it picks the
one with fewer mobs where it lands, and between equal sides it picks at random. It also avoids
going the same way three times running, so an archer can't learn the pattern and the bot doesn't
drift off in one direction.

- **Creeper leap** (`combat.dodge.creeperLeap`, off by default, see the bench below): where `tactics.creeperMove` says to back off from
  a lit fuse, it now says `leap`. The bot sprint-jumps away instead of walking, but only as far as
  the fuse needs: it stops once the fuse is out or the creeper is 7.2 blocks off (a fuse stops
  at 7), or after `creeperLeapMs`. The first bench leapt a fixed time, ended up 8 to 9 blocks
  away, and `defend` then gave up the creeper at its chase limit, so it killed none. It steers around unsafe
  ground, and only walks off with the pathfinder when no direction is safe. The shield-or-run
  choice (`creeperEscape`) counts the faster escape (3.5 blocks a second gained instead of 2), so
  more fuses are outrun than blocked.

The fight result counts `dodges` (leaps of every kind) and `arrowsDodged` (arrow or draw leaps
with no projectile hit in the next 1.2 s); `defend` reports them next to the other technique
counters. `just guard-bench --duel ... --dodge on,off` measures the layer against the old
movement.

Bench, 27 Nov 2026 on mc02: stone sword, no shield, no armour, two mobs at a time, 2-minute
rounds, the server's own daytime (`--wait-day`), dodge on and off in the same session. The
rounds are short and the server lagged (one round had a timeout kick), so read these as a
direction, not a measurement:

| duel | dodge | kills | deaths | health lost | per kill | arrow hits | arrows dodged |
|---|---|---|---|---|---|---|---|
| skeleton (2 rounds) | on | 5 | 0 | 36 | 7.2 | 7 | 12 |
| skeleton (2 rounds) | off | 4 | 2 | 107 | 26.8 | 23 | 0 |
| zombie | on | 16 | 1 | 44 | 2.8 | 0 | 0 |
| zombie | off | 17 | 0 | 45 | 2.6 | 0 | 0 |
| creeper (2 rounds, leap on) | on | 4 | 0 | 26 | 6.5 | 0 | 0 |
| creeper (2 rounds) | off | 17 | 0 | 15 | 0.9 | 0 | 0 |
| mixed (2 rounds) | on | 4 | 3 | 112 | 28 | 5 | 9 |
| mixed (2 rounds) | off | 3 | 0 | 48 | 16 | 7 | 1 (a fight left over from the round before; fixed) |

Against skeletons it is clearly better: about a third of the arrow hits and a quarter of the
health lost per kill, no deaths. Most of that came after the dodges were wired into
`ranged_defense` too; before that the first round showed 16 arrow hits for 7 leaps, because a
poorly geared bot spends most of a skeleton fight walking to cover or backing off. Melee timing
did nothing measurable against zombies: the bot still jumps for crits inside a zombie's reach,
and most hits land while it is in the air, where a leap can't start. The creeper leap cost kills
without saving health (the creeper follows, lights again, and the bot spends the round leaping),
so it ships off. The mixed duel is inconclusive: the deaths with dodge on were a skeleton charge
with a zombie on its back and a creeper that blew up while the bot ate, neither a dodge, but the
sample is too small to say the layer is not to blame.

### PvP

Bots don't fight players unless the owner says so. `combat.pvp` picks how far it goes (default
`off` for the framework; Pax's profile doesn't change it):

| Mode | What the bot does |
|---|---|
| `off` | never fights a player |
| `defend` | fights back a player who hits it, or who hits the player it guards while the bodyguard is armed; stops when they haven't hit for 5 s or are more than 10 blocks away |
| `revenge` | `defend`, and remembers players who killed or attacked the bot, an owner or the guarded player (a grudge), and attacks them on sight for `combat.revengeMinutes` (30) or until it killed them `combat.revengeKills` times (1), then forgives them |
| `targets` | attacks the players on `combat.targets`, plus grudges |
| `all` | attacks every player within range, plus everything above |

Safety rails, in every mode:

- owners and `combat.friends` are never fought, and never get a grudge or a place on the target
  list; neither are players in creative or spectator, or the bot itself;
- in the attacking modes (`revenge`, `targets`, `all`) players inside a protected area (learned
  spawn protection or claims, or `world.spawnProtection` around the world spawn) are left alone
  while `combat.spareProtected` is on (default);
- only owners change the mode or the lists (`!pvp`, `!attack_player`, `!hunt_player`,
  `!config_set`); an LLM or [NPC brain](/guide/npc-brain) can't start PvP. Anyone may make it more peaceful
  (`!pvp off`, `!pvp defend` when the mode is higher, `!spare_player`, and "pax pvp off", "pax
  stop attacking", "pax leave bob alone"): the command and intents brains take these from any
  player and ignore everything else non-owners say;
- the kill switch: `!pvp off`, or "pax stop" / `!stop` from an owner, ends every fight with a
  player and every hunt at once; `stop` also drops an attacking mode to `off` (`defend` stays,
  it only answers attacks);
- mode changes are whispered to the owners online; nothing is said in public unless
  `combat.taunts` is on (a short line after a win);
- `reflexes.selfDefense` off turns off `defend`; the attacking modes have their own switch (the mode).

```sh
!pvp                    # mode, targets, grudges and hunts (also !pvp_list, !grudges)
!pvp revenge
!attack_player Bob      # on the target list; switches off/defend/revenge to targets
!hunt_player Bob        # ...and go find them (where they were last seen) and fight them
!spare_player Bob       # off the list, grudge forgiven, fight or hunt ended
!pvp off                # kill switch
!config_set combat.friends Alice,Carol
```

In plain words (intents, owners only): "pax pvp all", "pax attack Bob", "pax hunt Bob",
"pax stop attacking Bob", "pax leave Bob alone", "pax stop attacking" (= PvP off), "pax stop".
"attack" and "hunt" only take the name of a player who is online, so "attack the zombie" or a
typo never adds a target; `!attack_player` adds an offline name.

**Starting a fight.** Every 500 ms the reflexes look for an allowed player within
`combat.pvpEngage` blocks (16) and in sight (or within 4): grudges first, then targets, then
anyone (mode `all`), nearest first. A gear check runs before it starts: the duel odds are the
time the player needs to kill the bot over the time the bot needs to kill them, from health,
armour (the vanilla formula), the best weapon (theirs is what they hold, at least a stone
sword), a shield, a totem and golden apples. Below `combat.pvpMinOdds` (0.7) it doesn't start the
fight; a grudge does with `combat.revengeIgnoresOdds`. A player it gave up on waits a minute.

**Giving up.** Past `combat.pvpChase` blocks (48) from where the fight started, after
`combat.pvpLostSec` seconds (30) without seeing them, or when they pearl or teleport away past
half the chase limit. A hunt (`hunt_player`) walks to where the player was last seen (this
session) and gives up after `combat.huntMinutes` (10).

**Fighting a player** (`combat.pvpTactics`, default on; off = the mob fight loop). Players strafe,
block, crit, shoot, pearl and heal, so the PvP loop (`pvp-fight.ts`, decisions in
`pvp-tactics.ts`) reads the enemy every tick: what they hold, a raised shield (living-entity
flags), a drawn bow, their last swing (so it knows when their hit is charged), velocity from
position samples, their health:

- weapon: the axe against a player who carries a shield (every hit on a raised shield turns it
  off for 5 s, and its big hits lose less to armour), the sword otherwise; swaps happen on the way
  in, since a swap resets the charge; with an axe in hand a raised shield gets hit at once, charged
  or not;
- hits on full charge, jump crits, a sprinted first hit, W-tap sprint hits when the enemy has a
  drop or lava behind them (knock them off) or the bot is losing; aim 2 ticks ahead of their
  movement;
- footwork: sprint in strafing (a faster zig-zag against a drawn bow), step into reach only when
  the hit is (almost) charged, circle at about 3 blocks while it charges (blocking), step back
  inside 2.4, or when their swing is ready and it has no shield; without an axe against a raised
  shield it works round to the side;
- shield: up when an arrow is on course or a bow is drawn at it, and in reach whenever its own
  hit is more than 5 ticks (the raise delay) from charged; down a tick before it hits;
- bow at 12 to 40 blocks with arrows, with lead from arrow physics, unless they block or close in
  faster than a draw takes; melee once close;
- sustain: a totem into the offhand at 10 health, a golden apple at 12 (stepping back while it
  eats), back off to heal when low with nothing to heal with and losing, then come back at 14
  health or 4 more than theirs; normal food when they're 10+ blocks away;
- terrain: never stands with a drop or lava behind (sidesteps to the safe side, or presses
  forward when boxed in), doesn't follow into liquid and stops at the chase limit.

Server rules come first: plenty of servers ban bots or PvP outside arenas. Leave it `off` unless
the server allows it. The bot-vs-bot benchmark is on [Behaviours](../guide/behaviors#pvp-benchmark-just-pvp-bench).

Two live benchmarks: `scripts/fight-test.ts` stands the bot outside for a night and counts kills,
deaths and damage taken; `scripts/arena-test.ts` uses an op account to hand out the same gear
after every death and summon the same waves of mobs (2 zombies, a skeleton, a spider, a creeper
every other wave), so runs of different versions compare directly.

## Ranged threats

Skeletons, strays, bogged, pillagers, witches, blazes, ghasts and drowned holding a trident shoot
from range, so waiting for the first hit (or walking on through the fire) is how bots died. Pax,
starving at food 0 on a find_food leg, was shot by a pillager near its base and only reacted to
the last bolt: the health-drop backstop ignored every drop at food 0 as starvation, and nothing
looked at shooters further than 8 blocks.

Every bot with the combat skill now keeps a ranged watch (`skills/ranged.ts`):

- **Shooters**: those within 24 blocks with a clear line between the bot's eyes and theirs, or
  that hurt it in the last few seconds. A shooter in its range with a line to the bot and looking
  at it counts as aiming.
- **Projectiles**: each arrow, bolt, trident, thrown potion or fireball near the bot is simulated
  forward (gravity and drag per tick, from the spawn packet's velocity or position samples);
  one that passes through the bot's body is an alarm before it lands. The spawn packet names the
  owner, so the shooter is known; arrows from players don't count.
- **Hits from range**: damage events name the shooter. A health drop the event didn't explain
  is blamed on a shooter with a line to the bot, even at food 0, so starving no longer hides a
  pillager.
- **Patrols**: pillagers, vindicators, evokers and ravagers within 24 are counted.

The `ranged_defense` action (reflex priority, so it preempts whatever job runs: find_food,
[find_target](/guide/search), chop_wood_loop; they resume afterwards) does what the [safety
planner](#safety-planner) picks among `fight`, `cover` and `flee`. ranged.ts finds the inputs the
planner can't see from the snapshot alone: the nearest cover spot (`findCover`), a wall that fits
where it stands (`planWall`, `wallSeconds`), whether it can dig in (`digInRefusal`, `digInSeconds`),
and whether backing off still gains distance inside the retreat cap. The planner adds a bow or
crossbow with arrows (with `combat.ranged` on) to the snapshot: shooters and flyers 5+ blocks off
are shot from where it stands when that kills them sooner than walking up; walking up to a shooter
behind a raised shield stops most of its arrows; a ghast without a bow is out of reach. The pick is
carried out like this:

| pick | ranged_defense does |
|---|---|
| `fight` with a bow (`params.bow`), nearest 5+ blocks off | shoot back |
| `fight`, a shield | raise it and close in on the nearest |
| `fight` | charge the nearest in a zig-zag |
| `cover`, `how: spot` | walk behind the block, eat there, fight what walks up |
| `cover`, `how: wall` | build a 1x2 wall (or pillar + wall) where it stands and hide behind it |
| `cover`, `how: dig` | dig in: stand in a 1-block hole, a block toward the shooters |
| `cover`, `how: away`, or `flee` | back off, towards home when that is away from them |

The planner's `cover` takes the quickest of the spot (walked at 5 blocks a second), the wall and
digging in, so under heavy fire a 2-block wall beats cover 15 blocks off. With `cover: true` (stay_safe
asked for cover) or after a fight that went badly (`hideMs`) fighting is left out. A choice is kept
at least 2 s while it still works (`holdDecision`), and the running option counts `safety.stick`
cheaper, so it doesn't flap between backing off and a cover spot. `gearScore` (0-100: armour,
shield, weapon, bow and arrows, health) is no longer part of this decision; recovery and the
requirements driver still read it.

- **Cover** (`findCover`): a standable spot within 8 blocks (2 up or down) where a solid block
  is on the line from the bot's head and chest to every shooter's eyes, cheapest first by walking
  distance, with a penalty for walking towards them or ending within 4 blocks of one. If a
  shooter comes round and sees it again it looks for new cover; one walking up within 4 blocks
  is fought there.
- **Building cover** (`planWall`): with no cover within 8, a filler block in the inventory
  (cobblestone and dirt first, then stone, planks, logs...; `pickCoverBlock`) and block placing allowed (`settings.canPlace`), it places a
  wall where it stands: the cells around it that block the head and chest lines to every shooter,
  picked greedily (the cell that blocks most open lines first), each with something solid to place
  against (the block below goes in first). Against one shooter on flat ground that is 2 blocks, a
  1x2 wall towards it; against two on opposite sides 4. When the ground around won't take blocks it
  pillars up 1-2 blocks and walls from there, if that's cheaper (a pillar block counts double).
  Cells its body overlaps and cells in protected areas are never used, and the plan is capped at 6
  blocks (or what it carries). It logs `ranged: building cover at x y z: 2 cobblestone against the
  skeleton`. It first waits to stand still on the ground and plans again from there. Snow layers and
  grass are cells it fills, never faces it places against (`coverCell`; deeper snow is dug out
  first). A wall that turns out not to cover it (seen right away) or that couldn't be placed
  isn't tried again for 10 s, and the log says why it couldn't. The blocks stay where they are afterwards.
- **Hiding time**: behind cover it leaves as soon as every shooter is gone, or at 16+ health with
  nothing shooting at it, and at the latest after 4 s (health 16+), 8 s (12+) or 15 s (below).
  After a fight that went badly (it stopped to heal, got outnumbered or gave up) it hides for 3 s
  at 16+ health, 6 s at 12+, 10 s above 8 and 15 s below (`hideMs`), and stops hiding early when
  healthy and no shooter has a line to it.
- **Retreat cap**: backing off goes straight away from the shooters, but never more than 24 blocks
  (`RETREAT_CAP`; 48, `FLEE_CAP`, at 8 health or less) from where the shooting started (a run that
  ended less than a minute ago counts as the same spell). At the cap `flee` is off and the planner
  picks between fighting and hiding; with nowhere to hide it may go 16 blocks further. Before
  backing off at all it looks for cover up to 14 blocks out, so cover wins over distance. On the
  way it blocks an arrow with a shield when one is on its way (`shieldWhileFleeing`).
- **Danger zones** (`core/danger.ts`): every shooter it deals with is remembered where it was seen,
  with a radius of its range + 8 (24 for a skeleton), for 5 minutes after the last sighting; a
  patrol of 3+ is remembered at its middle with a radius of 32 for 10 minutes. Killing the only
  shooter there clears its zone. `find_target` skips scouting waypoints inside a zone or whose
  straight path crosses one, and `chop_tree` (and so `chop_wood_loop` and `gather_materials`)
  skips trees in or past one. `dangerMemory(agent).isInDanger(pos)`, `avoid(points)` and
  `crosses(a, b)` are there for any job; `find_food`, the requirements planner (remembered
  food spots in a zone are left out) and `hunt` (reaching an animal) skip spots in a zone or past one too. The pure
  `isInDanger`, `avoidZones` and `crossesDanger` take a zone list and a time. Zones are kept in
  memory per agent, not saved, so they are gone after a restart.
- **Eating**: only out of every shooter's sight with nothing in flight at it (`canEatUnderFire`),
  never standing in the open.
- A melee mob within 3 blocks is fought first; a `defend` already running is only taken over to
  hide, and a bodyguard's `protect` only at 6 health or less.
- `stay_safe` runs `ranged_defense` in cover mode when the planner picks `cover` (option `ranged`,
  default on); reflexes have `rangedDefense`. `ranged_defense` takes `build: false` to never place
  blocks and `digIn: false` to never dig in.

## Reflexes

The `reflexes()` brain reacts at the highest brain priority (60), preempting everything and
letting long-running actions resume afterwards.

Climbing out of a cave (`climb_out`, also when `goto` starts underground) is the exception:
while the bot climbs, an attacker that can't hit it in melee (an archer, a mob below the
pillar, one still a few blocks off) doesn't start `retreat` or `defend`; going on up is the
escape (`keepClimbing` in `survival.ts`). A zombie right on it, or a creeper close by, is
fought as usual. A fight that does preempt `goto` pauses the climb rather than failing it:
`goto` ends as preempted, and when it resumes it climbs again from wherever the bot is (two
climbs per run before it gives up).

```mermaid
flowchart TB
  H(["bot got hurt"]) --> M{"hostile within 8<br/>(flyers: 20)?"}
  M -- no --> X(["ignore"])
  M -- yes --> R{"safety planner:<br/>escape, cover<br/>or fight?"}
  R -- "flee, shelter,<br/>go home" --> RT["retreat: the planner's<br/>best escape route"]
  R -- cover --> RD["ranged_defense"]
  R -- fight --> DF["defend: fight it"]
  T(["every 2 s"]) --> LR{"hostile within 6<br/>and the planner<br/>says escape or cover?"}
  LR -- yes --> R
  LR -- no --> PRE{"hostile within 4,<br/>or creeper within 7?"}
  PRE -- yes --> DF
  PRE -- no --> G{"better armour,<br/>shield or totem?<br/>(autoArmor)"}
  G -- yes --> GU["gear_up<br/>(beside the current action)"]
  G -- no --> E{"food &lt; eatBelow<br/>or hurt and safe?"}
  E -- yes --> EAT["eat best food"]
  RT ~~~ T
  classDef a fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef d fill:#fef3c7,stroke:#d97706,color:#78350f
  classDef g fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef r fill:#fee2e2,stroke:#dc2626,color:#7f1d1d
  class H,T a
  class M,R,E,LR,PRE,G d
  class DF,EAT,GU g
  class RT,RD r
  class X a
```

Besides this loop the reflexes also:

- start `ranged_defense` when a shooter out of melee reach hurts the bot or aims at it (checked
  every 500 ms, see [Ranged threats](#ranged-threats));
- back off from a warden instead of fighting it, and `bunker` from phantoms at night (below);
- move a totem into the offhand at 8 health or less, and start `water_bucket` during a damaging
  fall or while burning (`combat.totem`, `combat.waterClutch`);
- start `air` when the head is under water and the air is low ([below](#air), `reflexes.air`);
- start `defend_player` against a player who hits the bot or its guarded player, with
  `combat.pvp` anything but `off`, and `pvp_engage` against an allowed player in range in the
  attacking modes (see [PvP](#pvp)).

The reflexes all run at the same priority, and an equal priority replaces the running action, so
a referee (`mayReplace` in `src/skills/reflexPlan.ts`, pure, tested in `test/reflex-plan.test.ts`)
decides whether a new reflex may take the body from a running one that a reflex started
(`climb_out`, `retreat`, `ranged_defense`, `defend`, `bunker`, `eat`, `pvp_engage`,
`defend_player`, `water_bucket`, `air`; a player's or a behaviour's action isn't its business):

- the same reflex isn't started again while it runs;
- `water_bucket` (a lethal fall or fire) and `air` (drowning) always go;
- nothing but `water_bucket` takes the body from `air` until it has its air back;
- a reflex keeps the body for 1.5 s (`HOLD_MS`) unless health drops by 4 or more (`SHARP_DROP`)
  since it started;
- `climb_out` and `retreat` aren't interrupted by `ranged_defense`, nor by `defend` or
  `pvp_engage` unless a melee mob is within 2 blocks;
- `ranged_defense` isn't interrupted by `defend` for a melee mob more than 3 blocks away.

Flyers and shooters don't count as melee mobs here. A reflex held back is logged at debug level
(`reflex defend held back: ranged_defense: no melee mob within 3`). Without the referee, a bot
underground with skeletons and a spider switched between `ranged_defense`, `climb_out` and
`defend` every 0.2 to 2 s and died without finishing any.

`reflexes.selfDefense` off turns off all the fighting parts, PvP defence included. In creative
and spectator the mob, hunger and fall reflexes are off.

Tune per variant (`reflexes({ ... })`) or per [profile](/guide/profiles):

```yaml
reflexes:
  selfDefense: true
  autoEat: true
  eatBelow: 15          # eat when food drops below this
  rangedDefense: true   # shoot back, shield, cover or back off when mobs shoot at it
  air: true             # get air when drowning
  airBelow: 10          # ...at or below this much air (of 20), earlier at low health
```

### Air

Every 250 ms the reflexes check the bot's air, whatever action runs (a furnace or crafting
window open included). With the eyes in water (or a bubble column) and the
air at or below `reflexes.airBelow` (default 10 of 20; 13 at 12 health or less, 16 at 6 or less,
since drowning takes 2 health a second) they stop whatever runs and start `air`.

The air is the bot's own: mineflayer (4.39) copies the air of every entity whose metadata changes
into `bot.oxygenLevel`, so a zombie dipping in and out of a pond near the bot was read as the
bot's air. On 23 Nov 2026 that made the reflex fire at 2 of 20 instead of 10 while Pax smelted
charcoal afloat in a flooded shaft by its farm, and `air` then read "got air" from the zombie and
swam off with none; Pax drowned. `trackOwnAir` (`src/adapters/minecraft-java/air.ts`, installed
for every session) keeps the bot's air from its own metadata packets only and puts
`bot.oxygenLevel` back after every other entity's packet; `test/air-own.test.ts` loads
mineflayer's real entities plugin and shows both the bug and the fix. On 23 Nov 2026
Pax drowned in the frozen lake by its home: the eat reflex and `prepare_trip` (walking to its
pantry) took turns while the air ran out, and the old swim-up only jumped straight up, which does
nothing under ice.

`air` re-plans every tick with `airPlan` (`src/skills/airPlan.ts`, pure, tested in
`test/air-plan.test.ts`) and takes the cheapest way to a breath, in estimated time:

- **up**: the water above the head is open up to air: swim up, looking up;
- **break**: ice or another breakable block within 4 blocks above the head (2 in a row at most):
  centre under it and break it with the best tool, from the floor when the floor is close and
  the block stays in reach (digging off the ground in water is 25 times slower), otherwise
  pinned against it. Ice over water turns into water, so it goes on up through the hole; any
  other block leaves an air pocket for the head, unless water beside it would flow in. Blocks
  in a [protected area](#protected-areas) are never broken, and nothing is broken with
  `canDig` off;
- **swim**: the nearest water cell with air above it (a hole, the edge of the ice) or an air
  pocket within 8 blocks, breadth-first through water with room for the body;
- **none** (sealed in, chunks not loaded): swim up anyway.

Digging sideways into a wall doesn't help under water (the water flows into the hole), so the
pocket is always dug upwards. An open furnace or crafting table window is closed first. Every
re-plan goes to the debug log of `<bot>/action/air` with its kind and target (`air 10/20 at 1099
92 400: up to 1099 95 400: open water up to 95`). It stops at 18 of 20 air (16 with the head out
of water); getting air always comes first, and whenever the air drops below 12 again on the way
out it goes back up. Then it gets out of the water:

- onto a ledge right beside it (the edge of the hole in the ice: swimming into it with jump
  held gives the jump out of water, which the pathfinder doesn't plan);
- out of a pit or shaft whose rim is too high for that (the surface water is 4 cells or less
  with walls around it), one `shaftExit` step at a time (`airPlan.ts`): raise the floor by placing
  dirt, cobblestone, planks or logs in the water under the feet, up to the top water cell (the
  bot is in that one itself, and no jump in water lifts it clear to fill it), dig two blocks out
  of the wall above a side block to make a step and climb into it, pillar up from dry feet, and
  so on until it stands on dry ground beside it. Without blocks it digs steps all the way up.
  Walls that are protected, unbreakable or have water behind them are not dug;
- or else swims along the surface to the nearest shore (`skills/shore.ts`, planned by
  `skills/shorePlan.ts`): from the water surface above the bot (not the height of its feet: it
  has usually sunk again by then), breadth-first along open surface water out to
  `reflexes.airShoreRadius` (48), then 96 and 128, for the cheapest way out: a beach level with
  the water (walk), a bank or ice edge one block above the surface (climb), a bank two above it
  (dig a step into it when the block breaks within `localMove.digCapSeconds` afloat, or place a
  block in the water by it and step up), counting the swim plus that price. It swims the route
  with jump held, the head out of the water, back up for air if it dips below 8, and the local
  planner climbs out; an exit that doesn't work is skipped and the next one tried (three at most).
  Banks three or more above the water are no exit. Pax drowned at 532 59 516 on 10 Dec 2026
  bobbing in deep water for four minutes: the old fallback sampled dry spots within 6 blocks of
  the height of its feet, 9 blocks under the surface, and never saw the bank.

Smelting and crafting at a table get out of the water first (`dryFooting` in
`skills/crafting.ts`): smelting keeps the furnace window open for about 10 s an item, and it
refuses when the only spot that reaches the furnace is in the water. The flooded shaft Pax died
in was its own bunker, dug next to the frozen farm pond; `bunker` now stops digging where water,
ice or lava is beside the hole.

Live test of the shaft: `node --env-file=.env scripts/air-shaft-test.ts <x> <z>
[smelt,window,noblocks]` builds a 1x1 shaft in the air, 3 water with the rim 2 above it and a
furnace on the rim, with a zombie drowning in a sealed pit next to it, and removes everything
afterwards. On mc02 (24 Nov 2026): asked to smelt afloat, the bot refused; put at the bottom with
the furnace window open, the reflex fired at 10 of 20 (the zombie's air no longer counted),
closed the window, surfaced, filled two blocks under itself, dug a step into the wall, dug the
furnace above it out of the way, pillared once and stood on the rim 14 s later (lowest air 9, no
damage); with only a shovel and a pickaxe in dirt walls it dug its way out in 12 s.

Live test: `node --env-file=.env scripts/air-test.ts <x> <z> [ice,roof]` builds a 4-deep tank in
the air with an ice ceiling, then one with a stone roof and an opening 4 blocks to the side,
puts a test bot without tools at the bottom and removes everything afterwards. On mc02 (23 Nov
2026) the bot broke the ice above it by hand from the tank floor (lowest air 5 of 20, no
drowning damage) and climbed onto the ice; under the roof it swam to the opening (lowest air 8). The result says what it did (`out of air under ice: broke 1 ice above, got
air; on dry land at ...`) and lands in the [journal](/guide/journal) with the action. Nothing
but `water_bucket` interrupts it; `travel`'s low-air stop uses the same code.

`rangedDefense` can also be set in the variant, `reflexes({ rangedDefense: false })`; the profile
and `!config_set reflexes.rangedDefense` override it.

Whether to fight back or get away is the [safety planner](#safety-planner)'s call (tuned with
`settings.safety`); `combat.disengageToHeal` and `settings.retreat` decide whether a fight that
is going badly is left.

In a profile the `combat` values go under `settings:` (a top-level `combat:` key is ignored with a
warning).
Defaults shown; the full list, techniques and PvP included, is on
[Feature toggles](../guide/live-config):

```yaml
settings:
  combat:                 # all live via !config_set combat.*
    adaptiveWeapon: true
    ranged: true
    shield: true
    crits: true           # jump-crits, sprint into the first hit
    strafe: true          # spacing and strafing between swings
    disengageToHeal: true # leave a losing fight (settings.retreat; the old 4-health rule when retreat is off)
    autoArmor: true       # wear the best armour, shield/totem in the offhand
    maxChase: 16          # give up a chase this far from where the fight started
    pvp: "off"            # defend | revenge | targets | all (see PvP)
    friends: []           # players never fought, in any mode
    targets: []           # attacked on sight with pvp targets/all
    revengeMinutes: 30    # how long a grudge lasts
    spareProtected: true  # leave players in protected areas alone
    taunts: false
```

## Phantoms: bunker

Phantoms fly, so a bot without a weapon can't win against them. When phantoms attack at night
and the bot is unarmed or hurt (and can dig, outside protected areas), reflexes run `bunker`:
dig straight down 3 blocks, seal the hole with a dug block, wait for morning (or until the mobs
leave), climb back out with `climb_out` (the [local planner](#local-movement-planner) to open sky: through the seal, into water above it when there is air for it), and check it really is back at the surface. It won't start when the bot is already under cover. Before every block it digs it looks again: no block with lava on any side, below, above or diagonally beside it, and no lava at the opening by now (lava flows; `hazardPlan.lavaDigRefusal`), as well as no water or ice beside it. Players and LLMs can call `bunker` and `climb_out` too.

When something interrupts `bunker` before it climbs out (a fight, stay_safe sending it home), the
bot is left at the bottom of a sealed shaft. By day the walk out is an ordinary one: the pathfinder
finds no way and the [local planner](#local-movement-planner) digs or pillars out. At night
`goto`, `go_home` and `chop_tree` stay in the sealed pit (solid on all four sides at the feet and
the head, a lid within 3 blocks, not flooded; a room with a door doesn't count) and fail with
`sheltered in a sealed pit, staying until morning`: Pax sat sealed 3 blocks down for an hour while
`go_home` timed out every 5 minutes, and the first fix climbed out at night and got it killed twice
in 10 minutes.

## Local movement planner

"Can't get from here to there" used to get a special case per incident: climbing out of pits, a
flooded shaft with water over the lid, a tree top inside spawn protection, powder snow, a frozen
lake, the pathfinder's 3 block drop limit, a home straight above a cave. They are one problem, and
`src/skills/localPlan.ts` (pure, `test/local-plan.test.ts`) solves it: A* over a small window
around the bot (17 x 24 x 17 by default, `localMove.radius` and `localMove.height`) read from the
world, with the moves a player would use, each costed in game ticks:

| Move | Cost (ticks) | Rules |
|---|---|---|
| walk / swim | 4.6 / 8 a block, diagonals x1.41 | diagonals never cut a corner |
| step up | 8 | from the ground, a ladder, or the water surface onto a ledge |
| sprint-jump | 3.6 a block + 4 + 6 per gap block | gaps of 1-3 (3 needs food to sprint) |
| drop | 4.6 + 5 sqrt(fall) + 20 per point of damage | damage ceil(fall - 3) x the landing (none into water or onto slime, a fifth onto hay, half onto a bed); never into or beside lava, powder snow, fire, magma, cactus, berry bushes or cobwebs; all falls of a plan leave `localMove.healthMargin` |
| swim up / down | 5 a block | air: 300 ticks, -1 a tick with the head under water, +4 out of it; a dig counts all its time where it digs; past 0 air, drowning costs a point of damage every 10 ticks, within `localMove.healthMargin` like falls |
| ladder up / down | 8.5 / 6.7 | ladders, vines, scaffolding |
| pillar | 12 (16 in water) | jump and place underneath; feet on solid ground or on the bottom in water (raising the floor of a flooded shaft), a block carried |
| bridge | 4.6 + 10 | place a block under the next cell, then walk on |
| step | 12 + 8 | afloat at the surface: place a block into the water cell beside it (against its floor or another side) and climb onto it, so a bank two blocks above the water is two steps of one; a block carried |
| dig | dig time + 4 | from the block's hardness and the best tool carried, x5 head under water, x5 afloat (vanilla; standing on the bottom in water, or on a block it placed there, is not afloat); never unbreakable, protected, spawn-protected, refused or no-break blocks, digs over `localMove.digCapSeconds`, or a block next to lava; a dug block next to water floods |

The state is the cell, the blocks left, the air left, the damage taken and whether it stands on a
block it placed (in water that is the difference between digging on the ground and afloat), so a
plan respects what it carries and how long it can hold its breath. Goals: a cell (within a range),
any of a set of cells, open sky, dry safe ground, ground that isn't a tree or a perch, toward a far
target, or a breath (the head out of water). The
search stops at `localMove.maxNodes` / `localMove.maxMs`; when the goal is beyond the window it
returns the plan that gets closest, and the executor (`localMove.ts`) runs it and plans again from
there, up to `localMove.maxReplans` plans. The executor drives the controls step by step, digs and
places, and plans again when the bot ends up somewhere else or a dig is refused (that block is then
remembered and marked protected).

It runs in one place for walking: when the pathfinder fails or stalls and the bot moved less than
2 blocks (`goto` in the adapter's helpers, so every walk gets it), or a walk to a fixed point gets
no block closer for 30 s wherever it wandered meanwhile (`NO_PROGRESS_MS`: on a 23 high cliff the
pathfinder dug into the face and sat there for 150 s without failing), the planner heads for the
pathfinder's goal, then the pathfinder gets one more go. A spot where that got nowhere isn't tried
again for a minute. `climb_out` (open sky), `get_down` (ground), `leave_hazard` and the air reflex (dry
ground) and the stuck watchdog are thin calls into it. The air reflex also asks it for a breath
when `airPlan` has nothing better than a slow dig (a lid 6 blocks up in a flooded 1x1 shaft: the
planner raises the floor with blocks, or digs stairs up through the wall standing on the bottom,
and digs the lid standing instead of afloat). The pathfinder still does long distances.

A plan to a cell never ends in a cage: a cell it could not leave by walking, dropping, jumping or
swimming, and could neither dig nor pillar out of because the ground is protected
(`boxedByRules`), so it never drops into a 1x1 hole inside spawn protection. Boxed in all the same
(a respawn, a block someone placed, a guess that was wrong), `boxedVerdict` tells it: no plan down
to the ground or up to the sky with what it may do there, and whether the rules are the reason.
The stuck watchdog looks at a pocket of 4 cells or fewer after `unstick.boxedSeconds` (40) in one
spot and runs `boxed_in`: the ways out first; where only blocks slower than the dig cap keep it in
(stone or deepslate without a pickaxe, ore, obsidian), it digs them itself with the cap lifted
(anything but bedrock, barriers, end portal frames, reinforced deepslate, command, structure and
jigsaw blocks and light breaks by hand, the cheapest way first), after crafting a pickaxe from what
it carries when that is quicker, and logs every block it breaks. Only protected ground, unbreakable
walls or no digging lead to one ask to the owners with its
coordinates ("I'm boxed in at X Y Z in protected ground and can't dig here; could you break a
block next to me or move me?"), and a quiet wait holding the body (behaviours and LLM continuation
wait instead of retrying), looking every `unstick.boxedCheckSeconds` (10) for a way out and
reminding at most every `unstick.boxedRemindMinutes` (30). A player's command goes first; the wait
comes back after it. The bunker never seals itself in: with the lid in place it plans the way back
out first, and leaves the hole unsealed when there is none within the dig cap.

## Tools, stone and wood

Bots climb the tool tiers on their own: stone tools as soon as there is a wooden pickaxe and
three cobblestone, then a furnace, iron (smelted with coal, planks or charcoal) and diamond
tools when diamonds turn up. Stone comes from a safe staircase and strip mine instead of
pathing to buried blocks (never straight down, never next to lava or water), and tall trees are
climbed so no logs stay up there. Going deeper than `mining.safeDepth` (8) needs a weapon, food
and, depending on `mining.gear`, armour or a shield, and a bot losing underground abandons the dig and
climbs out ([safe mining](../guide/progression#safe-mining)). The upgrade path, the safety checks
and how speed is measured are in [Tool progression and gathering](../guide/progression).

## Whose blocks

By default bots may dig and use **any** block they need (`respectBuilds` off). With
`respectBuilds: true` (profile key, or `!config_set respectBuilds on`) `build` refuses footprints
with blocks that look player-made, unless they're the bot's own work (remembered in `build.own`)
or an owner passes `replace=true`. Spawn protection applies either way: the server enforces it.

Other places still prefer natural sources whatever the setting: woodcutting fells real trees,
strip mining digs natural stone, farm sites avoid builds.

## Paths go around base blocks

With digging allowed the pathfinder may tunnel, but never through beds, storage (chests,
barrels, shulker boxes, hoppers), workstations, doors, trapdoors, fence gates, signs, banners,
torches, lanterns, glass or farmland: the Minecraft adapter adds all of them to its never-break
set (`src/adapters/minecraft-java/noBreak.ts`), so paths go around. Mineflayer-pathfinder only
protects chests by itself, and Pax used to walk home through its own bed, pick it up, put it back
and lose its respawn point every few minutes. Explicit digs (`dig`, `clear_area`, building) are
not affected.

## Travel stays on the surface

Long trips (`travel`, used by `goto`, scouting and going home) go in legs of about 64 blocks. Each
leg aims at the **open-sky ground height** at its waypoint (surface legs), not just at x/z: with
digging allowed, an x/z-only goal let the pathfinder tunnel straight through the terrain or drop
into ravines. A leg that ends up more than 12 blocks below both its start and its target under a
roof stops with `TravelUndergroundError`.

`goto` then climbs out (`climb_out`, the local planner to open sky) and
tries again; it also climbs out first when it starts deep under a roof on a trip of more than 24
blocks. A fight pauses the climb instead of cancelling it.

## Falling and drops

The pathfinder never plans drops over 4 blocks, also not into water (mineflayer allows any
height into water by default; off here). Scouting legs aim at the open-sky ground and climb out
with `climb_out` when a leg ends up in a cave or ravine.

After a death the adapter works out the real cause (the server's death message, else the last
damage) and the agent keeps it as `lastDeath` in `observe()` for 10 minutes; hooks get it as
`{cause}` and `{deathDetail}` (Pax whispers its owners "I died at {pos}: {cause}. {drops}"), see
the [journal](../guide/journal#what-is-recorded). `recover_drops` goes back for the items when
they can still be had and the spot is safe enough for its gear
([Death drops](../guide/behaviors#death-drops-recover-drops)); `goto_death` refuses traps where
it died twice in 10 minutes.

## Game modes

Bots know their game mode (`gameMode` and a short `gameModeNote` in `observe()`) and notice
when it changes (`gameModeChanged` event).

| mode | what changes |
|---|---|
| survival | everything as described on this page |
| creative | no hunger or damage: reflexes, `keep_fed` and `stay_safe` switch off; `creative_get` puts any item in the inventory; building takes items from the creative inventory instead of gathering; `upgrade_tools` takes the tools instead of mining |
| adventure | hunger and damage apply; breaking/placing is limited by the game |
| spectator | can only fly and watch |

## Where this shows up elsewhere

- Deaths, damage and protected areas are recorded in the [journal](../guide/journal).
- [Humanize](../guide/profiles#humanize-player-like-timing) adds reaction and typing delays on
  top of all of this for immersive bots.
- Modded item and mob names come from the [NeoForge registry sync](./neoforge).
