## ADDED Requirements

### Requirement: A refused trip works on what it lacks
prepare_trip SHALL craft a sword from what the bot carries when it has no weapon. A trip from a behaviour that is refused SHALL work on what it lacks (tripRemedies): no weapon and no materials, upgrade_tools for a sword (wood from any reachable tree, else the wood need); no food, a short find_food by day; and SHALL check once more.

#### Scenario: No weapon, two planks and a stick
- **WHEN** a sheep trip is prepared with no weapon and 2 planks and a stick in the inventory
- **THEN** prepare_trip crafts a wooden sword and the trip goes

#### Scenario: No weapon and no wood
- **WHEN** a trip is refused for "no weapon" with no wood in the inventory
- **THEN** the bot fetches wood and makes a sword before asking again
