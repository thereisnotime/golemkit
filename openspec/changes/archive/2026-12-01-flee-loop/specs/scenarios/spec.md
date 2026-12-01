## ADDED Requirements

### Requirement: Loops fail a scenario
A scenario setup MAY limit how often an action starts (`maxActions`); starting it more often SHALL fail the run at once. A goal MAY require an action other than the listed safety ones to have run for a number of seconds (`acting`). The safety generators SHALL include `sealed_patrol` (by day in a 2-deep pit with a pillager and a skeleton out of sight on the surface and work pending: out of the pit or on its work within 90 s, at most 3 flee) and `ranged_far` (a skeleton 22 blocks off with a line but out of range: at most 1 flee and 1 cover, alive at 90 s).

#### Scenario: A flee loop in a pit
- **WHEN** the bot starts flee a fourth time in a `sealed_patrol` run
- **THEN** the run fails with the loop as the reason
