# blueprints Specification

## Purpose
TBD - created by archiving change shared-blueprint-library. Update Purpose after archive.

## Requirements

### Requirement: Library metadata
The blueprint index SHALL give every blueprint one or more categories from the fixed set house, farm, defence, castle, decoration, infrastructure (from `meta.category` or mapped from its tags), a size class (small under 150 blocks, medium under 600, large under 3000, huge from 3000; at least large from 20 on a side, huge from 40), a style (`meta.style`, else guessed from the name, tags and blocks, or none), and the survival feasibility stored in `meta.feasibility` (`survival`, `mostly`, `creative`) with the number of blocks that need items gather_materials can't make. `blueprint_list` and `blueprint_search` SHALL show them and filter by category, style and feasibility.

#### Scenario: Castle category
- **WHEN** a blueprint is tagged `keep` and someone searches with `category=castle` or the text "castle"
- **THEN** it is found, and blueprints outside the category are not

#### Scenario: Survival only
- **WHEN** `blueprint_search feasibility=survival` is called
- **THEN** only blueprints a survival bot can gather and place as they are come back

### Requirement: Feasibility is written with the blueprint
Fetch, the import CLI and action, capture, design and `blueprint-check --fix` SHALL write `meta.feasibility` and the counts behind it (`uncraftable`, `unplaceable`, `floating`), computed by the same build-order simulation and material planner the bot uses.

#### Scenario: Decoration blocks
- **WHEN** a fetched house needs two lanterns and a composter that gather_materials can't make
- **THEN** its meta says `feasibility: mostly` and `uncraftable: { lantern: 2, composter: 1 }`

### Requirement: Shared library licensing
Every blueprint in `blueprints/library/` SHALL carry `meta.license` (MIT, Apache-2.0, CC0-1.0, CC-BY, CC-BY-SA, LGPL, BSD, Unlicense or public domain), `meta.author`, `meta.source` (an https page), tags, feasibility, and, unless the license needs no notice, `meta.license_file` naming its license text under `licenses/`. `LICENSES.md` SHALL be generated from that meta. `blueprint-fetch` SHALL refuse `redistribute: true` for any other license.

#### Scenario: Non-commercial license
- **WHEN** a source with CC-BY-NC-4.0 is marked `redistribute: true`
- **THEN** blueprint-fetch stops with an error naming it

#### Scenario: Contribution by hand
- **WHEN** someone runs `blueprint-import <file> --out blueprints/library --license MIT --author A --source https://... --license-file LICENSE`
- **THEN** the blueprint, its license text and its LICENSES.md row are written and the library checks run on it; without `--license`, `--author` or `--source` the import is refused

### Requirement: Library check
`just blueprint-check` SHALL check every file in `blueprints/` and `blueprints/library/`: it parses, every block is a 1.21.1 block or item (modded blocks are errors in the shared library), a preview renders, at most 128 per side, 30000 blocks and 2 MB, unique names, and for the shared library the licensing above and an up-to-date LICENSES.md. It SHALL run in `just check`. `--full` SHALL also run the survival simulation and fail when `meta.feasibility` disagrees; `--fix` SHALL rewrite the computed meta and LICENSES.md.

#### Scenario: Missing attribution
- **WHEN** a file in `blueprints/library/` has no `meta.author`
- **THEN** `just blueprint-check` fails naming the file and the field

### Requirement: Walkable, spider-proof, lit blueprints
Our own blueprints tagged house, defence, fort or castle SHALL say `meta.walkable: true` or `false`. With `walkable: true`, `just blueprint-check` SHALL fail when a place to stand on the design (4+ cells) can't be walked to from outside (through doors, up stairs and ladders), when an enclosed room has no door, or when stairs lack two blocks of head room; tagged defence (unless `spiderproof: false`), when a spider from outside can climb to a place only reachable through a door; with `lit: true`, when a place inside is dark enough for mobs to spawn. The shipped fortress SHALL pass all of these: a walkway on all four sides reached by stairs, corner towers with a door to each walk and a ladder to the top, a lip of slabs round the top of the outer walls, and torches inside and on the walk.

#### Scenario: Fortress without its lip
- **WHEN** the fortress's lip slabs are left out
- **THEN** the spider check finds a way in over the battlements and the check fails

### Requirement: Generated designs
`registerGenerated(name, make, info)` SHALL register a parametric design: `make(agent, knobs)` returns a blueprint (or null when it has nothing to offer), `info` names a description, tags, knobs (description, default, values or min and max) and the settings key the knob values are read from. Generated designs SHALL appear in `blueprint_list`, `blueprint_search` and `blueprint_show` with their knobs, marked generated, and `build` SHALL find them by name; they come after every library and win by name. A generator that throws SHALL be reported, not break the library.

#### Scenario: Knobs from settings
- **WHEN** a design registers knob `floors` with default 3 and `settings: tower_gen`, and the agent has `settings.tower_gen.floors: 5`
- **THEN** its generator is called with `floors: 5` and `blueprint_list` shows `floors=3 (1-8) (settings.tower_gen)`

### Requirement: Blueprint viewer
`just blueprint-viewer` (`node src/cli.ts blueprints serve`) SHALL start a read-only HTTP server, bound to 127.0.0.1 unless `--host` is given, that serves a browser UI listing the blueprint library (name, category, size class, style, feasibility, block count, author and license with a link) and the generated designs with their knobs, and showing the selected blueprint in 3D with a layer slider, facing, block hover and a materials list, viewed either by orbiting it or, where the browser has pointer lock, in an explore mode that flies through it without collision (mouse look, WASD or arrows relative to the view, up and down keys, speed scaled to the model size). Its JSON API SHALL be `/api/blueprints`, `/api/blueprints/<name>` (cells after role resolution, palette with colours, size, meta) and `/api/generated/<name>` with knob values in the query, checked against the knobs.

#### Scenario: Explore mode
- **WHEN** the user presses F or the explore button and clicks the view
- **THEN** the mouse turns the camera and the movement keys fly it from where the orbit camera was; F again returns to orbit around a point straight ahead, and the keys do nothing while a form field has focus

#### Scenario: Ice palace at half size
- **WHEN** a browser asks for `/api/generated/ice_palace?scale=0.5`
- **THEN** the palace is generated at that scale and returned with its palette, cells and the knob values used

#### Scenario: Out of range knob
- **WHEN** a numeric knob is given a value past its maximum
- **THEN** it is clamped to the maximum; a value outside a knob's list is refused with 400

### Requirement: The viewer exposes nothing else
The viewer SHALL answer only GET and HEAD, serve only its fixed list of files in `viewer/` and the API, accept only blueprint names (`[a-z0-9_]`) in API paths, and never return file paths, blueprint files, `data/`, `.env` or any other file of the checkout.

#### Scenario: Path traversal
- **WHEN** a request asks for `/../.env` or `/api/blueprints/..%2F..%2F.env`
- **THEN** the answer is 404 and nothing is read

#### Scenario: Write attempt
- **WHEN** a POST or DELETE reaches the viewer
- **THEN** the answer is 405 and nothing changes
