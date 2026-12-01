## ADDED Requirements

### Requirement: One reach for threats
The safety planner and the actions that carry out its picks SHALL share one test of whether a mob can hurt the bot now (`threatens`): a shooter needs a line of sight from its eyes to the bot and to be within 16 blocks, a melee mob a way to the bot and to be within 16 blocks, and nothing threatens a bot sealed in. Sealed in (walls and a lid, at any time of day) nothing reaches it; down a 1-wide shaft only creepers and flyers do. Fighting, running and cover SHALL only be scored against such mobs, and `flee` SHALL run from the nearest such mob and succeed only when it no longer threatens (or is `distance` away).

#### Scenario: Shooters out of sight of a pit
- **WHEN** the bot is 2 deep in a 1-wide pit by day or at night, with a pillager and a skeleton 15 to 25 blocks off on the surface and no line into the pit
- **THEN** the planner does not pick flee, fight or cover

#### Scenario: A skeleton out of range
- **WHEN** a skeleton 22 blocks off has a line to the bot on open ground
- **THEN** the planner does not run, and carries on at good health

### Requirement: Options whose goal already holds
The planner SHALL NOT pick an option whose goal already holds: fight or flee with nothing that threatens, cover with no shooter that sees it, shelter when sealed in, go_home at home. Such an option is refused with the reason "already done".

#### Scenario: Nothing to run from
- **WHEN** every mob about is out of reach
- **THEN** flee is refused as already done and the bot carries on

### Requirement: Options that do nothing are passed over
An option that finishes `safety.noProgressRepeats` times in a row within `safety.noProgressWindowS` seconds with the bot in the same spot, the same mobs about and the same health SHALL be refused for `safety.noProgressCooldownS` seconds, doubling each time in a row up to `safety.noProgressMaxCooldownS`; a run that changes something clears that. Holding, sleeping and carrying on are not counted. stay_safe SHALL note the options it runs and the reflexes the safety actions they start.

#### Scenario: The flee loop
- **WHEN** flee finished three times in a row from the same pit against the same pillager and skeleton with no damage taken
- **THEN** the planner passes over flee for 3 minutes and does something else (carries on, or another option once that is not working either)
