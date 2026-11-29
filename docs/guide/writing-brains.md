---
scope: mixed
scopeNote: "The brain interface, act() and chat are game-agnostic; examples that listen to agent.bot are Minecraft."
---

# Writing brains

A brain decides what the bot does. Skills say *what is possible*; brains pick *what happens
now*. A bot runs several brains at once and they share the body through
[priorities](../concepts/architecture#the-action-lock-and-priorities).

## The interface

```ts
import { defineBrain, PRIORITY } from '../core/index.ts'

export const sentry = (opts: { radius?: number } = {}) => defineBrain({
  name: 'sentry',
  start (agent, scope) {                 // once when the agent starts (and on the new code after a reload)
    scope.on(agent, 'chat', msg => { ... })
  },
  session (agent, bot, scope) {          // every session (after spawn, and after a reload)
    scope.interval(() => { ... }, 1000)  // cleared when the session ends or the code reloads
  },
  stop (agent) { }                       // when the agent stops, and on the old code before a reload
})
```

Listeners and timers go through the `scope` argument, not `agent.on`, `bot.on` or `setInterval`
directly, so a [hot reload](./hot-reload) can take the old generation's off before the new one
starts (`just check` runs `scripts/reload-lint.ts`, which fails on a direct one).

Brains are factories so bots configure them (`sentry({ radius: 20 })`).

## Acting

Brains never drive mineflayer directly. They call actions:

```ts
const result = await agent.act('attack', { radius: 16 }, {
  caller: { kind: 'brain', name: 'sentry' },
  priority: PRIORITY.npc
})
if (!result.ok) agent.log.debug(`sentry: ${result.message}`)
```

This keeps the [action lock](/concepts/architecture#the-action-lock-and-priorities) authoritative: a player's `!stop` aborts whatever the brain
started, [reflexes](/concepts/world#reflexes) can interrupt it, and other brains know the body is busy.

| priority | value | typical caller |
|---|---|---|
| `idle` | 10 | ambient filler |
| `npc` | 20 | NPC routines |
| `scene` | 25 | Scene choreography (sceneBrain), above NPC routines |
| `llm` | 30 | LLM decisions |
| `behavior` | 35 | armed survival behaviours ([keep_fed](/guide/behaviors), stay_safe) |
| `hook` | 40 | context-pack [hooks](/guide/context-pack#hooks-yaml) (hooksBrain) |
| `player` | 50 | chat commands |
| `reflex` | 60 | self-defence, eating, getting out of danger |
| `system` | 100 | boot scripts, admin |

- Higher priority preempts. A preempted `longRunning` action is resumed afterwards.
- Equal priority replaces the current action. All reflexes share priority 60, so the reflexes
  brain referees them (`src/skills/reflexPlan.ts`): a reflex that just started keeps the body for
  1.5 s unless health drops sharply, and escapes (`climb_out`, `retreat`) aren't cut short by a
  fight unless a melee mob is adjacent. See [reflexes](/concepts/world#reflexes).
- Lower priority gets `{ ok: false, message: 'busy: ...' }`. Back off and try later rather
  than retrying in a tight loop.
- `agent.currentAction` tells you what's running and who started it.

## Listening

| source | |
|---|---|
| `agent.on('chat', msg)` | player chat and whispers (`msg.from`, `msg.message`, `msg.whisper`) |
| `agent.on('serverMessage', text)` | joins, deaths, advancements, system text |
| `agent.on('actionStart' \| 'actionEnd', ...)` | what the body is doing |
| `agent.on('session' \| 'sessionEnd', ...)` | connection lifecycle |
| `agent.adapter.on(...)` | game events any adapter emits: `playerJoined`, `hurt`, `death`, `deathCause` (why it died, a moment later; `onDeathReport` from core wraps it), `kicked`, ... (game-agnostic) |
| `bot.on(...)` | anything mineflayer emits (register in `session`, remove in the cleanup; Minecraft only) |
| `agent.fleet.subscribe(agent, fn)` | messages from other bots on the same server |

`agent.observe()` returns a JSON snapshot (position, health, food, time, nearby entities,
inventory, current action, plus whatever skills add). It's what an [LLM brain](/guide/llm-brain) sends to the
model, and handy for any decision logic. For a brain that should work on any game, read
`agent.adapter` (`self()`, `entities()`, `time()`, `players()`) instead of `bot`.

## Talking

Always use `agent.say(text)`, `agent.whisper(player, text)` or `agent.reply(msg, text)`. They
are rate limited (vanilla kicks for chat spam) and split long text. Never call `bot.chat`.

## Example: a greeter

```ts
export const greeter = (greeting = 'welcome, {player}!') => defineBrain({
  name: 'greeter',
  session (agent, bot, scope) {
    const seen = new Set(agent.storage.get<string[]>('greeted', []))
    const onJoin = (p: { username: string }) => {
      if (p.username === bot.username || seen.has(p.username)) return
      seen.add(p.username)
      agent.storage.set('greeted', [...seen])
      agent.say(greeting.replace('{player}', p.username))
      void agent.act('goto_player', { player: p.username }, { caller: { kind: 'brain', name: 'greeter' }, priority: PRIORITY.idle })
    }
    scope.on(bot, 'playerJoined', onJoin)
  }
})
```

## Coordinating several bots

Bots in the same [fleet](/concepts/architecture#fleets-and-multiple-servers) on the same server can message each other and share a blackboard. See
[Fleets and multiple servers](../concepts/architecture#fleets-and-multiple-servers).

## NPCs

For bots that should live on their own, use `npcBrain()` with scored behaviours instead of
writing the loop yourself. See [NPC brain](npc-brain.md).
