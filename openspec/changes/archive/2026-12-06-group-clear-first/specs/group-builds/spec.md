## ADDED Requirements

### Requirement: Site cleared top-down first
A group build job SHALL start with clear units that dig out every footprint cell the design wants as air and the natural ground over the design, top-down in the build's strips (each waiting for the clear unit above it in its strip), and the lowest build units SHALL wait for the lowest clear unit of their strip. Player-made cells (board marks) SHALL never be dug.

#### Scenario: Cathedral on a slope
- **WHEN** the owner orders the cathedral into a hillside
- **THEN** the bots first take the top clear units, dig the hill down to the plaza, and only then build each strip bottom-up at the open surface

### Requirement: Older jobs get clear units
A bot that loads a build job of an older spec (no clear units) SHALL insert them on the board, keeping the build units' index and done state, and SHALL let go a held build unit that now waits for clearing.

#### Scenario: Running job after an update
- **WHEN** Jax and Rax reload with the new code while a v1 cathedral job is on the board
- **THEN** the first bot to load it adds the clear units, the held build units are dropped, and both bots continue with the clear units
