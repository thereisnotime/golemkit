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
| `jax rax build the cathedral here` | the design's ground layer replaces the block you stand on; a bot that can't see you, or is more than 32 blocks from you, teleports itself to you (`/tp <self> <owner>`) instead of flying |
| `jax rax build the cathedral at X Y Z` | Y is the height you stand at (F3) |
| `... facing east scale=0.8 statues=false` | facing (default south) and knobs of the design |
| `jax rax build colosseum here` | any other generated design by name (`colosseum`, `cologne`, `fortress`, ...), a letter or two misspelt is fine; its own ground layer (the plaza or floor) replaces the block you stand on, with its own knob defaults |
| `jax rax build the rollercoaster here` | the rollercoaster ("a roller coaster" works too); `height=20 theme=stone` and the other knobs as usual |
| `jax rax gex build cologne here` | Cologne Cathedral; the group's own words don't get in the way ("build the cologne cathedral here" is Cologne's even for the Brasília group), and "cathedral" alone, which both cathedrals share, stays the group's own |
| `jax rax cathedral status` | units done/total, percent, who works on what, ETA; the first bot named answers |
| `jax rax pause / resume / stop the cathedral` | what is built stays; a running unit is dropped within a renewal |

`build_status` shows the same, `group_post`, `group_control` and `group_build` are the actions.

## How the work is split

The site goes first. Clear units dig out every cell of the footprint the design wants as air,
and the natural ground over the design: in each column, natural ground above the column's lowest
solid cell, whether the design leaves the cell unset (a hillside over the plaza) or wants a block
there (dirt in the crown's roof would close in the nave under it; the build puts the block back).
Roles that take natural ground as it is (the footing) stay. They go in bands of four layers from the top down, cut into
the same strips as the build. A clear unit waits for the one above it in its strip, and the bottom
band of build units waits for the lowest clear unit of its strip, so on a slope the bots dig the
hill down from the surface instead of building the low layers in tunnels. Clear units go through
the normal clear pass, nearest cell of the top layer first: only natural blocks are dug, never the
bots' own work, a player's (board marks) or a block of the design already right in its cell. When
an owner ordered the job (`orderedBy` on the board is one of the bot's owners), the site is theirs
to clear: clear units and build units take away whatever is in a cell and wrong for it, natural or
not (an old hut, a path, the owner's scaffolding), and still leave other players' marked blocks and
design blocks already right. Empty boats, rafts and plain minecarts in the design's cells are broken too (the clearing reads blocks and would never see them); ridden ones, chest or storage ones and a minecart standing on the design's own rails (a rollercoaster's cart at its station) stay. A clear unit over ground that is already open is done at once; one that gets no closer for 90 s is done with what it could reach (cells it can't get at, a hillside face at the box's edge, don't hold the build). A job posted before clear
units existed (board version 1, no `v: 2` in the spec) gets them when a bot loads it: build units
keep their state, and a held build unit that now waits for clearing is let go. A single bot's new
big build (a build job) digs its site the same way before its sections.

Then the build:

The build's big-build sections (`planSections`: bands of layers, small enough for one creative
restock) are cut west to east into strips; band x strip is a unit. A unit waits for the unit of the
band below in its own strip (its support), so each bot can work up a strip of its own. A bot claims the lowest ready unit,
preferring one far from the units others hold, builds it with the same section builder a single
bot's big build uses, and marks it done. A unit that gets no closer for three minutes is given back with
the reason in the log (`stalled: no progress ...`). Units it can't finish back off (30 s, doubling) and are
skipped after five failures; the final check tries them again. When every unit is done, one bot
takes the final-check lease, rebuilds what is missing and finishes the job; it whispers the owner
the result. The bot whose unit crosses each quarter whispers the progress.

Group work runs just under the [armed behaviours](/guide/behaviors) (keep_fed, stay_safe) and [reflexes](/concepts/world#reflexes): above idle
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
building. Neither are the bot's owners: what an owner puts on the site is not marked and goes like
anything else on it.

## Upkeep of finished group builds

A bot of the group with `build.upkeep` on (Gex in the cathedral group) keeps up the group's finished
builds along with its own, each on its own `build.upkeepMinutes` clock: it adopts every finished
build job of the board's history into its own job registry, one per design, origin and facing
(the latest run of a repeated build), and repairs them like its own finished jobs, leaving the
cells players built alone. The board's history drops a job's marks, so the bot saves the live
job's marks while it runs and takes them along when it adopts the job. While the group's job runs,
upkeep fills the time the bot has no unit to work; a freed unit takes over and upkeep carries on
from where it stopped. See [build jobs: upkeep](build-jobs.md#upkeep).

## The board

`board.json` is plain JSON (`src/core/group/boardPlan.ts` has the model): the job with its spec,
units (state, holder, lease, failures, who did it, how long), marks and members, and the last five
jobs. Changes go through `boardStore.ts`: a lock file created exclusively (a lock older than 10 s
or of a process that is gone is broken), the change, a temp file renamed over the board. Reading
needs no lock. To reset a group by hand, stop its bots and delete the file.

## Testing

Unit tests: `test/group-board-plan.test.ts` (claims, leases, expiry, refusal, dependencies,
failures, the final check, restart), `test/group-board-store.test.ts` (lock, atomic write, three
processes), `test/group-build-plan.test.ts` (units of the cathedral, clear units top-down, the
migration of an older job, orders). Live, on the local
test server only:

```bash
just testserver up
node scripts/group-build-test.ts ../golemkit-mc-jax ../golemkit-mc-rax 0.6 400 0
```

It copies the two instances, gives them a private board, ops them and puts them in creative over
RCON, has an owner order the cathedral, kills the second bot halfway while it holds a unit
(`GROUP_KILL_PCT`, default 35) and checks the first takes the unit over and the job finishes, then
reads every block back.
