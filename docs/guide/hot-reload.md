---
scope: mixed
scopeNote: "The reload machinery (generations, scopes, quiet moments, triggers) is game-agnostic core; the layer boundary names the Minecraft adapter files that stay loaded, and the quiet-moment facts come from the adapter."
---

# Hot reload

A running bot can load new code for its skills, brains and behaviours without leaving the
server. It doesn't reconnect, it keeps its position, inventory and in-memory state in core (the
[action lock](/concepts/architecture#the-action-lock-and-priorities), chat queue, storage, [journal](/guide/journal), danger memory, settings), and whatever it was
following or guarding carries on with the new code. A normal restart, by comparison, drops the
connection for about 15 s and forgets what it was doing.

```
!reload                 owners: load the new code at the next quiet moment
!reload force=true      now, even mid-fight (still lets the current job finish first)
!reload status=true     which code generation runs, what is pending, which triggers are on
node src/cli.ts reload [name]    the same from a shell (sends the bot's process SIGHUP)
kill -HUP <pid>                  the same, by hand
```

Whispers work without the `!`. Only owners can reload, and the action is never offered to an
[LLM brain](/guide/llm-brain) as a tool.

To run other actions from a shell, use the [control socket](./control): `just ctl <bot> act <action>`.

## How it works

Node can't unload an ES module, but it caches modules by URL. A reload imports the [variant](/concepts/variants-profiles) again
as `variants/buddy.ts?gen=3`; a module resolve hook (`src/core/reload/hooks.ts`, registered with
`module.registerHooks`) passes `?gen=3` on to every file of the reloadable layer it imports, so
the whole reloadable graph comes in fresh, never a mix of old and new files. Stable files never
get a tag and keep one identity, so `instanceof ActionAbortedError`, `dangerMemory(agent)` and
the other module-level maps keyed by agent or bot still match across generations.

Then each agent swaps its code (`Agent.reloadCode`):

1. Wait for the running job to finish, up to `reload.actionWaitS` (20 s), then abort it through
   its signal. A long-running action (`follow`, `guard`, `protect`) is noted instead.
2. Call `stop()` on the old brains, then dispose the old generation's scope: every listener and
   timer the old skills and brains attached comes off the bot, the adapter and the agent.
3. Install the new definition: actions, brains (`start`), and, in the world, skill `setup` and
   brain `session` hooks.
4. Start the noted long-running actions again by name, with the same caller and priority.

If importing the new generation throws (a syntax error, a bad import) nothing is touched and the
bot keeps running the old code. If a new brain or skill throws while starting, the agent puts
the old generation back (still in memory) and starts it again. Either way the log says why, and
the owner who asked gets a whisper.

Each reload logs one line per bot:

```
Pax: code reload to generation 3 done in 412 ms (asked by Robin; HEAD 1a2b3c4, 2 files changed):
disposed 41 listeners, 12 timers, 9 cleanups; botListeners 118 -> 118, clientListeners 64 -> 64,
codeListeners 41 -> 41, codeTimers 12 -> 12; resumed follow
```

The before and after counts are the same ones `GOLEM_MEMLOG` prints
([deployment](./deployment#memory)); `generation`, `codeListeners` and `codeTimers` are in memlog
too. Counts that grow with every reload are a leak: some code attached a listener outside its
scope.

## The layer boundary

| layer | what | files |
|---|---|---|
| stable (loaded once) | process entry and CLI, the agent lifecycle, action lock, chat queue, storage, journal, toggles, fleets and blackboard, status tracker, the reload machinery itself, the Minecraft adapter's session plumbing: the Mineflayer bot and its socket, pathfinder setup, server platforms (NeoForge handshake), journal capture, death causes, dig refusals, own-air tracking, respawn | `src/cli.ts`, `src/core/**`, `src/adapters/minecraft-java/*.ts` (not `index.ts`), `src/adapters/minecraft-java/platforms/**`, and the planners the adapter imports: `src/skills/{airPlan,enchants,hazard,hazardPlan,sprintPlan}.ts`, and the guarded movement keys (`src/skills/{steer,stepGuard}.ts`, own air steers through them) |
| reloadable | skills and their planners, brains (command, [reflexes](/concepts/world#reflexes), hooks, intents, behaviours, NPC, [scenes](/guide/scenes), LLM glue, [self-improver](/guide/self-improver)), the behaviour library, needs, NPC behaviours, [context packs](/guide/context-pack), the LLM runtime and providers, variants | everything else under `src/` and `variants/` |

The list lives in `src/core/reload/layers.ts`. The stable layer must not import reloadable code
(it would pin an old copy); `test/reload.test.ts` walks the import graph and fails if it does.

## Writing code that reloads cleanly

Skills and brains attach listeners and timers through the `scope` argument of their hooks:

```ts
setup (agent, bot, scope) {                      // a skill, every session
  scope.on(bot, 'entityHurt', onHurt)
  scope.interval(tick, 1000)
}
start (agent, scope) { scope.on(agent, 'chat', onChat) }      // a brain, once per generation
session (agent, bot, scope) { scope.timeout(firstTick, 3000) } // a brain, every session
```

The session scope is disposed when the session ends or the code reloads; the start scope when
the code reloads or the agent stops. Inside an action, `new Scope('name', signal)` (disposed in
`finally`, and on abort) owns the action's own listeners. Code that installs a listener lazily on
first use and only has the bot uses `clientScope(bot)`, the current session's scope. A class that
owns timers keeps its own `Scope` and disposes it in `stop()`.

Module-level caches need the same care. Node never unloads a module, so a `const cache = new Map()`
in a reloadable file lives on in every old generation with whatever it held: on the builders the
parsed blueprint library, the generated designs (a cathedral is half a million cells) and the
group build's world cells, 50 to 250 MB a reload until the heap ran out. Make such a cache with
`generationCache(max)` from `src/skills/generationCache.ts` and call `holdCaches(agent)` where it
is used: when the last agent's code scope of that generation is disposed (a reload, a stop) the
cache is emptied and keeps nothing after, so late code of the old generation can't fill it again.
A single cached value uses `onCachesGone(() => { value = null })` and checks `cachesGone()` before
storing. Maps keyed by agent, bot or storage (`WeakMap<Agent, ...>`) are not freed by a reload
either, since the agent outlives it; keep what they hold small.

`just check` runs `scripts/reload-lint.ts`: in reloadable files it fails on `x.on(...)`,
`x.once(...)`, `prependListener`, `addListener`, `setInterval` and `setTimeout` unless the receiver
is a scope (a variable named `scope` or `...Scope`). A short wait,
`new Promise(r => setTimeout(r, ms))`, is allowed. A line that has to (it listens on something it
creates and ends itself) carries `// reload-ok: why`; a whole file of those (the LLM CLI
processes, the MCP HTTP server) carries `// reload-ok-file: why`.

## Triggers

| trigger | default | what |
|---|---|---|
| `!reload`, `cli.ts reload`, SIGHUP | on | an owner asks |
| `reload.watch` | off | a `.ts` file under `src/` or `variants/` changes; waits `reload.watchDebounceMs` (1500) after the last change |
| `reload.git` | off | `git pull --ff-only` in the repo every `reload.gitIntervalS` (300 s), reload when HEAD moves |

With an [instance directory](./instances) its `src/` is reloadable too: `reload.watch` watches it,
and `reload.git` pulls the instance repo as well as golemkit (either HEAD moving reloads once).

In a fleet a trigger reloads every bot of the process; `reload.watch` and `reload.git` are on
when any bot has them on. Turn them on in game (`!config_set reload.git true`) or in the [profile](/guide/profiles):

```yaml
reload:
  git: true
  gitIntervalS: 120
  maxGenerations: 20
```

### Quiet moments

A reload waits for a quiet moment on every bot (`src/core/reload/quiet.ts`): not while a reflex
holds the body (a fight, getting air, the water clutch), not in the air, under water or on fire,
not with a hostile mob within 10 blocks, not below 8 health and not within 10 s of getting hurt.
A player's job doesn't block it (the reload waits for the job, see above). `force=true` skips the
check. Requests that come in while one waits are merged.

## Memory: why it restarts now and then

Old generations are never freed: Node keeps every module it has loaded. A reload costs roughly
what loading the reloadable code costs (about 12 MB of compiled code and closures, plus whatever the
old brains still reference; module-level caches are emptied, see above). After `reload.maxGenerations` reloads (20; failed imports count) the
process restarts once at a quiet moment, by the stricter rule (also not in the middle of any job
that isn't long-running): it stops the bots, flushes storage and exits with
`reload.restartExitCode` (75). That needs a supervisor that restarts on a non-zero exit:
`Restart=on-failure` in the [systemd unit](./deployment#systemd-user-service) or
`--restart=on-failure` with podman. A reload that finds changed stable files (core, the adapter
plumbing) schedules the same restart, since only a restart loads them.

## Limits

What still needs a full restart:

- Changes to the stable layer: `src/core/`, `src/cli.ts`, the adapter's own files and platforms,
  and the five planners the adapter imports. A reload notices them and restarts at a quiet moment.
- Profiles and [fleet files](/guide/running#a-fleet): the agent keeps the options it started with (a variant's `settings`
  are re-read on reload; the profile's are not).
- Mineflayer plugins a skill adds are loaded once per session; a new plugin arrives with the next
  session.
- Journal summaries load the LLM providers lazily from the first generation and keep them.
- In-memory state that lives in reloadable modules starts over: the LLM brain's conversation and
  turn queue (its provider process is restarted), behaviour and help-desk state kept in module
  maps, intent pipelines, scene runtimes. What is in storage, the journal or core is kept.
- An old generation's code that is still running asynchronously when it is disposed (an awaited
  promise inside a brain) finishes on the old code; anything it tries to register on its disposed
  scope is dropped (logged at debug).
