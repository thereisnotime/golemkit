## MODIFIED Requirements

### Requirement: Private local test server
golemkit SHALL manage a local Minecraft test server for scenarios with rootless podman only (`just testserver up|down|reset|status`): a container named `golemkit-testserver` with a named volume, the production platform (NeoForge 1.21.1) unless configured otherwise, offline mode, a fixed seed, a flat world whose surface is above slime height, difficulty normal, spawn protection 16, and its game and RCON ports bound to 127.0.0.1 only. The bot SHALL join it with the production platform (neoforge), whose command tree with NeoForge's argument types it reads. The RCON password SHALL be generated locally, stored with mode 600 outside version control and never printed. `down` SHALL remove the container and `down --purge` and `reset` its volume.

#### Scenario: Up on a fresh machine
- **WHEN** `just testserver up` runs with no container
- **THEN** the container is created, the runner waits until RCON answers and sets the gamerules, and prints the address

## ADDED Requirements

### Requirement: Movement generators for gaps, chasms, sheer blocks and ladders
The movement category SHALL have generators for a trench 1 to 3 wide to jump, a chasm 4 to 7 wide to bridge with blocks in hand, a sheer block 3 to 6 high to pillar onto, and a block too hard to dig by hand with a ladder or vines up one face. Every generated scenario SHALL be possible for a skilled player with the kit it hands out (a flooded sealed shaft comes with blocks and/or the lid's tool).

#### Scenario: Chasm
- **WHEN** a bridge_gap scenario is generated
- **THEN** a chasm 4 to 7 wide crosses the whole cell and the bot holds 16 dirt or cobblestone

### Requirement: End conditions for survive scenarios
A survive scenario MAY carry an end goal that must also hold at the time limit (`sheltered`: closed in near a point), and the safety category SHALL have a generator for a night with needs pending, passed only when the bot is still sheltered near its start at dawn.

#### Scenario: Walked out of the shelter
- **WHEN** the bot is alive at dawn but stands 30 blocks from its shelter
- **THEN** the night_shelter_needs scenario fails with the end condition not holding
