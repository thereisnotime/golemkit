---
scope: core
---

# Instance directories

An instance is one bot's own directory, usually its own git repository, next to a golemkit
checkout: its [profile](/guide/profiles), [context pack](/guide/context-pack), code, tests and runtime data. golemkit stays the framework;
the instance holds what makes this bot this bot, and can change (by hand or through
[autonomy](./autonomy)) without touching golemkit.

```
golemkit-mc-pax/            # the instance (its own repo)
  golem.yaml                # the profile: same schema as profiles/*.yaml
  context/                  # the context pack: AGENTS.md, USER.md, MEMORY.md, hooks.yaml, skills/
  src/index.ts              # instance code: defineInstance({ skills, brains, actions, behaviors })
  src/...                   # more instance code (planners, behaviours), imported from index.ts
  test/*.test.ts            # instance tests
  data/                     # runtime data: journal/, store.json, status.json, autonomy/ (gitignored)
  AGENTS.md                 # how to work in the repo (for people and coding agents)
```

Profiles under `profiles/` keep working as before; an instance directory is the alternative for a
bot that lives in a repo of its own.

## Running one

```bash
just run ../golemkit-mc-pax              # from the golemkit checkout
node src/cli.ts run ../golemkit-mc-pax/golem.yaml
GOLEM_INSTANCE=../golemkit-mc-pax just run    # no name: $GOLEM_INSTANCE (then buddy)
just status ../golemkit-mc-pax          # its data/status.json
node src/cli.ts reload ../golemkit-mc-pax
```

`run`, `actions`, `check`, `status` and `reload` take an instance directory (or the path of its
`golem.yaml`) wherever they take a profile name. The process still runs from the golemkit
checkout: `.env`, `.auth/` (LLM logins) and the learned [protected areas](/concepts/world#protected-areas) stay there.

## golem.yaml

The [profile](./profiles) format, with paths relative to the instance directory. On top of the
usual keys:

| key | default | |
|---|---|---|
| `variant` | | a golemkit variant (`companion`) or a file in the instance (`./src/variant.ts`) |
| `name` | the directory name | the instance name (status, logs, autonomy branches) |
| `context` | `context/` if it holds a context file | the [context pack](./context-pack) |
| `dataDir` | `data/` | where storage, [journal](/guide/journal), status and autonomy runs go (in-repo profiles: `data/bots/<username>`) |
| `autonomy` | off | [autonomy mode](./autonomy) |
| `group` | none | a [work group](./groups): bots with the same group share one board for big builds |

The file names `golem.yml` and `profile.yaml` work too.

## Instance code

`src/index.ts` default-exports what the instance adds to its [variant](/concepts/variants-profiles). Every field is optional:

```ts
import { defineInstance, defineAction, ok, z } from 'golemkit'
import { defineBehavior } from 'golemkit/behaviors'
import { nextStep } from './plan.ts'

const tidy = defineAction({
  name: 'tidy_pantry',
  description: 'Sorts the pantry chest.',
  params: z.object({}),
  async run ({ bot, signal }) { /* ... */ return ok('tidied') }
})

export default defineInstance({
  actions: [tidy],            // gathered into one skill named "instance"
  skills: [],                 // defineSkill(...) from golemkit
  brains: [],                 // defineBrain(...)
  behaviors: [],              // defineBehavior(...): armable like the built-in ones
  settings: {},               // defaults under golem.yaml's settings
  extend (def) { return def } // last word on the composed definition
})
```

Import the framework as `golemkit` (the public API, `src/core/index.ts`, with `z` from zod),
`golemkit/skills`, `golemkit/brains`, `golemkit/behaviors`, `golemkit/context`, `golemkit/llm`,
`golemkit/variants/<name>`, or any file as `golemkit/src/<path>.ts`. A resolve hook maps these onto
the golemkit checkout that runs the bot; the instance needs no `node_modules` and no build. It
can't import `mineflayer`, `zod` or other packages directly (they aren't resolvable from the
instance); everything comes through golemkit. Add `{"type": "module"}` in a `package.json` so Node
reads the `.ts` files as ES modules.

The same rules as in golemkit apply (AGENTS.md): erasable TypeScript only, `.ts` import
extensions, listeners and timers through a `Scope`, decision logic in pure planners with tests.

## Hot reload

Instance code is part of the reloadable layer. A [hot reload](./hot-reload) imports the variant
and `src/index.ts` again with the new generation, so a changed planner in the instance comes in
fresh along with golemkit's skills and brains.

- `reload.watch` watches the instance's `src/` as well as golemkit's `src/` and `variants/`.
- `reload.git` pulls golemkit and the instance repo (each with `git pull --ff-only`, when it is a
  git repo); either HEAD moving queues one reload.
- `golem.yaml` itself is read once at start, like a profile; a change to it needs a restart.

## The check

```bash
node src/cli.ts check ../golemkit-mc-pax        # or: just check-instance ../golemkit-mc-pax
node src/cli.ts check ../golemkit-mc-pax --only lint,test
node src/cli.ts check ../golemkit-mc-pax --only profile   # just the golem.yaml
```

Four steps, all against the golemkit checkout that runs the command:

1. **profile**: `golem.yaml` parsed, its variant and `src/index.ts` loaded and every brain's
   options validated, as `run` does before it connects: unknown behaviour names and options that
   no longer exist (say after a behaviour dropped some) fail here instead of at the bot's startup.
2. **lint**: golemkit's reload rule on everything under `src/` (listeners and timers through a
   Scope); no direct imports of `mineflayer`, `prismarine-*`, `minecraft-*` or `vec3` anywhere; only
   `src/skills/` and `src/adapters/` may touch `agent.bot` / `ctx.bot` (as in golemkit).
3. **typecheck**: `tsc` with a generated `.golem/tsconfig.check.json` that maps the `golemkit`
   imports to this checkout.
4. **test**: `node --test test/**/*.test.ts` with the resolve hook, so tests import `golemkit` too.

It is the default gate of [autonomy](./autonomy) runs. Gitignore `.golem/`.

## Moving a profile into an instance

1. Create the repo; copy `profiles/<name>.yaml` to `golem.yaml` and `profiles/<name>/` to
   `context/`.
2. Add `src/index.ts` (`export default defineInstance({})`), `test/`, `package.json` with
   `{"type": "module", "private": true}`, and a `.gitignore` with `data/`, `.golem/`, `.worktrees/`,
   `context/MEMORY.md` if it stays private, `node_modules/`, `*.log`.
3. Move the runtime data: stop the bot, then `cp -a data/bots/<username>/. <instance>/data/`.
4. Run it with `just run <instance>` instead of `just run <name>`.
