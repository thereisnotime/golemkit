## ADDED Requirements

### Requirement: Blueprint viewer
`just blueprint-viewer` (`node src/cli.ts blueprints serve`) SHALL start a read-only HTTP server, bound to 127.0.0.1 unless `--host` is given, that serves a browser UI listing the blueprint library (name, category, size class, style, feasibility, block count, author and license with a link) and the generated designs with their knobs, and showing the selected blueprint in 3D with a layer slider, facing, block hover and a materials list. Its JSON API SHALL be `/api/blueprints`, `/api/blueprints/<name>` (cells after role resolution, palette with colours, size, meta) and `/api/generated/<name>` with knob values in the query, checked against the knobs.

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
