## ADDED Requirements

### Requirement: Site food check
Looking at a place, the start-over SHALL score its food: big animals (cow, pig, sheep, mooshroom, goat), small animals (chicken, rabbit), grass and fern plants, crop blocks, sweet berry bushes, open water that does not freeze, each capped and weighted (`foodWeights`, `foodCaps`), plus a village (villagers or a bell), multiplied by `coldFood` where water freezes. A place SHALL need a food score of `minFood` (0 turns the rule off), the fallback place `fallback.food`, and the food score SHALL add to the site score (`weights.food`).

#### Scenario: snowy grove with a few rabbits
- **WHEN** a place has two rabbits, no grass plants and only frozen water, with badBiomes empty
- **THEN** it is rejected with "little food" and the walk goes on

### Requirement: Search time limit
After `maxMinutes` of travelling (0: no limit) the start-over SHALL settle at the best place seen so far, if it has seen one.

#### Scenario: four hours on the road
- **WHEN** it has travelled for 241 minutes and looked at places before
- **THEN** it settles at the best of them

### Requirement: Stash precious things
The stash_precious behaviour SHALL put the precious items it carries (`stash.kinds`, less `stash.keep`) into its own chest at home, putting down a new chest when none has room: right after a start-over settles when the settle could not stash them (`stash.afterStartOver`), and whenever it is weak (health at or below `stash.weakHealth`, food at or below `stash.weakFood`, night with `stash.night`, armour below `stash.minArmour`) and carries `stash.carryAbove` or more. Never without a home, further than `stash.maxDistance` from it, or while a start-over is under way.

#### Scenario: weak with diamonds and iron
- **WHEN** the bot has 4 health, 5 diamonds and 30 iron ingots, 20 blocks from home
- **THEN** it goes home and stores them in its chest
