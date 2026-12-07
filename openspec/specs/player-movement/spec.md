# player-movement Specification

## Purpose
How a bot walks to a player who asked (`come`, `goto_player`, `follow`; `src/skills/movement.ts`, decisions in `src/skills/comePlan.ts`).

## Requirements

### Requirement: Walking to a player who asked
`come` and `goto_player` SHALL walk to where the player stands at the start of each walk. A walk the pathfinder ends with a stopped path or a changed goal while the action still holds the body and is not aborted SHALL be walked again after a short pause, up to 8 times. A walk that finds no path, stops getting closer or takes too long SHALL be tried again only when it got the bot at least 2 blocks closer, up to 2 times. When it gives up the reply SHALL say why in plain words (a ledge it can't climb, a drop it can't take, walled in, stuck in water, something keeps pulling it off the path, sealed in for the night) and SHALL NOT contain the pathfinder's error text. Both actions SHALL be long-running, so a reflex that takes the body suspends them and they resume afterwards; a command preempted that way SHALL be answered "coming", not "can't". `follow` SHALL set its goal again when something else cleared or replaced it while it holds the body.

#### Scenario: A reflex's stop lands on the new path
- **WHEN** the owner says "come here" as a reflex finishes and the pathfinder reports "Path was stopped before it could be completed"
- **THEN** the bot walks again and reaches the owner

#### Scenario: The owner up on a cliff
- **WHEN** the owner stands 6 blocks up a cliff and the pathfinder finds no path
- **THEN** the bot replies "can't reach you: you're up on a ledge I can't climb, about N blocks off"
