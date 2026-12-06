## Decisions

- **Feasibility lives in meta, not in the index code.** Working out what gather_materials can make
  needs `materials.ts`, which pulls in construction and the rest of the action layer;
  `blueprint-library.ts` stays pure and reads `meta.feasibility`. Every writer (fetch, import CLI
  and action, capture, design, `blueprint-check --fix`) computes it with `blueprint-survival.ts`,
  and `blueprint-check --full` fails when the stored value no longer matches the simulation.
- **Feasibility rule.** `survival` = every block placeable in build order, nothing floats, every
  item made by gather_materials. `mostly` = at most a quarter of the blocks need items it can't make
  and at most 2% (min 2) are unplaceable or floating. Otherwise `creative`.
- **Size class.** small < 150 blocks, medium < 600, large < 3000, huge from 3000; 20+ on a side is
  at least large, 40+ is huge, so a slim tall tower isn't "medium".
- **Categories** are a fixed set derived from tags (tower, wall, gate -> defence; keep, palace,
  fortress -> castle; bridge, road -> infrastructure; well, temple -> decoration ...), so old and
  imported blueprints get one without editing; `meta.category` overrides.
- **LICENSES.md from meta.** A contribution that never went through sources.yaml is still listed;
  `blueprint-check` compares the file with what the meta says.
- **withMeta rewrites only the meta block**, so the importer's compact palette and layers stay as
  written (the YAML library re-flowed whole files before).
- **Generated designs.** `registerGenerated(name, make, info?)` keeps the signature the fortress
  branch introduced (`make(agent)` still works, the knob values come as a second argument) and adds
  `info` with description, tags, knobs (description, default, values or min/max) and the settings
  key they are read from. `agentLibrary(agent)` adds them after every library (winning by name); a
  generator that returns null is skipped, one that throws is reported in `errors`.
- **Check limits.** 128 per side, 30000 blocks, 2 MB per YAML file; fast mode (in `just check`)
  skips the survival simulation and the full layer drawing.
