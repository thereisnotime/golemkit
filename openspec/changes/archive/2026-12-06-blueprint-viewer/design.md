## Server

`viewerHandler(opts)` is a pure `(method, url) => response` function, so the tests call it without
sockets; `serveViewer` wraps it in node:http. GET and HEAD only. Static files come from a fixed map
of three URL paths to files in `viewer/`; no path from the request is ever joined to a folder.
Blueprint names must pass `checkName` (`[a-z0-9_]{1,48}`) before any lookup, and lookups go through
`loadLibrary`, which only reads regular `*.yaml` files at the top of the library folders. Index
entries drop `file`, so absolute paths never leave the process. `--bot` must look like a Minecraft
username and only adds `data/bots/<bot>/blueprints/` as the learned library.

Default bind is 127.0.0.1; `--host 0.0.0.0` lists a URL per non-internal IPv4 address. No auth: it
is read only and serves nothing secret.

## Payload

Cells go out as one flat number array `[x, y, z, paletteIndex, ...]` with a palette of
`{block, state, color, opacity, shape, emissive, count}`; the full-size ice palace (about 25k
blocks plus air) is about 350 KB. Air cells are counted, not sent. Roles resolve to their default
item with an empty inventory (`resolveRoles(bp, {})`); `block:<name>` roles show the block name.

## Colours

`blockLook(name)` maps a block to colour, opacity, glow and a rough shape: special cases (lights,
torches), dyed blocks (16 dye colours, mixed for terracotta, glazed, powder), woods (planks and
bark per wood), then the name with shape suffixes and decorative prefixes taken off against a base
table. `known: false` marks a hash-colour guess; the test requires every block in the library and
the ice palace to be known, so the table grows with the library.

## Client

One InstancedMesh per palette entry (a few dozen draw calls), instances sorted by y so the layer
slider is just `mesh.count`. Hover raycasts the instanced meshes, throttled to every 60 ms.
Selection lives in the URL hash. Every API string goes in through `textContent`; links only for
`https://` values.

## Alternatives

Vendoring three.js into `viewer/vendor/` (MIT allows it) would work offline but adds ~700 KB of
minified code to the repository; the pinned CDN import map is enough for a LAN tool. Textures from
minecraft-assets were left out: colours read well at a distance and need no asset licensing.
