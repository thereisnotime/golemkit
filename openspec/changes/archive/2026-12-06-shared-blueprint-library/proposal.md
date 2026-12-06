## Why

The blueprint library ships in golemkit so other people can use it and grow it, but it held 22
small community builds, its index only knew tags and block counts, there was no written way to
contribute a build, nothing checked the shipped files, and generated (parametric) designs such as
the fortress had no place in `blueprint_list` and `blueprint_search`.

## What Changes

- Large, freely licensed structures (castles, keeps, towers, walls, temples, large houses) added to
  `blueprints/sources.yaml` and fetched into `blueprints/library/`, each with author, license,
  license text and source.
- Index metadata: categories (house, farm, defence, castle, decoration, infrastructure) from
  `meta.category` or the tags; size class (small, medium, large, huge); style (`meta.style` or a
  guess from name, tags and blocks); survival feasibility (`survival`, `mostly`, `creative`) with
  the items gather_materials can't make, written into meta by fetch, import, capture, design and
  `blueprint-check --fix`. `blueprint_list` and `blueprint_search` filter on them.
- `blueprints/library/LICENSES.md` is generated from the blueprints' own meta, so hand-imported
  contributions are listed like fetched ones. `blueprint-import` takes `--license --author --source
  --url --license-file --style --category` and, writing into the shared library, requires them,
  refuses licenses that don't allow sharing and runs the library checks.
- `just blueprint-check` validates every shipped blueprint (parses, 1.21.1 blocks, preview, size
  limits; shared library: license, author, source, license text, LICENSES.md) and runs in `just
  check`; `--full` adds the survival simulation.
- A generic registry for generated designs: `registerGenerated(name, make, info)` with knobs,
  `agentLibrary(agent)` merging them into the library, shown with their knobs.
- Docs: "Contributing a blueprint" in docs/guide/blueprints.md.

## Impact

`src/skills/blueprint-library.ts`, new `blueprint-survival.ts` and `blueprint-check.ts`,
`src/skills/library.ts`, `src/skills/construction.ts` (build sees generated designs),
`scripts/blueprint-fetch.ts`, `scripts/blueprint-import.ts`, new `scripts/blueprint-check.ts`,
`justfile`, `blueprints/`, docs.
