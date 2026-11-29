## REMOVED Requirements

### Requirement: A refused trip works on what it lacks
**Reason**: replaced by trips declaring requirements; the planner gets them before the trip decides.
**Migration**: none; prepare_trip does it.

## ADDED Requirements

### Requirement: Trips declare requirements
prepare_trip SHALL declare a missing weapon or missing food as requirement goals (`weapon`, `food` with at most 4 x `trips.minFood` points) and get them through the requirements planner before deciding; only what is still missing afterwards SHALL keep the bot home, with what was tried in the reason. A run started from inside such a run SHALL NOT do it again.

#### Scenario: No weapon, two planks and a stick
- **WHEN** a sheep trip is prepared with no weapon and 2 planks and a stick in the inventory
- **THEN** prepare_trip crafts a wooden sword and the trip goes

#### Scenario: No weapon and no wood
- **WHEN** a trip is prepared with no weapon and no wood, and a reachable tree is in sight
- **THEN** the bot chops it, makes a sword and the trip goes
