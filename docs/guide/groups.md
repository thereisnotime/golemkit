---
scope: mixed
scopeNote: the board (src/core/group/) is game-agnostic; group builds (src/skills/groupBuild*.ts) are Minecraft
---

# Group builds

Bots of one group build one big design together. The owner gives the order once ("jax rax build
the cathedral here"); either bot hearing it puts the job on the group's work board, every bot of
the group joins, and they split the work. If one of them dies, disconnects or exits, the others
take its part over a minute later; nothing built or recorded is lost.

## Setting it up

```yaml
# golem.yaml of every bot in the group
group: cathedral
# or, with options:
group: { name: cathedral, dir: ~/boards, leaseS: 60, renewS: 15, strips: 4, minWidth: 10 }
```

| key | default | |
|---|---|---|
| `name` | | lowercase letters, digits, `_` and `-`, at most 32 (the instance check refuses others) |
| `dir` | `~/.local/share/golemkit/groups` | where `<group>/board.json` lives; `$GOLEMKIT_GROUPS_DIR` sets it too |
| `leaseS` | 60 | how long a claim lasts without a renewal |
| `renewS` | 15 | how often a working bot renews (at most a third of the lease) |
| `strips` | 4 | most strips a band of layers is cut into |
| `minWidth` | 10 | fewest columns in a strip |

The bots must run on the same machine (they share the file). Add the skill and the chat brain in
the instance code:

```ts
import { defineInstance } from 'golemkit'
import { groupBuilds, groupBuildBrain } from 'golemkit/skills'

export default defineInstance({
  skills: [groupBuilds()],
  brains: [groupBuildBrain({ design: 'brasilia_cathedral', words: ['cathedral', 'brasilia'], groundLayer: 5, knobs: 'pool=false', aliases: ['rax', 'builders'] })]
})
```

`aliases` are the other names the bot answers to for group orders (its mates, the group), so
"jax rax build ..." reaches both. golemkit-mc-jax and golemkit-mc-rax are the working example.

## In chat (owners only)

| say | |
|---|---|
| `jax rax build the cathedral here` | the design's ground layer replaces the block you stand on; a bot that can't see you teleports itself to you (`/tp <self> <owner>`) |
| `jax rax build the cathedral at X Y Z` | Y is the height you stand at (F3) |
| `... facing east scale=0.8 statues=false` | facing (default south) and knobs of the design |
| `jax rax cathedral status` | units done/total, percent, who works on what, ETA; the first bot named answers |
| `jax rax pause / resume / stop the cathedral` | what is built stays; a running unit is dropped within a renewal |

`build_status` shows the same, `group_post`, `group_control` and `group_build` are the actions.

## How the work is split

The build's big-build sections (`planSections`: bands of layers, small enough for one creative
restock) are cut west to east into strips; band x strip is a unit. A unit waits for the unit of the
band below in its own strip (its support), so each bot can work up a strip of its own. A bot claims the lowest ready unit,
preferring one far from the units others hold, builds it with the same section builder a single
bot's big build uses, and marks it done. Units it can't finish back off (30 s, doubling) and are
skipped after five failures; the final check tries them again. When every unit is done, one bot
takes the final-check lease, rebuilds what is missing and finishes the job; it whispers the owner
the result. The bot whose unit crosses each quarter whispers the progress.

Group work runs just under the armed behaviours (keep_fed, stay_safe) and reflexes: above idle
chores, NPC routines and the LLM. Each bot's timer joins the group job by itself whenever a unit
is ready and it does nothing more important. Creative only: a bot in survival tells the owner once.

## When a bot goes away

A claim is a lease (60 s) the bot renews every 15 s while it works. A bot that dies, crashes,
disconnects or is killed stops renewing; once the lease runs out the unit is back on the board and
the next bot takes it. A bot whose renewal is refused (the lease ran out and someone else took the
unit, or the owner stopped the job) drops the unit at once. The board is a file, so the job, the
done units and the player-made marks survive every bot restarting.

## Player builds

Each bot's build-job watcher (`settings.build.watch`) also watches the group job's box. A block a
player puts there is marked on the board, and no bot of the group digs or replaces it. Bots of the
group are never taken for players: a mate placing a block next to a player counts as the group
building.

## The board

`board.json` is plain JSON (`src/core/group/boardPlan.ts` has the model): the job with its spec,
units (state, holder, lease, failures, who did it, how long), marks and members, and the last five
jobs. Changes go through `boardStore.ts`: a lock file created exclusively (a lock older than 10 s
or of a process that is gone is broken), the change, a temp file renamed over the board. Reading
needs no lock. To reset a group by hand, stop its bots and delete the file.

## Testing

Unit tests: `test/group-board-plan.test.ts` (claims, leases, expiry, refusal, dependencies,
failures, the final check, restart), `test/group-board-store.test.ts` (lock, atomic write, three
processes), `test/group-build-plan.test.ts` (units of the cathedral, orders). Live, on the local
test server only:

```bash
just testserver up
node scripts/group-build-test.ts ../golemkit-mc-jax ../golemkit-mc-rax 0.6 400 0
```

It copies the two instances, gives them a private board, ops them and puts them in creative over
RCON, has an owner order the cathedral, kills the second bot halfway while it holds a unit
(`GROUP_KILL_PCT`, default 35) and checks the first takes the unit over and the job finishes, then
reads every block back.
