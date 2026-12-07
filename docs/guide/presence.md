---
scope: core
---

# Who is online

A bot works for its owners and with other players: it follows them, guards them, brings them
things and reports back. It keeps track of who is on the server (the adapter's `playerJoined`
and `playerLeft` events) so it doesn't walk to where someone logged off or whisper into the void.
The logic is game-agnostic: `src/core/presencePlan.ts` decides, `src/core/presence.ts` keeps the
state (`agent.presence`), spec in `openspec/specs/player-presence`.

## When a player leaves

- **Actions about them stop at once.** An action declares `targetsPlayer: true` when it is about a
  player (`params.player`, else the player it runs for): `come`, `follow`, `goto_player`,
  `look_at`, `guard`, `protect`, `feed_player`, `bring_item`. The current one ends with
  `failed: pe4ka left the server`, a suspended one is dropped, and while they're gone a new one
  fails with `pe4ka is not on the server (left 12 min ago)`. Work that isn't about them (chopping,
  a build they ordered) goes on.
- **Owner behaviours idle.** `follow_owner`, `guard_owner` and `bodyguard` score 0 with no owner
  online and pick up again when the owner is back in sight.
- **Goals they ordered** keep going on their own; the "on my own" limits
  (`llm.goals.maxTurns`, `timeoutMin`) count from the leave. See
  [Goals and building](./goals-and-building.md#owner-away-things-that-keep-failing).
- **Whispers to them are not sent.** A whisper or whisper reply to an offline owner is held for
  their return (same text once, 6 per player, 24 h); to anyone else it is dropped.
  `agent.whisper(to, text, { hold: true | false })` overrides that. A hook that whispers
  `owners` with none online addresses all owners, so the death report is held. The LLM's
  whisper tool answers "pe4ka is not on the server: not sent, kept for when they are back".

## When they're back

About 4 seconds after an owner with held lines rejoins, the bot whispers one line:

```
while you were away (40 min): I died at 10 64 -3: zombie | goal "build a house" 2/4 steps, still on it
```

Newest first, 3 items of up to 90 characters, the rest counted. The LLM brain adds the active
goal (`agent.presence.addReporter`); a report with only that is sent after 5 minutes away or more.

## What the LLM sees

`observe()` (the snapshot in every LLM turn) has `owners: [{ name, online, leftMinutesAgo }]`.
Owners missing after a (re)connect count as gone from then. The join and leave events say
"pe4ka (your owner) left the server" and "joined the game after 40 min away".
