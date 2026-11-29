## MODIFIED Requirements

### Requirement: Everyone asks the planner
stay_safe SHALL run the planner's pick through the existing actions (defend, flee or retreat, ranged_defense, shelter, go_home, sleep, eat, creeper, holding still), backing off go_home 60 s doubling to 5 minutes after a failure, with a behaviour score of 40 plus 5 per health point gained, at most 95, and nothing for carrying on or the hard rules (the reflexes own those). The reflexes SHALL start retreat, ranged_defense or defend by the planner's pick when hit or with a mob within 6 blocks. A fight SHALL be left when an escape scores below fighting on (retreatCheck), and escape routes SHALL be tried in the planner's order, each run by the action that does it: go_home (then shutting doors), shelter with the planner's method (dig, enclose, or a pillar it fights from until healed), flee. shelter SHALL sprint a few blocks off a melee mob within 3 blocks before it builds or digs; flee SHALL sprint away from melee mobs steered by hand around drops and water and back off by the pathfinder from shooters and flyers. There SHALL be no second escape ladder (defend's outnumbered escape and back-offs go through escapeFight and flee). defend SHALL go home instead of fighting when the planner prefers going home, and SHALL eat first when the planner says eating then fighting is cheaper. keep_fed's ranged danger SHALL be the planner taking cover. The creeper technique `auto` SHALL use the planner's comparison of hitting (blast risk), baiting (`safety.baitCost`, never near the base) and walking it away.

#### Scenario: Creeper with bare hands
- **WHEN** a creeper walks up to a bot with no weapon away from home
- **THEN** the bot baits it

#### Scenario: Creeper with a diamond sword
- **WHEN** a creeper walks up to a bot with a diamond sword
- **THEN** the bot hits it
