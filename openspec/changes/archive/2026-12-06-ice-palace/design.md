# Design

- The design is a voxel grid (Uint16 palette indexes; 0 don't care, 1 air). Painting order gives
  overrides: terrace, walls, towers, courtyard, keep, cuts (gates, doors, stair holes), lights.
- Light: block light from each light block through transparent cells (air, unset above the
  ground, glass, ice, stairs, walls), level-bucketed flood fill, incremental when a light is
  added. A dark spawn surface gets a light in the host block under it.
- Ice melts at block light 12+: plain ice there becomes light blue glass after the lights are in.
- Sections go bottom-up so every section stands on finished work; strips of one layer seed from
  the neighbouring strip (construction's `orderCells` uses what is solid now).
- Each section is a normal build with `only`, so ordering, placement, flying, quality check and
  "already right" counting are construction's. Footing accepts natural ground, so only dips are
  filled.
- Answers are deduplicated for 15 s because both a chat brain and the LLM may act on one line.
