---
scope: minecraft
---

# Blueprint libraries

`build` turns a [blueprint](/guide/goals-and-building#blueprint-format) into blocks (see [Goals and building](./goals-and-building.md)). This
page is about where blueprints come from: the libraries a bot reads, importing schematics,
capturing something a player built, letting the LLM design its own, and the policy that decides
which of those it does for "build me a house".

Code: `src/skills/blueprint-library.ts` (libraries, index, search, checks, policy, files),
`scripts/blueprint-fetch.ts` (downloads from `blueprints/sources.yaml`),
`src/skills/schematic.ts` (file formats, capture), `src/skills/library.ts` (the actions).

## Libraries

| library | where | written by |
|---|---|---|
| shipped | `blueprints/*.yaml` | the code |
| shipped (community) | `blueprints/library/*.yaml` | `just blueprint-fetch`, freely licensed, committed |
| user | `settings.build.blueprintDirs`, or the [profile](/guide/profiles)'s `blueprints:` key | you |
| learned | `data/bots/<name>/blueprints/` | the bot: captures, imports, designs |

They load in that order and a later one wins by name, with one exception: a learned blueprint
never takes the name of a shipped or user one (the writers refuse such names, and a file that
does it anyway is ignored with a note), so a capture can't replace the default house. Only
regular `*.yaml` files at the top of each folder are read; symlinks and subfolders are skipped.
`build` and `build_plan` see every library, and new files work without a restart.

```yaml
# profiles/pax.yaml
building: library                # policy, see below
blueprints: [my-blueprints]      # relative to the profile, added to settings.build.blueprintDirs
settings:
  build:
    importDir: blueprints/import # the only folder blueprint_import reads (default)
    importMaxBlocks: 4000
    designMaxBlocks: 1500
    captureMaxSize: 32
    captureMaxBlocks: 4000
```

### Metadata and the index

Each blueprint can carry a `meta` block. The bot fills it in for everything it writes, and the
shipped ones have tags:

```yaml
meta:
  tags: [house, stone]           # house, defence, farm, decoration, or your own
  author: LibTester
  source: imported from well.schem (sponge v2)   # or "designed", "captured at x y z to x y z"
  created: 2026-11-21
  rating: 4                      # 0-5, optional
  notes: the owner's favourite
  size: [5, 5, 4]                # width, depth, height (written for convenience)
  blocks: 45
  materials: { cobblestone: 24, oak_slab: 8 }
```

The index (name, library, description, tags, size, block count, materials and the meta fields)
is computed from the cells, so it is right even when `meta` is missing, and cached until a file
changes. That keeps `blueprint_search` cheap enough for the LLM to call freely.

| action | |
|---|---|
| `blueprint_list [library]` | every blueprint, one line each: size, blocks, tags, main materials |
| `blueprint_search text? tags? material? max_size? max_height? max_blocks? size? library?` | ranked matches with the reason |
| `blueprint_show name [layers] [facing]` | library info, a text drawing and materials against the inventory |
| `build_plan template=<name> preview=true` | where it would go, what's missing, and the drawing |

**Ranking.** Footprint, height, block count and library are hard filters. Tags score most, then
a word in the name, a word that maps to a tag (home, cottage, fort, castle, wall, tower...), the
description, and the materials; `material=cobblestone` favours blueprints that use it.
Blueprints that match nothing are left out. Ties go to the higher rating, then the bot's own
library.

## Import

```sh
just blueprint-import blueprints/import/well.schem                 # print the YAML and a preview
just blueprint-import castle.litematic --bot Pax --tags defence    # into Pax's learned library
just blueprint-import gate.nbt --out my-blueprints --crop "0 0 0 15 6 15"
```

In game an owner puts the file into the import folder and says `!blueprint_import well.schem`
(or asks the LLM). The action only takes a bare file name in that folder: no paths, no `..`, no
symlinks.

The format is read from the content, never from the extension:

| format | |
|---|---|
| Sponge / [WorldEdit](/guide/worldedit) 7 `.schem` | v1 and v2 (`Palette`, `BlockData`) and v3 (`Blocks.Palette`, `Blocks.Data`); WorldEdit's `Metadata` (`WEOffsetX`...), `Offset`, block entities, biomes and entities are ignored |
| legacy MCEdit / WorldEdit 6 `.schematic` | numeric ids before 1.13: `Blocks` + `AddBlocks` (or `Add`) + `Data`, mapped to 1.21 names and states, see below |
| Schematica `.schematic` | the same with its `SchematicaMapping` (names for the file's own ids) |
| Litematica `.litematic` | every region, negative sizes, tightly packed block states |
| structure `.nbt` | what a structure block saves (`size`, `palette` or `palettes`, `blocks`), Create mod schematics (gzipped, modded blocks kept), mod structure pieces (also the odd `id` instead of `Name`) |
| Axiom `.bp` | magic `0x0AE5BB36`, header NBT, thumbnail, gzipped 16x16x16 sections packed like chunk sections |

A zip archive is refused with a hint to take the schematic out first.

**Legacy ids.** The id:data to block state table is minecraft-data's `pc/common/legacy.json`
(PrismarineJS, from Mojang's 1.13 data fixer), already a dependency through mineflayer, so no
table is committed here. On top of it: names renamed after 1.13 (`grass` to `short_grass`,
`grass_path` to `dirt_path`, `sign` to `oak_sign`, the old smooth `stone_slab` to
`smooth_stone_slab`), stairs lose the table's made-up `shape`, the upper half of a door takes
facing from the lower half and the lower half takes the hinge from the upper one (the old format
split them), the upper half of tall plants takes its type from below, unused data values fall back
to `:0`, and unknown ids are left out with a warning that counts them. Tile entities (chest
contents, sign text, bed colours) are not read; Pocket Edition files are refused.

Gzipped or not, every format comes out the same:

- Blocks become plain palette entries, `"S": { "block": "oak_stairs", "state": { "facing": "east", "half": "bottom" } }`,
  with a mnemonic character where one is free. Only states the builder can place or check are
  kept (facing, half, slab type, axis, hinge, open, hanging, part, stair shape...); waterlogged,
  fence sides, chest type and rail shape follow from the neighbours anyway.
- Wooden blocks (planks, stairs, slabs, logs, fences, doors, trapdoors...) get one role per kind
  that takes any overworld wood and follows the build's wood theme, so a captured spruce hut can
  be rebuilt in oak by a survival bot that only finds oak. A structure that mixes woods for the
  same kind keeps them exact, and `exact=true` (`--exact`) keeps every block as it is.
- A plain block knows when it goes in (doors last, torches and ladders after the walls, beds and
  chests with the furniture) and which item places it (a wall torch comes from a torch).
- Air stays "must be clear" (`.`); `air=false` (`--no-air`) makes it "don't care". The empty margin
  around the blocks is trimmed.
- Water, lava, fire, portals, barriers, jigsaws, spawners, command and structure blocks are left
  out, with a warning.
- `terrain=false` (`--no-terrain`) turns the ground a file carries from its surroundings (grass,
  paths, podzol, farmland) into dirt, so what stands on it stays supported, and leaves out plants,
  crops and leaves. `blueprint-fetch` does this by default. Modded blocks (`create:shaft`) and names the 1.21.1 registry doesn't know are kept as
  plain blocks, with a warning: the bot can only place them if it carries them.
- Block entities (chest contents, sign text) and entities are not imported.
- The entrance (`facing`) is the side of the first door, or what you pass.

**Large schematics.** More blocks than the limit (4000 by default) is refused with the size, the
count and a crop that fits, e.g. `crop="0 0 0 20 5 20" keeps the bottom 6 of 14 layers`. Crop
coordinates are the file's own, `0 0 0` being its lowest north-west corner. `max_blocks` raises
the limit for one import.

## Fetching blueprints

```sh
just blueprint-fetch                     # everything in blueprints/sources.yaml
just blueprint-fetch --only box_house    # one or a few
just blueprint-fetch --check             # convert and report, write nothing
just blueprint-fetch --force --keep-raw  # refetch, keep the downloads in blueprints/downloaded/raw/
```

`scripts/blueprint-fetch.ts` reads `blueprints/sources.yaml` (url, name, author, license, source
page, tags, optional style, category, sha256, crop, facing, max_blocks), downloads each file with a generic User-Agent, one
request a second and nothing else sent, checks the sha256, converts it with the importer and
fills `meta` with the author, source page, file url, license, license text file, tags, style and
hash. Then it runs every result through the same checks as an LLM design (`unplaceableCells`,
`floatingCells`) and asks `planWood` what `gather_materials` can't make, writes that as
`feasibility` into `meta`, and the report says what a survival bot can build as it is. A refetch
of an unchanged file keeps its `created` date.

```yaml
- name: box_house
  url: https://raw.githubusercontent.com/dr-where/custom-structure-example-datapack/<commit>/.../box_house.nbt
  sha256: 3ea624cb...
  page: https://github.com/dr-where/custom-structure-example-datapack
  author: dr-where
  license: CC0-1.0
  license_url: https://raw.githubusercontent.com/dr-where/custom-structure-example-datapack/<commit>/LICENSE
  redistribute: true
  tags: [house, hut, tiny]
  style: rustic          # optional
```

### Licensing

- `redistribute: true` only when the license lets us share a converted copy: MIT, Apache-2.0,
  CC0-1.0, CC-BY, CC-BY-SA, LGPL, BSD or public domain (`ALLOWED_LICENSES`; the fetch stops on
  anything else marked `redistribute: true`). Those go to `blueprints/library/` and are committed,
  with the license texts in `blueprints/library/licenses/` and `LICENSES.md`, which is generated
  from the blueprints' own `meta` (so a blueprint contributed by hand is listed too).
- The license has to be in the repository and cover the structure files. Read the LICENSE and any
  COPYING or NOTICE file: Moog's Voyager Structures keeps its code LGPL-3.0 but its `.nbt` files
  "All Rights Reserved" (COPYING.md, since 2026-05-03), so its nine builds were taken out of the
  library on 2026-12-06. Block swaps of vanilla structures (Repurposed Structures' outposts and
  pyramids) are Mojang's layouts and stay out too.
- Everything else (no license, unclear origin, non-commercial or no-derivatives) is written to
  `blueprints/downloaded/`, which is in `.gitignore`. Only its entry in `sources.yaml` is
  committed, so you can fetch it yourself. Use it by adding the folder to
  `settings.build.blueprintDirs` or the profile's `blueprints:` key.
- `manual: true` marks sites that don't allow automated downloads (Planet Minecraft and
  CurseForge sit behind a Cloudflare challenge and click-to-download). Download the file by hand,
  save it under `blueprints/downloaded/raw/<file>`, and the next fetch converts it.
- Every url is pinned to a commit, so the file can't change under the hash.

### What's in the library

Checked 2026-12-06: 32 blueprints, 21 of them large or huge (castles, keeps, towers, temples,
palaces). The last column is `meta.feasibility` and what stops a survival bot: blocks with nothing
to click in build order, floating blocks, and "special" blocks gather_materials can't make. Large
mod structures are built for creative mode or a bot with a filled chest; `blueprint_search
feasibility=mostly` finds the ones a survival bot gets close to.

| blueprint | author, license | size | blocks | feasibility |
|---|---|---|---|---|
| `box_house` | dr-where, CC0-1.0 | 5x6x6 | 98 | survival |
| `cinch_basic_house` | Cinchtail, MIT | 11x9x9 | 370 | mostly (61 special: bricks, campfire, oak_pressure_plate) |
| `cinch_farm_house` | Cinchtail, MIT | 12x12x8 | 446 | mostly (4 special: mossy_cobblestone, red_candle) |
| `cinch_taiga_house` | Cinchtail, MIT | 12x13x14 | 688 | mostly (29 special: light_gray_stained_glass_pane, bookshelf, chiseled_bookshelf) |
| `ganlan_stilt_house` | Silicon23, MIT | 9x10x8 | 295 | creative (13 unplaceable; 3 floating; 13 special: deepslate_tiles, lantern, barrel) |
| `hui_farm` | Silicon23, MIT | 13x9x7 | 146 | mostly (3 special: lantern, composter) |
| `hui_small_house` | Silicon23, MIT | 7x7x7 | 164 | creative (71 special: smooth_quartz, polished_andesite, calcite) |
| `hui_well` | Silicon23, MIT | 11x11x12 | 491 | creative (161 special: polished_andesite, chiseled_tuff_bricks, lectern) |
| `mcs_castle_base` | Silicon23, MIT | 31x31x37 | 12891 | creative (28 unplaceable; 1 floating; 4945 special: smooth_sandstone, diorite_wall, polished_andesite) |
| `mcs_castle_top` | Silicon23, MIT | 31x31x18 | 1944 | creative (203 unplaceable; 111 floating; 784 special: smooth_quartz, diorite_wall, polished_diorite) |
| `mcs_ganlan_temple` | Silicon23, MIT | 19x20x19 | 1829 | creative (1212 unplaceable; 71 special: barrel, oak_hanging_sign, lantern) |
| `mcs_hui_plains_temple_1` | Silicon23, MIT | 13x17x13 | 893 | creative (294 special: red_concrete, polished_andesite, red_glazed_terracotta) |
| `mcs_sky_palace_2` | Silicon23, MIT | 17x33x22 | 1986 | mostly (13 unplaceable; 2 floating; 228 special: red_concrete, smooth_quartz, polished_andesite) |
| `mcs_sky_palace_3` | Silicon23, MIT | 17x32x20 | 1788 | creative (42 unplaceable; 2 floating; 139 special: red_concrete, polished_andesite, lantern) |
| `mcs_temple_cherry` | Silicon23, MIT | 26x15x10 | 745 | mostly (114 special: red_terracotta) |
| `mcs_temple_desert_base` | Silicon23, MIT | 33x37x14 | 3805 | creative (16 unplaceable; 8 floating; 1101 special: smooth_sandstone, sandstone, cut_sandstone) |
| `mcs_temple_forest` | Silicon23, MIT | 17x19x12 | 1180 | creative (18 unplaceable; 4 floating; 319 special: polished_andesite, smooth_red_sandstone, smooth_sandstone) |
| `mcs_temple_hills` | Silicon23, MIT | 21x21x32 | 2133 | mostly (171 special: polished_andesite, brown_terracotta, lantern) |
| `mcs_temple_plains` | Silicon23, MIT | 17x21x14 | 1398 | mostly (4 unplaceable; 320 special: polished_andesite, red_terracotta, red_concrete) |
| `mcs_temple_savanna` | Silicon23, MIT | 19x21x14 | 1302 | mostly (13 unplaceable; 13 floating; 106 special: smooth_sandstone, sandstone, polished_andesite) |
| `mcs_temple_snow` | Silicon23, MIT | 13x17x13 | 1179 | creative (606 special: calcite, snow_block, white_concrete) |
| `mcs_temple_sunflower` | Silicon23, MIT | 21x19x20 | 2696 | mostly (15 unplaceable; 611 special: smooth_quartz, white_concrete_powder, white_concrete) |
| `rs_mossy_well` | TelepathicGrunt, LGPL-3.0 | 5x5x6 | 83 | mostly (1 special: bell) |
| `uad_ice_spike_temple` | TelepathicGrunt, LGPL-3.0 | 19x21x17 | 1516 | creative (1514 special: packed_ice, ice, blue_ice) |
| `ybei_end_tower` | YUNGNICKYOUNG, LGPL-3.0 | 29x29x27 | 3794 | creative (3 unplaceable; 3 floating; 3525 special: end_stone_bricks, obsidian, end_stone_brick_wall) |
| `ybei_end_tower_broken` | YUNGNICKYOUNG, LGPL-3.0 | 29x29x25 | 3732 | creative (3 unplaceable; 3 floating; 3446 special: end_stone_bricks, obsidian, end_stone_brick_wall) |
| `ybf_battle_bridge_gate` | YUNGNICKYOUNG, LGPL-3.0 | 11x19x20 | 1873 | creative (5 unplaceable; 1510 special: nether_bricks, red_nether_bricks, orange_terracotta) |
| `ybf_keep` | YUNGNICKYOUNG, LGPL-3.0 | 37x25x32 | 8230 | creative (328 unplaceable; 324 floating; 7162 special: nether_bricks, red_nether_bricks, yellow_terracotta) |
| `ybom_parthenon_0` | YUNGNICKYOUNG, LGPL-3.0 | 50x25x24 | 11447 | creative (3847 unplaceable; 8632 special: dark_prismarine, prismarine_bricks, prismarine_wall) |
| `ybwh_witch_hut_double` | YUNGNICKYOUNG, LGPL-3.0 | 15x13x9 | 466 | creative (164 unplaceable; 17 special: brown_stained_glass, barrel, brewing_stand) |
| `yungs_wood_bridge` | YUNGNICKYOUNG, LGPL-3.0 | 4x17x5 | 138 | mostly (4 special: prismarine_wall) |
| `yurt` | Silicon23, MIT | 13x13x8 | 373 | creative (258 special: smooth_quartz, blue_glazed_terracotta, white_banner) |

`mcs_castle_base` and `mcs_castle_top` are the two halves of one castle (the top goes on the base,
18 more layers); the sky palace halls and `ybf_keep` are jigsaw pieces whose connectors are left
out. `ybom_parthenon_0` is built for under water. Whole YUNG jungle temples (33000+ blocks) are
over the library limit and the MCS pagoda tower comes in three stacked sections; they aren't in.

Local only (`blueprints/downloaded/`): `abridged_stone_bridge` (MIT stated only on Modrinth, no
license in the repo), `totw_tower_bottom` (CC-BY-NC-SA), `mineflayer_smallhouse1` and
`cbp_small_cottage` (unknown origin; the second is an Axiom `.bp`). `planet_minecraft_pick` is a
manual slot.

Most "can't make" items are decoration (lanterns, barrels, banners, bookshelves). In creative mode
`gather_materials` takes them from the creative inventory, so everything above builds there.

## Contributing a blueprint

The shared library is meant to grow. A build can come in two ways: as a source in
`blueprints/sources.yaml` that anyone can refetch (preferred for files in a public repository), or
imported by hand from a file you have.

**License rules.** Only builds whose author lets anyone share a modified copy:

- yes: MIT, Apache-2.0, CC0-1.0, CC-BY-3.0/4.0, CC-BY-SA-3.0/4.0, LGPL-2.1/3.0, BSD, Unlicense,
  public domain, your own build (pick one of these for it);
- no: no license, "all rights reserved", non-commercial (NC) or no-derivatives (ND), a license
  that only the Modrinth or CurseForge page states while the repository has none, a repository
  whose license covers the code but not the structure files (check COPYING, NOTICE, README), a
  collection of other people's builds, block swaps of vanilla structures, and Planet Minecraft
  downloads unless the page itself states one of the licenses above.

Record the attribution exactly as the source gives it: the author as the copyright line or the
repository credits them, the license as its SPDX id, the page, and the license text.

**From a repository: add a source.** Pin the url to a commit, add the sha256, and fetch it:

```yaml
- name: my_keep                       # lowercase, digits, _; unique
  url: https://raw.githubusercontent.com/<owner>/<repo>/<40-char commit>/<path>/keep.nbt
  sha256: <sha256sum of the file>
  page: https://github.com/<owner>/<repo>
  author: <as credited>
  license: MIT
  license_url: https://raw.githubusercontent.com/<owner>/<repo>/<same commit>/LICENSE
  redistribute: true
  tags: [castle, keep, tower]         # categories come from these
  style: medieval
  max_blocks: 9000                    # when it has more than 4000 blocks
  notes: what it is, main materials, anything odd
```

```sh
just blueprint-fetch --only my_keep --check   # convert and report, write nothing
just blueprint-fetch --only my_keep           # write blueprints/library/my_keep.yaml and the license text
just blueprint-check                          # rewrites nothing; --fix updates LICENSES.md if it says so
```

**From a file: import it.**

```sh
just blueprint-import keep.schem --out blueprints/library --name my_keep \
  --tags castle,keep,tower --style medieval \
  --license CC-BY-4.0 --author "Jane Builder" --source https://example.org/jane/keep \
  --url https://example.org/jane/keep.schem --license-file LICENSE.txt
```

Writing into `blueprints/library/` (or any folder with a `LICENSES.md`), the import refuses to run
without `--license`, `--author` and `--source` (an https page), refuses licenses outside the list,
needs `--license-file` unless the license requires no notice (CC0, Unlicense, public domain), copies
that text to `licenses/<name>.txt`, writes `feasibility` into `meta`, rewrites `LICENSES.md` and
runs the library checks on the result. `--category` overrides the categories from the tags.

**Preview it** before you commit: `just blueprint-preview my_keep` (every layer and the materials),
or `just blueprint-preview my_keep --top`; in game, `!blueprint_show my_keep` and `!build_plan
template=my_keep preview=true`.

**The checks it must pass.** `just blueprint-check` (part of `just check`) validates every file in
`blueprints/` and `blueprints/library/`:

| check | |
|---|---|
| parses | the blueprint format (schema, palette, rows of equal length) |
| blocks | every role's block (and fallback) is a 1.21.1 block or item; modded blocks are errors in the shared library |
| preview | the text drawing renders |
| size | at most 128 on a side, 30000 blocks, a 2 MB YAML file |
| names | unique across both folders; a shared file is called `<name>.yaml` |
| attribution (shared) | `meta.license` from the list, `meta.author`, `meta.source` (https), `meta.tags`, `meta.feasibility`, `meta.license_file` existing under `licenses/` (unless no notice is needed) |
| LICENSES.md (shared) | matches the blueprints' meta exactly |
| walkable | our own `house`, `defence`, `fort` and `castle` blueprints say `meta.walkable: true` or `false`; with `true`: every place to stand on the design (4+ cells) is reachable on foot from outside, through doors and up stairs and ladders; every enclosed room has a door; stairs have two blocks of head room |
| spider proof | `walkable: true` and tagged `defence` (or `spiderproof: true`; `spiderproof: false` opts out): a spider from outside, which climbs any face but not out from under an overhang and can't open doors, can't get anywhere you can only reach through a door. A lip of bottom slabs sticking out at the top of the outer wall, all round, is the usual answer |
| lit | `walkable: true` and `lit: true`: no place inside (reachable only through a door) where a mob can spawn in the dark |

The walking checks are in `src/skills/blueprintWalk.ts` (pure, on the voxel helpers in
`voxelPlan.ts`; `test/blueprint-walk.test.ts`). They cover the fortress, cabin, cottage,
small_house, tower and watchtower; the hut (a flat roof nobody walks on), the outpost (walls with
no walkway), the shelter (sealed on purpose) and wall_segment say `walkable: false`.

`just blueprint-check --full` adds the survival simulation and fails when `meta.feasibility` is out
of date; `--fix` rewrites the computed meta (size, blocks, materials, feasibility) and `LICENSES.md`;
`--dir <folder>` and `--shared <folder>` check other folders (your own library, a pull request's).
Then add the build to the table above and open a pull request.

## Capture

"Save this as gatehouse": `blueprint_capture name=gatehouse` takes the region around where the
asking player stands (11 wide, 10 high from their feet down one, `size` and `height` change it),
or two corners `x1 y1 z1 x2 y2 z2`. Owners only, at most 32 per side and 4000 blocks.

- Only player-made blocks are kept: ground, plants, leaves and snow are "don't care"
  (`all=true` keeps them). The result is trimmed to the blocks.
- Air enclosed by the build along its row and its column (a room, a doorway) stays "must be
  clear", so a copy gets an empty inside; air outside the walls is "don't care".
- States are read from the world as they are, and the drawing is north-up as the build lies.
  The blueprint's `facing` is the side its first door is on (or `facing=`), so building the copy
  facing another way turns every stair, door and log with it.

```
!blueprint_capture gatehouse 812 69 40 820 75 46
!build gatehouse                       (somewhere else, door towards you)
```

## Designs from the LLM

The model writes a blueprint in the same YAML format (or JSON, or as an object) and calls
`blueprint_design`. Nothing in it runs; it is data, checked in this order:

1. the zod schema and the format rules (palette characters, roles, rows of equal count);
2. at most 24 blocks on each side and 1500 blocks (`settings.build.designMaxBlocks`);
3. every role's block is a real 1.21.1 block or item (`oak_plank` gets "did you mean
   oak_planks?"; modded names pass with a warning);
4. every block has something to click for its state in build order (the same simulation the
   shipped blueprints are tested with);
5. nothing floats: every block connects through touching blocks to the bottom layer.

Problems come back worded for a retry:

```
design tiny_tower has problems: 1 block floats with nothing under or beside it connecting to
the ground: layer 4 row 1 col 1 "#" (cobblestone). Fix them and call blueprint_design again
```

A design that passes is saved to the learned library with author, `source: designed`, the date,
size, block count and materials, and the reply carries a top-view preview. `save=false` only
checks. Any player can have a design checked; saving it is for owners.

## Generated designs

Some designs are code, not files: a fortress sized to its site, an ice palace with a number of
towers. A generator registers itself once at module load and then behaves like a library entry:
`blueprint_list`, `blueprint_search` and `blueprint_show` list it (marked `generated`, with its
knobs) and `build template=<name>` builds it.

A generator may also take a file design and add to it under the same name: the stock `fortress`
is `blueprints/fortress.yaml` with an air gap round its walls (`src/skills/stockFortress.ts`,
knobs `clearance` and `clearanceAbove` in `settings.fortress`; see
[the air gap round the walls](./base-projects#the-air-gap-round-the-walls)). The checks above run
on the file.

```ts
import { registerGenerated } from './blueprint-library.ts'

registerGenerated('ice_palace', (agent, knobs) => icePalaceBlueprint(Number(knobs.towers), String(knobs.ice)), {
  description: 'an ice palace with corner towers',
  tags: ['castle', 'palace', 'ice'],
  settings: 'icePalace',                 // knob values come from settings.icePalace
  knobs: {
    towers: { description: 'corner towers', default: 4, min: 0, max: 8 },
    ice: { description: 'wall block', default: 'packed_ice', values: ['packed_ice', 'blue_ice', 'snow_block'] }
  },
  source: 'src/skills/icePalacePlan.ts'
})
```

- `make(agent, knobs)` gets the agent (settings, data folder, storage) and the knob values: each
  knob's default, overlaid with `settings.<settings>` (`knobValues`). It returns a `Blueprint`, or
  `null` when it has nothing to offer right now; cache inside it if generating is slow.
- `agentLibrary(agent)` is every library plus the generated designs (they come last and win by
  name); `build`, `build_plan` and the library actions use it. A generator that throws is reported
  in the library's errors and left out.
- The entry shows `generated, knobs towers=4 (0-8), ice=packed_ice (packed_ice|blue_ice|snow_block)
  (settings.icePalace)`, and its tags get `generated`.
- `unregisterGenerated(name)` and `generatedDesigns()` are there for tests and tools.

### The colosseum

`colosseum` is a generated design every bot has (`src/skills/colosseum.ts`, design in
`src/skills/colosseumPlan.ts`): a Roman amphitheatre after the Flavian Amphitheatre, 95x79 and
about 30 high by default, about 38k blocks plus footing where the ground dips. An elliptical
plan on a stepped stylobate, three arcaded storeys with engaged half-columns (plain below, Ionic
in the middle, Corinthian with white capitals above), an attic with pilasters, small windows and
velarium masts, two vaulted ambulatories with stairs between the storeys, four axial entrances
(the south one the main gate) with passages to the arena, a stepped cavea with walkways and
vomitoria, a colonnade and a terrace round the top, and a sand arena in a podium wall. Hidden
light blocks light every surface a mob could spawn on. Knobs (also `settings.colosseum`):

| knob | default | |
|---|---|---|
| `scale` | 1 (0.75 to 1.5) | every size and height |
| `hypogeum` | false | corridors under the arena, trapdoor lines in the floor, a stair down |
| `ruined` | false | the east side of the outer ring broken down, as on the real one |
| `velarium` | true | the masts above the attic |

In creative `build template=colosseum` (at a spot, main gate facing the way given) runs it as a
[build job](./build-jobs): `build_status`, `build_job pause|resume`, `build_job change
scale=0.8 ruined=true`. The palace and the colosseum share `src/skills/voxelPlan.ts` (the
grid, light, spawn and reachability checks, blueprint conversion and previews).

### The Cathedral of Brasília

`brasilia_cathedral` is a generated design every bot has (`src/skills/brasiliaCathedral.ts`,
design in `src/skills/brasiliaCathedralPlan.ts`): Oscar Niemeyer's Catedral Metropolitana, 96x87
and 44 high by default, about 24k blocks plus footing where the ground dips. A hyperboloid crown
of 16 curved white ribs rising from a ring 60 across, pinched to a waist where a ring roof with
a glass oculus closes the nave, then flaring out into the open crown; stained glass in broad
blue, white and green bands between the ribs (after Marianne Peretti's glass); the nave floor
four below the plaza, entered from the south down a dark ramp and through a tunnel under the
reflecting pool; four bronze evangelists by the ramp; the bell tower (a slender slab with four
bells in an opening at the top) and the low white dome of the baptistery to the east; calcite
paving. Rib and dome steps carry quartz stairs, so the curves read smooth and nothing spawns on
them; light blocks hidden in the paving and the nave floor light the rest. Every block can go in
bottom-up (a block under it or beside it in its own layer), walked stairs have head room, and the
pool water is enclosed. Knobs (also `settings.brasiliaCathedral`):

| knob | default | |
|---|---|---|
| `scale` | 1 (0.6 to 1.5) | every size and height |
| `pool` | true | the reflecting pool round the crown (else paving and a low rail) |
| `bell_tower` | true | the bell tower with its four bells |
| `statues` | true | the four evangelists by the ramp |
| `glass` | peretti | `peretti` (blue, light blue, white, cyan and lime bands) or `clear` |

`build template=brasilia_cathedral` runs as a [build job](./build-jobs) like the colosseum. The
pool's water cells are `water`: the command method (`/fill`) places them; by hand a builder needs
water buckets. The bottom-up check (`hangingBlocks`) and the stair head-room check
(`stairsWithoutHeadRoom`) live in `src/skills/voxelPlan.ts` for every design.
When a block still has nothing to be placed against (a light hanging in a high hall), the
builder puts in a short chain of temporary blocks from the nearest support, or else a straight
column of up to 64 from the floor or a wall, places the block and digs the props out again
(`src/skills/propPlan.ts`).

So does the reachability check: `unreachableAreas(view, walkable(view, start))` lists the groups
of floor cells you could stand on but can't walk to from the start (cells joined by moves up or
down one layer). A floor is a design block you can stand on that isn't a stair, a slab or glass
(sloped roofs, ribs, domes and skylights are no place to be) or what the design calls ornament
(the palace's spire cones); groups under 6 cells (a merlon top, a ledge) don't count. The ice
palace, the colosseum and the cathedral all run it in their validators, and the palace also
names the places a visitor must reach (`d.places`: the wall walk on every side, each corner
tower's foot, wall-walk floor and lookout, the passages through the gate towers, the hall, the
podium and both roof terraces all round, the second and third tiers, the balcony); its tests
check them at every scale. In the palace the corner towers' spirals pass a floor at the wall walk
with doorways onto it on both sides, the walk goes through the gate towers, the hall and the
second tier have doors out onto the podium and the first roof terrace on every side, two flights
climb from the hall into the second tier and wall stairs climb that to the second roof terrace;
the crown's roof is a slope round the spire. In a palace too small for any of these (scale 0.5
and under) the tower rooms are reached by flights against the wall and the roof round the third
tier slopes, with a railing.

### Cologne Cathedral

`cologne_cathedral` is a generated design every bot has (`src/skills/cologneCathedral.ts`, design
in `src/skills/cologneCathedralPlan.ts`), our own Kölner Dom (no schematic copied). At scale 1 a
metre is a block: 144 long, the transept 86 across, the nave and its four aisles 45 across, the
nave vault 43 high under a steep dark tile roof with its ridge at 61, and the twin west towers
157 high. The towers have square stages with corner buttresses and open belfry windows, an
open-work octagon with pinnacles, and open-work spires with crockets and a tuff finial; the west
front has three portals (one in the middle, one in each tower), a great window and a rose in the
gable. The transept has three aisles and a portal, a great window and a rose at each end; the
choir ends in an apse with an ambulatory and seven radiating chapels; flying buttresses with
pinnacles run along the nave and the choir and round the apse; a slim crossing spire carries a
gold star. Dark weathered sandstone is deepslate bricks (some cracked, blackstone string
courses), the tracery and mullions are tuff, every window is stained glass. Inside: a floor with
hidden lights, pointed arcades between the nave and the aisles, a row of piers between the inner
and the outer aisles, a pointed vault, the crossing piers and the golden shrine of the Three Kings
in the choir. The west front faces south as drawn, so `facing` turns the towers that way.

Layer 0 is footing (natural ground already there counts) and layer 1 is the floor and the plaza
round it, so the design's ground layer is 1: a group whose own design it is gives
`groundLayer: 1`; ordered by name from another group it stands on its layer 0, one block up.

| scale | size (w x d x h) | blocks (plus footing) |
|---|---|---|
| 0.5 | 53 x 83 x 83 | about 26k (4.4k) |
| 0.6 (default) | 61 x 97 x 98 | about 37k (5.9k) |
| 1 (real size) | 95 x 156 x 161 | about 137k (15k) |

At scale 1 the finials are 157 above the floor, under the build limit with the ground at y 62.
Roofs, vaults and flyers are height fields whose columns overlap, so every block goes in
bottom-up; tops nobody walks to (roofs, buttresses, the tower platforms) are capped with stairs
or slabs, so nothing spawns there and no ledge counts as a place to be. Knobs (also
`settings.cologneCathedral`):

| knob | default | |
|---|---|---|
| `scale` | 0.6 (0.5 to 1) | every size and height; 1 is the real cathedral |
| `spires` | true | the open-work tower spires and the crossing spire (else the towers end at the octagon, as they stood for centuries) |
| `buttresses` | true | the flying buttresses and their pinnacles |
| `interior` | true | the lit floor, the piers between the aisles, the crossing piers and the shrine (else the inside is left as the ground is) |

`build template=cologne_cathedral` runs as a [build job](./build-jobs) like the others, and a
group builds it by name: `jax rax gex build cologne here`.

### Rollercoaster

`rollercoaster` is a generated design every bot has (`src/skills/rollercoaster.ts`, design and
rules in `src/skills/rollercoasterPlan.ts`): a ride, not a sculpture. One closed circuit of rails
starts and ends at a station: out of the station over two boosters, a lift hill of powered rails,
a flat top, a top run, a straight drop, a square helix of one and a half turns round a core column
(one level down on each side) and the long return to the station. Get into a minecart at the stop,
press the button beside it, and the cart runs the whole track and stops at the station again.

| knob | default | |
|---|---|---|
| `height` | 14 (12 to 24) | the lift hill's top above the station track |
| `length` | 4 (0 to 16) | extra straight track on the station side and the top run |
| `helix` | true | the square helix after the drop (else the drop runs straight to the return) |
| `theme` | wood | beds, supports and the station: wood (spruce), stone (stone bricks) or quartz |
| `station` | true | the roof on posts and its lantern (the stop, the button and the platform are always there) |

The default is 21 x 23 x 19 with 84 rails and about 400 blocks (plus footing): a small job for a
group. The biggest (height 24, length 16) stays under 1,500 blocks.

**The station.** In travel order: a flat rail at level 2, two brakes (unpowered powered rails)
sloping down to level 0, a plain rail, two boosters. An unpowered powered rail halves a cart's
speed every tick and stops it under 0.03 blocks a tick, so a cart coming back stops on one of the
brakes whatever its speed. The stone button on the platform beside the lower brake powers both
brakes for a second; on a slope gravity starts the standing cart downhill and the powered rail
pushes it on, so it always leaves forwards. (A flat stop would need a solid block at its back end
to know which way to push, and in a circuit both ends are track.) The builders place blocks, not
entities: bring a minecart, or use one on the stop.

**Why it rides.** Vanilla gives a rail its shape from the rails beside it, one up and one down,
when it is placed, so every rail has exactly its two neighbours on the circuit within reach and
nothing else: the shapes come out as drawn in any placement order (the unit tests replay vanilla's
placement in many orders). Slopes are one block per block and only on straights, curves are
flat, powered rails lie on redstone blocks and never curve, every climbing rail is powered, no
power reaches the brakes but the button's, and every rail has two cells of air over it. The tests
also ride a minecart round every knob combination with vanilla's rail physics (with and without
stored momentum, `test/coaster-helpers.ts`): it comes back to the station, never slower than a
block a second. A lap of the default coaster takes about 11 to 14 seconds. Rail shapes in
blueprint cells turn with the blueprint, so any `facing` works.

`build template=rollercoaster` builds it, and a group builds it by name: `jax rax build the
rollercoaster here` (or "a roller coaster"). `just coaster-test` builds it on the local test
server and rides it two laps.

## Viewing the library

`just blueprint-viewer` (or `node src/cli.ts blueprints serve`) starts a small read-only web
server and prints its URL; open it in a browser to look through the library and at each
blueprint in 3D.

```sh
just blueprint-viewer                         # http://127.0.0.1:8787/, this machine only
just blueprint-viewer --host 0.0.0.0          # every interface: prints a URL per LAN address
just blueprint-viewer --port 9000 --bot Pax   # another port, and Pax's learned library too
```

It binds to 127.0.0.1 unless `--host` says otherwise. There is no login, so only open it to a
network you trust; it can't change anything either way.

**The page.** On the left, the list: every blueprint in `blueprints/` and `blueprints/library/`
(and the bot's learned ones with `--bot`), each with its size, block count, size class, style,
categories, feasibility badge, author and license, searchable by name, tags, materials or author,
filtered by category, size class, style, feasibility and library, and sorted by name, blocks or
footprint. The generated designs are listed first. In the middle, the blueprint as coloured
blocks: drag to orbit, right-drag to pan, the wheel zooms. Slabs are half blocks, carpets and
trapdoors thin plates, fences, walls and panes posts, torches and lanterns small and glowing;
glass, stained glass and ice are see-through. The layer slider shows the build up to a layer
(look inside, or follow it layer by layer), the facing menu turns it the way `build facing=` would,
and hovering a block shows its name, state and local coordinates (x west to east, y up, z north to
south, from the lowest north-west corner). On the right: the description, author, license and a
link to the source page, the tags and entrance side, the materials with counts, and for a
generated design its knobs as a form (ice palace scale, wall block...) that generates it again.
The address keeps the selection (`#bp/box_house?facing=east`, `#gen/ice_palace?scale=0.5`), so a
link opens the same view.

**Explore mode.** The explore button in the toolbar, or `F`, switches from orbiting to flying
through the build without collisions, starting from where the orbit camera was and looking the
same way. Click the view to capture the mouse and look around with it; `Esc` frees it again.

| key | |
|---|---|
| `W` `A` `S` `D` or the arrows | forward, left, back, right, relative to where you look (forward climbs or dives with the view) |
| `Space` or `E` | up |
| `Q` or `C` | down |
| `Shift` (held) | four times faster |
| wheel | speed up or down (shown in the help box) |
| `F` | back to orbit, with the orbit centre straight ahead so the view stays put |

The speed starts from the model's size (a hut is slow, the ice palace fast) and doesn't depend on
the frame rate. Keys do nothing while you type in the search box or a knob field. Sprint is
`Shift`, not `Ctrl`, because `Ctrl+W` would close the tab. The mode is remembered in the browser
(localStorage); the address stays the selection. Without pointer lock or a mouse (phones,
tablets) the button is hidden and the view stays orbit only.

Colours come from a table keyed on block names (`blockLook` in `src/skills/blueprint-viewer.ts`):
stone grey, packed ice light blue, snow white, each wood its planks or bark colour, dyed blocks
their dye, and so on; the shape suffix (`_stairs`, `_slab`, `_wall`...) and decorative prefixes
(`polished_`, `cut_`, `waxed_`...) are taken off first. The test fails when a block in the library
has no rule, so a new blueprint with a new block needs a line in the table. No textures.

**The API** (JSON, GET only; anything else is 405):

| endpoint | |
|---|---|
| `/api/blueprints` | the index: the entries as `blueprint_list` sees them (no file paths; `link` when the source is an https page), the generated designs with their knobs |
| `/api/blueprints/<name>?facing=east` | one blueprint after role resolution (each role's default item): `size` [width, depth, height], `palette` (block, state, colour, opacity, shape, count), `cells` as flat `[x, y, z, palette index, ...]`, `materials`, `meta` and the index entry |
| `/api/generated/<name>?<knob>=<value>&facing=` | a generated design made with those knobs (numbers clamped to the knob's range, listed values enforced, unknown keys ignored), in the same shape plus the knob values used |

**What it serves.** The three files in `viewer/` by a fixed list (`/`, `/app.js`, `/style.css`) and
the API; every other path is 404, names must be blueprint names (`[a-z0-9_]`), and nothing is read
from the request but the path and the query. It never serves the YAML files themselves, `data/`,
`.env` or anything else in the checkout, and the index carries no paths. three.js (MIT, r170) comes
from jsDelivr through an import map pinned to that version, so the browser needs internet access
once; there is no build step.

**Generated designs** in the viewer are the ones registered with `registerGenerated`; the viewer
process also registers the ice palace (`ice_palace`, knobs `scale` 0.35 to 1.5 and `useIce`) when
nothing else did, loads the stock fortress's gap (`src/skills/stockFortress.ts`), and loads `src/skills/fortressDesign.ts` when it exists. Knob values reach the
generator as its knobs and as `settings.<settings>`, as they would for a bot. A generator without
`knobs` in its info shows its default and no form.

## Rename and delete

`blueprint_rename from to` and `blueprint_delete name` work on learned blueprints only, for
owners. Shipped and user blueprints are never touched.

## Building policy

`building` decides what "build me a house" means when the request names no blueprint:

| policy | |
|---|---|
| `library` (default) | build the best saved match by tags and size; design one only when nothing fits |
| `creative` | design a new blueprint for the request with `blueprint_design`, then build it; the best match is the fallback when the design keeps failing |
| `ask` | while an owner is online, offer 2-3 matches (or a new design) and wait for the answer; offline, the same as `library` |

Set it in the profile (`building: creative`) or live with `!config_set building ask` (a
[feature toggle](./live-config.md)). `blueprint_pick text="a small house by the river"` applies
it and answers with what to do next; the LLM prompt tells the model to call it when a request
doesn't name a blueprint, so a policy change takes effect on the next request without touching
the cached system prompt. Pax runs on `library`.

```mermaid
flowchart TB
  R(["build request"]) --> N{"names a<br/>blueprint?"}
  N -->|yes| B["build it"]
  N -->|no| P["blueprint_pick<br/>search the libraries"]
  P --> M{"policy"}
  M -->|library| L{"a match?"}
  L -->|yes| B2["build the<br/>best match"]
  L -->|no| D["blueprint_design<br/>validate, save"]
  M -->|creative| D
  D -->|problems| F["fix and retry"] --> D
  D -->|keeps failing| B2
  D -->|saved| B3["build the<br/>design"]
  M -->|ask| O{"owner online<br/>and matches?"}
  O -->|yes| A["offer 2-3 matches<br/>wait for the owner"]
  O -->|no| L
  A --> B2
  A -.->|"something new"| D

  classDef cmd fill:#f1f5f9,stroke:#475569,color:#0f172a
  classDef prof fill:#dcfce7,stroke:#16a34a,color:#14532d
  classDef vari fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
  classDef inst fill:#ede9fe,stroke:#7c3aed,color:#4c1d95
  classDef ask fill:#fef3c7,stroke:#d97706,color:#78350f
  class R cmd
  class N,M,L,O vari
  class P,D,F inst
  class B,B2,B3 prof
  class A ask
```

## Testing

`test/schematic-formats.test.ts` generates a legacy `.schematic` (doors, stairs, AddBlocks,
unknown ids, tall plants), a Schematica file, WorldEdit 7 `.schem` files with all their extras, a
gzipped Create structure with modded blocks and an Axiom `.bp`, and checks detection by content.
`test/blueprint-viewer.test.ts` covers the viewer: the index, a known blueprint, facing, a generated
design with knobs (clamped, listed values, settings), 404s, path traversal and writes refused, the
fixed list of viewer files, a learned library with `--bot`, and the colour table covering every
block in the library and the ice palace.
`test/blueprint-library.test.ts` writes one small structure as a Sponge v2 and v3 `.schem`, a
`.litematic` (negative size, entries spanning longs) and a structure `.nbt` with prismarine-nbt
and checks that all four import to the same YAML; it also covers the block limit and crop
suggestion, capture from a fake world, design checks (good, floating, oversized, unknown block,
unplaceable state), search ranking, the policy, path safety with symlinks, the learned library
and the actions with a fake agent. It also covers the metadata (categories, size classes, style
guesses, feasibility), the category, style and feasibility filters, generated designs with knobs
from settings, the library check and LICENSES.md, and `withMeta` touching only the meta block; and
it checks that every blueprint in `blueprints/library/` has a feasibility, an allowed license and
a category.

On a live server, `scripts/library-test.ts` designs a kiosk, builds it, captures it, builds the
copy elsewhere, imports `blueprints/import/well.schem` and builds it, and checks the policy with
the owner online; `clean` breaks what it built:

```sh
node scripts/library-test.ts run 700 120
node scripts/library-test.ts clean
```

## Limitations

- Apart from wood, captured and imported blueprints name exact blocks, so a survival bot needs
  those very items; `gather_materials` knows wood, the stone family (slabs, stairs, walls, stone
  bricks, smooth stone), glass and the common crafted pieces, not every block (no lanterns,
  barrels, bricks, terracotta or polished stones yet).
- Structure pieces from mods often rest on terrain that isn't in the file, and some hang
  horizontal logs with no neighbour to click; the fetch report lists those as unplaceable.
- `rotation=0..15` (signs, banners, skulls) isn't turned when a blueprint is rotated.
- Imports keep blocks, not block entities: chests come empty, signs blank.
- A design is checked for placeability and support, not for looks; the preview is there for the
  owner to judge.
