---
scope: minecraft
---

# Fortress

A bot that lives somewhere needs walls mobs can't get over, light so nothing spawns inside, food
it grows itself and a bed so a death doesn't send it back to world spawn. Pax had none of that
after it started over in a snowy grove: no bed, every death a 330 block walk at night from spawn,
19 deaths in six hours. Its owner asked for "a new proper fortress with farm, walls that spiders
can't climb and live there". The fortress run does that for any bot: it picks a site, makes it home
with the bed first, and base projects build a fortress designed for the site.

```
pax fortress                 (the LLM or a command starts a run)
!fortress status=true        how far it got, per stage
!fortress cancel=true        stop the run
```

Or once from the profile:

```yaml
settings:
  fortress: { go: true, run: "1" }
  projects: { template: keep }   # base projects build the generated design
behaviors:
  fortress: {}                   # armed by default on the companion variant
```

## The design

The design is generated (`generateFortress` in `src/skills/fortressPlan.ts`, pure) from the
settings and the ground at the site, and registered as the blueprint `keep`, so `build`, base
projects and base safety use it like any other blueprint. Seen from above with the gate south
(the base can face any way; the gate faces world spawn):

```
LLLLLLLLLLLLLLLLLLLLLLLLL   L  lip: one block out from the top course, all round, corners too
L#######################L   #  wall, wallHeight or more above the ground outside
L#hhhhhhh   fffffffffff#L   h  house: walls, flat roof, door to the yard; bed, two chests,
L#h.....h   f.........f#L        crafting table, furnace inside, a light
L#h.....h   f.........f#L   f  fence round the farm plot, an open gap on its yard side
L#h.....d   f....w....f#L   w  the plot's water (the plot farm pours it), every farmland
L#hhhhhhh   f.........f#L        cell within 4 of it
L#          fffff fffff#L   *  lights where the computed cover needs them
L#     *         *     #L        (yard, wall top, roof): no cell a mob could spawn in is dark
L#                     #L
L##########D############L   D  gate: a door in the wall, the lip runs over it
LLLLLLLLLLLLLLLLLLLLLLLLL
```

The gate depends on the difficulty. On Hard zombies (and husks, zombie villagers and vindicators)
break wooden doors, so there it is an iron door with a lever on the wall face next to it on each
side; mobs can't use levers. No pressure plate outside (a zombie would step on it) and no wooden
button (an arrow presses it). Each lever powers the wall block it hangs on, which powers the door.

```
   #v#    inside: the lever at head height on the wall block beside the door
   #D#    the iron door
   #v#    outside: the same on the outer face; the lip runs on over both
```

`fortress.gate` picks it: `auto` (default) is iron on Hard, or on any difficulty when it already
has an iron door or 6 iron ingots to spare (3 more are kept while it has no iron pickaxe), and wood
otherwise; `wood` or `iron` force one. The difficulty is read from the game (`bot.game.difficulty`)
when it settles and again while it builds, so a world turned to Hard gets the upgrade; once iron, the
gate stays iron. The walls never wait for iron: the `walls` stage takes any door, so a wooden one
stands in, and the stage `gate_upgrade` (after `walls`) swaps it for the iron door and hangs the
levers once it has the door. Its items (the iron door from 6 ingots, two levers from a stick and a
cobblestone each) come from the [requirements planner](./requirements), which mines and smelts the
iron. Walking through: the bot flips the lever on its side, walks through and turns that lever off
again from the other side (`src/skills/gate.ts`), from the doorway when the far side is out of
reach. Every walk across the walls goes through the gate (in or out), and the wall, lip, gate and
levers are no-break and no-place for the pathfinder and the local planner
([base projects](./base-projects)). The two wall blocks the levers hang on are their own role
(`lever_wall`): only blocks that carry redstone power (the stone family, bricks, planks; not glass,
leaves, slabs, stairs, ice), and the validator checks it.

The wall in cross-section, outside on the left. Spiders climb any vertical face, but not round an
overhang: the lip stops them at the top course.

```
       L#  *     <- top course (y = top): wall and lip; torches stand on the wall
        #
        #           inside
        #  ....   yard floor (y = 0, the bot walks at y = 1)
      ggc        <- foundation down to the ground under every wall column (no gap under it)
```

- **Walls** from stone the bot gets in quantity (cobblestone, cobbled deepslate, stone, andesite and
  the rest of the stone family); planks only when it has no stone at all (`planks`).
- **Uneven ground**: the yard floor is the median ground under the footprint. Dips under the walls
  get foundation down to the ground, dips in the yard are filled, bumps in the yard are dug away,
  and the top course stands `wallHeight` above the highest ground under the walls and the lip, so
  the wall is at least that high from every side.
- **Lights**: every cell a mob could spawn in (the yard, the house floor, the wall top, the lip and
  the roof) needs block light 1 or more (1.21: monsters spawn only at block light 0). Light is
  propagated through the design (14 from a torch, 15 from a lantern, one less per step through
  anything that isn't a full block) and torches go where they cover the most dark cells, until none
  are left. Never on the farm, in front of the gate or a door.
- **Farm**: a `farmSize` square plot (9 by default, water in the middle so every cell is within 4)
  with a fence round it. The plot farm (`plot_farm`, [food sources](./food-sources)) tills it,
  pours the water and plants it; the blueprint draws the plot (`meta.plotGlyphs`), so base projects
  keep it free and the plot farm finds it.
- **House**: `houseWidth` x `houseDepth` inside, in the corner away from the gate, with a bed (the
  one it puts down when it arrives), two chests, a crafting table and a furnace.
- **Pen**: an optional fenced animal pen with a fence gate (`penSize`).

`validateFortress` proves the properties on every design: the wall closes all round with nothing
but the shut gate in it and no gap under it (only full blocks and the door: never a fence or a fence
gate, which spiders climb; fences stand only inside, round the farm and the pen), the gate fits the
difficulty (no wooden door on Hard) and an iron gate has a lever inside and one outside, each on a
full wall block next to the door, with no pressure plate or button by it, it stands `wallHeight` above the ground outside, the
lip runs all round, every spawnable cell is lit, every farmland cell is within 4 of water and the
gate has ground to stand on on both sides. `test/fortress-plan.test.ts` runs it on flat and uneven
ground and on every size and option.

## The run

`fortress` (the behaviour) runs the steps of `fortressStep`; the state lives in storage under
`fortress`, so a restart or a death carries on where it was.

1. **Scout.** Places on rings round world spawn (`rings`, `bearings`, nearest first), walked to by
   day (or any time when the day/night cycle is stopped, see [frozen time](/concepts/world#frozen-time-and-permanent-darkness)).
   At each it looks: the start-over site facts (grass, trees, water, animals, the food score, the
   biome, somebody's build, protection; [start over](./start-over)) with laxer minimums (it farms
   inside), plus the ground under the whole footprint: the largest step (`maxStep`) and the
   digging per cell (`maxEarthwork`), no water under it, no protected ground anywhere on it, and the
   distance from spawn: closer than `spawnMin` (outside spawn protection) is out, past `spawnMax`
   scores less. The first place that passes is the site; after `maxLooks` the best one seen.
2. **Settle.** The gate is decided from the difficulty (see above). Home goes to the middle of the yard, the old home's base keys and places are dropped
   (as a start-over does), base projects are anchored to the design at the site and its stages
   approved for the owner who set the run up. Then, survival first: the bed goes down on the
   house's bed spot and it sets its spawn there at once, then a chest on the house's chest spot.
   With no bed yet it goes on building; the requirements planner's `bed` goal gets one.
3. **Build.** Base projects do the rest, in the keep's working order (`meta.order`): `walls`
   (foundation, wall, lip and gate), `integrity` (base safety), `gate_upgrade` (iron gates), `lights`, `lighting` (the
   light_up check), `floor` (the yard levelled), `farm` (the fence), `farm_plot`, `house`, `pen`.
   Materials come from the [material sources](./base-projects#where-materials-come-from), chests
   first; a missing tool or a bed is a goal of the [requirements planner](./requirements). Stages
   inside the walls (`inside` in `meta.stages`) walk in through the gate first. At night only
   projects inside finished, lit walls are worked on.
4. **Tell.** The owner hears the chosen site, the bed, every finished stage and a progress line at
   most every `tellMinutes` (`tell` off keeps it quiet).

## Settings

All under `settings.fortress`, live with `!config_set fortress.<key>`:

| key | default | what |
|---|---|---|
| `go` / `run` | off / | start once on its own; a new run id starts one more |
| `width` / `depth` | 21 / 21 | inside of the walls |
| `wallHeight` | 4 | top course above the ground outside |
| `planks` | on | planks may stand in for stone when it has none |
| `farmSize` | 9 | farm plot side (odd, 0 = none) |
| `houseWidth` / `houseDepth` | 5 / 4 | house inside (0 = none) |
| `penSize` | 0 | animal pen (0 = none) |
| `light` | torch | torch or lantern |
| `gate` | auto | auto (iron on Hard or with the iron to spare, else wood), wood or iron |
| `maxStep` / `maxEarthwork` | 3 / 0.6 | how flat a site must be |
| `spawnMin` / `spawnMax` | 60 / 200 | distance band from world spawn |
| `scoutFrom` | spawn | rings round world spawn, or round where the run starts (`here`) |
| `rings` / `bearings` / `maxLooks` | [90, 130, 170] / 8 / 12 | where it looks |
| `tell` / `tellMinutes` | on / 20 | whispers to the owners |

## Testing

`test/fortress-plan.test.ts`: the design and its proof on flat and uneven ground, every option,
lights, the blueprint's stages and plot, materials, site rules, scouting and the run's states.
`test/fortress-projects.test.ts`: the keep as the base of base projects on a fake world, all four
gate sides, and the gate per difficulty (peaceful, easy, normal, hard). `test/gate-plan.test.ts`:
walking through a wooden and an iron gate both ways on a fake world, the levers shut behind it. The needs scenario `shelter_bed_first` checks live that the bed goes down at the site
before the walls; the safety scenario `frozen_night` covers the night that never ends.

Not tried on a live server yet: the iron gate (placing the levers on the wall face, the swap of the
stand-in, reaching back through the doorway to turn the lever off), placing the lip (it hangs off the wall's outer face, so the
builder has to reach it from outside or from the wall top), the house's furniture states, and a
whole build from scratch.
