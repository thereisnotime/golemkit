---
scope: minecraft
---

# Ice palace and big builds

A builder bot in creative can put up a big ice and snow castle in the style of a fairy-tale ice
palace (an original design): an octagonal terrace with a grand staircase and a gatehouse,
translucent curtain walls (light blue glass between ice pilasters, inner white glass, snow trim,
merlons, a wall walk), four corner towers and two gate towers with conical spires, a frozen
courtyard of blue ice with a snow path and ice spikes, and a central keep: a podium with a wide
staircase up to an arched entrance, three tapering octagonal tiers with arched windows,
cornices and parapets, slender turrets, a balcony over the entrance, a pointed crown and a tall
spire. Light blocks hidden in floors, roofs and spires light every surface a mob could spawn on.

The skill is `icePalace()` (`src/skills/palace.ts`), not part of the standard sets: a bot that
builds palaces adds it (the Gex instance does). The parts:

| file | |
|---|---|
| `icePalacePlan.ts` | the design (pure): options, the voxel grid, the checks, the [blueprint](/guide/goals-and-building#blueprint-format), text previews |
| `palaceSitePlan.ts` | the site rules (pure): rings round a start, places to avoid, the verdict on a sampled square, `settings.palace`, the owner's answer |
| `bigBuildPlan.ts` | big builds (pure): sections, the creative restock, progress and whispers |
| `bigBuild.ts` | runs construction's `build` one section at a time, creative only, progress in storage |
| `palace.ts` | the actions: `palace_plan`, `palace_scout`, `palace_answer`, `palace_build`, `palace_status` (status, pause, swaps, design changes and upkeep are the generic [build job](./build-jobs) commands) |

## The design

`designIcePalace({ scale })` paints a grid of cells: "don't care" (the world stays as it is),
air (must be clear: the courtyard, halls, tower rooms, the steps' headroom) and blocks. The
default is 61 x 61 and 74 layers: three footing layers at and under the ground, the keep about 51
blocks above the ground, the central spire to about 71. `scale` (0.35 to 1.5) scales every size
and height; each option can be set on its own (`palaceOptions`).

Materials: packed ice and blue ice for the structure, light blue and white stained glass for
windows and the translucent walls, plain ice only in tower slits where no light can melt it
(block light 11 or more melts ice into water, so any that would is turned into glass), snow
blocks, quartz, quartz pillars and calcite for trims, quartz stairs, a diorite wall railing, sea
lanterns and pearlescent froglights. No blocks that fall. The footing role takes any natural
ground that is already there, so only dips get snow blocks.

Every step you climb is a quartz stair on a block, not a 2-high block you jump. The corner
towers' spirals and the keep's wall stairs face the way you walk onto each step from the one
before, so you always come onto the low half, round the corners of a spiral too; the first
step faces the next one and the top step is a full block to land on. Where the curtain wall
runs diagonally, the inner ring would be a staircase of cells that touch only at corners, which
you can't walk along; the cell inside each step is filled in, so the wall walk is joined all
the way round.

Top view (every other block, north up) and front view from the south:

```
     ccccccccccccccccccccc
  sBs#B#B#B#B#B#B#B#B#B#B#sBs
 sBBBsB#B#B#B#B#B#B#B#B#BsBBBs
 BBIBBB#B#B#B#B#B#B#B#B#BBBIBB
 sBBBsB#B#B#B#B#B#B#B#B#BsBBBs
q#sBs#B#B#B#qqqqqqq#B#B#B#sBs#q
q#B#B#B#B#BB*ccccc*BB#B#B#B#B#q
q#B#B#B#BBBBB#####BBBBB#B#B#B#q
q#B#B#B#BBBBBc###cBBBBB#B#B#B#q
q#B#B#B#q*BBI#qqq#IBB*q#B#B#B#q
q#B#B#B#qc#c#q#B#q#c#cq#B#B#B#q
q#B#B#B#qc##q#BBB#q##cq#B#B#B#q
q#B#B#B#qc##qBBIBBq##cq#B#B#B#q
q#B#B#B#qc##q#BBB#q##cq#B#B#B#q
q#B#B#B#qc#c#q#B#q#c#cq#B#B#B#q
c#B#B#B#q*BBI#qqq#IBB*q#B#B#B#c
c########BBBBc###cBBBB########c
c#B#B#B#BBBBB#####BBBBB#B#B#B#c
c#########BB*q###q*BB#########c
c#B#B#B#B#B#q|###|q#B#B#B#B#B#c
c###########c^^^^^c###########c
c#B#B#B#B#B#*^^^^^*#B#B#B#B#B#c
c#############sss#############c
c#B#B#B#B#B###sss###B#B#B#B#B#c
 #sBs#########sss#########sBs#
 sBBBsB#B#B#B#sss#B#B#B#BsBBBs
 BBIBB######B#sss#B######BBIBB
 sBBBsB#B#BB*BsssB*BB#B#BsBBBs
  sBs#*##*#B*B#*#B*B#*##*#sBs
           cB^^^^^Bc
           ,,,,,,,,,
```

```
               I
               B
               #
               B
               *
            I BBB I
            B B*B B
            # BBB #
            BBBBBBB
            BcccccB
            #sssss#
            sB#c#Bs
            #BIgIB#
          BB#BIgIB#BB
   I      BB#BIgIB#BB      I
   B      BB#BIgIB#BB      B
   *     BBBBcccccBBBB     *
   #      ###sssss###      #
  B*B     ###B#c#B###     B*B
  B#B     ###BIgIB###     B#B
  B*B     ###BIgIB###     B*B
 BBBBB    ##IBIgIBI##    BBBBB
  ###     ##BBIgIBB##     ###
  ###    c##*|||||*##c    ###
  #i#    s##BsssssB##s    #i#
  #i#     #B*B###B*B#     #i#
  ###     #BBB#c#BBB#     ###
  ###     ####IgI####     ###
  #i#     ##i#IgI#i##     #i#
c ##cccccccc#ccccc#cccccccc## c
ss##ssssssss#sscss#ssssssss##ss
gg#igBgBgBgBiBcqcBiBgBgBgBgi#gg
gg#igBgBgBgBiB^^^BiBgBgBgBgi#gg
###########c##^^^##c###########
sssssssssssq^^^^^^^qsssssssssss
```

`# packed ice, B blue ice, s snow, q quartz, I quartz pillar, c calcite, g light blue glass, w white glass, i ice, * light, ^ stairs, | railing, , footing`

At the default size it is about 24,000 blocks plus up to 10,000 footing where the ground dips
(`palace_plan` gives the exact counts and the previews at full resolution).

### The checks

`validatePalace` (also run by the tests at several scales):

- **fits**: the footprint fits the site;
- **held**: every block touches (6 neighbours) a chain of blocks down to the footing or the
  ground, so the builder always has something to click;
- **lit**: every surface a mob could spawn on (feet and head open, a full opaque block under)
  and every cell you can walk to has block light; light spreads from each light block through
  air, glass, ice, stairs and walls, one level a step. The design adds a light into the floor
  under any spot its light grids leave dark;
- **reachable**: the keep hall can be walked to from the foot of the staircase (steps up one,
  drops up to three);
- **no melting ice**, **no falling blocks**.

## Site

`palace_scout` looks at points on square rings round a start (`palace.ringStep` apart,
`palace.rings` rings), flying there in creative, and samples the square the palace needs
(footprint plus 10) every 3 blocks. A site passes when:

- 80% of the samples are in a snowy biome (`palace.biomes`: snowy plains, snowy taiga, snowy
  slopes, grove, ice spikes, snowy beach, frozen river);
- the ground varies by at most `palace.maxSpread` (6) and no dip is deeper than the footing;
- at most 3% water or ice on top, at most `palace.maxLogs` logs;
- no player-made blocks, no [protected area](/concepts/world#protected-areas) or claim, no other player within
  `palace.playerRadius`;
- it is clear of world spawn (`palace.spawn`, 300 blocks), the places in `palace.avoid` and
  other bots' homes and places, read from their `store.json` (`palace.avoidStores`).

The first good spot is whispered to the owner ("found a spot for the ice palace at x y z:
snowy plains, ground 70, 2 up and down, 0 logs, 1400 blocks from spawn. Say \"gex yes\" to build
or \"gex no, next\" for another") and the bot waits. `palace_answer yes` builds there, `no` goes
on from the next ring point, `stop` ends it. An answer within 15 s of the last one counts as
the same answer, so a chat brain and the LLM hearing the same line don't skip two sites.

## Building in creative

`palace_build` (or the yes) refuses in survival: "put me in creative for the ice palace, or I'd
need ~24000 blocks". In creative `buildBig`:

1. cuts the plan into sections bottom-up (`planSections`): bands of layers while a band stays
   under `palace.sectionBlocks` blocks (1400) and 30 inventory stacks, a bigger layer split into
   strips west to east;
2. per section, empties the inventory slots holding nothing the section needs (tools and food
   stay) and takes what it is missing from the creative inventory (`creativeRestock`,
   `clearCreativeSlots`, `takeFromCreative`);
3. runs construction's `build` limited to the section's cells (`only`, with the generated
   blueprint passed in): the same ordering, placement planner, flying to high spots, quality
   check and fix; a section that stops short gets a fresh stock and another try while it keeps
   placing blocks;
4. saves the finished sections in its [build job](./build-jobs) (`build.jobs` in storage; the old
   `palace.build` is migrated once), so a restart, a preemption or a
   disconnect resumes at the next section; whispers progress every `palace.reportEveryPct` percent
   at most once per `palace.reportMinMinutes` minutes, with the hours left at the pace so far;
5. at the end reads every section back and builds the ones with blocks missing again.

It digs only natural blocks in the plan's cells (with `respectBuilds` on it never takes
another player's block: a section leaves such a cell out, and with `build.watch` on cells a
player was seen building are left alone even when they look natural), never outside the plan,
never in protected areas. Cells walled in by the build itself (footing under a floor) are
reached through a tunnel that is closed again behind the bot, and water or lava in cells
meant to be air is drained (see [creative mode](./goals-and-building#creative-mode)). It
uses no commands. Creative hunger, falls and mobs don't matter
(reflexes and safety already stand down in creative).

## Testing

Unit tests: `test/ice-palace.test.ts`, `test/big-build-plan.test.ts`,
`test/palace-site-plan.test.ts`. On the local test server only, `just palace-test [scale] [x] [z]`
checks the survival refusal, scouts (with plains allowed, the test world is flat plains), says
yes, builds a scaled-down palace (0.35 by default) and reads every block back.
