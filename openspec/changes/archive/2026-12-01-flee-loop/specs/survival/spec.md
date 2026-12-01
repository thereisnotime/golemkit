## MODIFIED Requirements

### Requirement: Stuck watchdog
With `unstick.enabled` on, when the bot stays within `unstick.radius` blocks for `unstick.minutes` while at least `unstick.failures` actions failed, more than worked, and it is not sheltering in a sealed pit at night, the reflexes SHALL log the 3x3x4 blocks around its feet and run one unstick step every `unstick.stepSeconds`: the local planner (out of water or a hazard, off a tree or perch, up to the sky), a short random walk, and a whisper to an online owner at most every `unstick.reportMinutes`, then start over. A bot that is dry, not up a tree and has room to walk around SHALL only walk. The `unstick.noopRepeats`-th success in a row of the same action with the same result in that spot, and every one after it, SHALL count as a failure (0 turns this off).

#### Scenario: Four hours in a shaft
- **WHEN** the bot has not moved for 10 minutes in a flooded shaft while go_home and upgrade_tools keep failing
- **THEN** the planner gets it out of the water and up, and it tells its owner if it is still there after the ladder

#### Scenario: Standing at home
- **WHEN** the bot stands at home on open ground while its chores fail for 10 minutes
- **THEN** it only takes a short walk, it never digs through the roof

#### Scenario: Stuck in a tree
- **WHEN** the bot has stood on a tree top for 10 minutes while its walks fail
- **THEN** the planner gets it down to the ground before anything else

#### Scenario: The same success over and over
- **WHEN** flee keeps returning "got away from pillager" for 10 minutes without the bot moving
- **THEN** the watchdog counts those runs as failures and starts its ladder
