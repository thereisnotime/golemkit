## Why

The blueprint library has 30-odd community builds and generated designs, but the only way to
look at one is a text drawing per layer (`blueprint-preview`, `blueprint_show`). The owner wants to
browse the library from a browser on the LAN and look at each build in 3D.

## What Changes

- `just blueprint-viewer` / `node src/cli.ts blueprints serve [--port 8787] [--host H] [--bot NAME]`:
  a small read-only HTTP server on node:http, bound to 127.0.0.1 unless `--host` is given, printing
  its URLs.
- A single-page UI in `viewer/` (plain HTML, CSS and JS, no build step; three.js r170 from jsDelivr
  through a pinned import map): searchable, filterable list; 3D view with instanced blocks
  coloured per block, translucent glass and ice, orbit controls, a layer slider, facing, hover with
  block name and coordinates; materials with counts; knobs of generated designs as a form.
- JSON API: `/api/blueprints`, `/api/blueprints/:name`, `/api/generated/:name?knobs`.
- `runGenerated(name, agent, knobs)` in blueprint-library.ts so a tool can run one generator with
  chosen knobs. The viewer process registers the ice palace as a generated design when nothing
  else did (bots are unchanged).
- Docs: "Viewing the library" in docs/guide/blueprints.md, the CLI reference.

## Impact

New `src/skills/blueprint-viewer.ts`, `viewer/`, `test/blueprint-viewer.test.ts`; `src/cli.ts`
(new command, lazy import), `src/skills/blueprint-library.ts` (`runGenerated`), `justfile`, docs.
