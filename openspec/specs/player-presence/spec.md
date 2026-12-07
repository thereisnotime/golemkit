# player-presence Specification

## Purpose
Keep the bot aware of whether the players it works for or with are on the server. pe4ka on 2026-12-07: "he needs to be aware of when his target or master leaves the server". Pax kept walking to where a player had logged off, whispered reports nobody could read and counted its "on my own" time from the owner's last word. The logic is game-agnostic: `src/core/presencePlan.ts` (pure) and `src/core/presence.ts` (state), fed by the adapter's `playerJoined` / `playerLeft` events. See docs/guide/presence.md.

## Requirements

### Requirement: Actions about a player stop when they leave
An action that declares `targetsPlayer` (come, follow, goto_player, look_at, guard, protect, feed_player, bring_item) SHALL be about `params.player`, else the player it runs for. When that player leaves the server, the agent SHALL stop it at once, current or suspended, and its result SHALL be `failed: <name> left the server`. Actions not about that player (chopping, building for them) SHALL keep running. While the player is offline, such an action SHALL fail at once with `<name> is not on the server (left N min ago)`.

#### Scenario: following the owner who logs off
- **WHEN** the bot follows pe4ka and pe4ka leaves
- **THEN** follow ends with `pe4ka left the server`, the bot stops moving, and a suspended follow is not resumed

#### Scenario: chores keep going
- **WHEN** pe4ka asked for wood and leaves while the bot chops
- **THEN** the chopping goes on

### Requirement: Owner behaviours idle while the owner is offline
follow_owner, guard_owner and bodyguard SHALL score 0 while no owner is online and SHALL pick up again when an owner rejoins and is in sight.

#### Scenario: owner rejoins
- **WHEN** the owner comes back and is in sight
- **THEN** follow_owner follows them again

### Requirement: Lines to offline players are held or dropped
A whisper or whisper-reply to a player who is offline SHALL NOT be sent. It SHALL be held for their return when it is to an owner (or the caller asks to hold it), deduplicated, at most 6 per player and for at most 24 hours; otherwise it SHALL be dropped. A hook whispering to `owners` with no owner online SHALL address all owners, so a death report is held. The LLM's whisper tool SHALL tell the model the line was not sent.

#### Scenario: death while the owner is away
- **WHEN** Pax dies while pe4ka is offline
- **THEN** the death report is held, not sent

### Requirement: Short report on return
When a player with held lines rejoins, the bot SHALL whisper them one line about 4 seconds later: `while you were away (<time>): <newest> | ... (+N more)`, at most 3 items of 90 characters. Reporters (the LLM brain's active goal) add a line; a report with only reporter lines SHALL be sent only after an absence of 5 minutes or more.

#### Scenario: back after 40 minutes
- **WHEN** pe4ka rejoins after 40 minutes with a held death report and an active goal
- **THEN** Pax whispers `while you were away (40 min): I died at ... | goal "house" 2/4 steps, still on it`

### Requirement: Goals count from the owner's leave
When a goal's owner leaves, the goal's turn and time limits SHALL restart from that moment, and the pause message SHALL say `ran for N min on my own since you left`. A pause while the owner is offline SHALL NOT start an LLM turn to tell them; it goes into their return report. The goal block in the prompt SHALL say the owner is not on the server and how long ago they left.

#### Scenario: 120 minutes after leaving
- **WHEN** the owner talked 100 minutes before leaving and the goal's timeoutMin is 120
- **THEN** the goal pauses 120 minutes after the leave, not 20

### Requirement: The LLM knows who is online
`agent.observe()` SHALL include `owners: [{ name, online, leftMinutesAgo? }]` when the bot has owners. Owners missing after a (re)connect SHALL be marked gone from then. The LLM's join and leave events SHALL say when the player is its owner and, on a return, how long they were away.

#### Scenario: snapshot while the owner is away
- **WHEN** the LLM gets a turn 12 minutes after pe4ka left
- **THEN** its snapshot has `owners: [{ name: "pe4ka", online: false, leftMinutesAgo: 12 }]`
