# base-projects Specification

## Purpose
TBD - created by archiving change base-projects. Update Purpose after archive.

## Requirements

### Requirement: The bot works through a queue of base projects on its own
A bot with the base projects skill and idle mode `active` SHALL, when nothing else scores, run
one bounded work session on the first ready base project: its health and food at least
`projects.minHealth` and `projects.minFood`, no hostiles close, by day or, at night, only on
projects inside finished and lit walls (`projects.night`).

#### Scenario: Idle at home by day
- **WHEN** no behaviour scores, it is day, the bot is fed and healthy and the stone floor is ready
- **THEN** the `base_project` chore runs `work_on_base`, which takes cobblestone from its chests, gathers what is still missing for at most `gatherMinutes`, builds floor cells for at most `sessionMinutes` and records the progress

#### Scenario: Interrupted
- **WHEN** a session is cut short by a reflex, a death or a reconnect
- **THEN** the next session surveys the world again and builds only what is still missing

### Requirement: The base is extended, never rebuilt or torn down
The bot SHALL find its base by fitting the base blueprint to what stands (settings, the remembered
spot, a build in progress, a finished placement, a named place, home, one block up or down, every
gate side) and SHALL count blocks a role accepts as done. On its own it SHALL dig only natural
blocks and blocks it placed itself, leave every other block in the footprint alone, and leave
floor cells under another build alone.

#### Scenario: Pax's fortress
- **WHEN** the place `fortress` is 560 68 -43 and the old plank walls stand one block up from fortress v2's origin
- **THEN** the base is found at 560 67 -43, the plank walls count as done and the hut's floor columns are left alone

### Requirement: Owners steer the queue
Owners SHALL be able to list the projects, get a dry-run plan, approve, veto, skip, unskip, move a
project to the front, and pause and resume all base work from chat. Others SHALL NOT change it.

#### Scenario: Next
- **WHEN** an owner says "pax build towers next"
- **THEN** towers go to the front of the queue with an ok

### Requirement: Big projects wait for an ok under the policy
With policy `auto` a project with more than `askAbove` blocks to place SHALL be proposed to the
owners online first; with `ask` every building project; with `off` nothing is built. An unanswered
proposal SHALL be handled by `onTimeout` after `askTimeoutMinutes`: wait and ask again after
`reaskHours`, build, or skip.

#### Scenario: No answer
- **WHEN** the floor was proposed 40 minutes ago, nobody answered and `onTimeout` is `wait`
- **THEN** the floor needs an ok again and is proposed again after `reaskHours`

### Requirement: LLM building goals and base projects don't fight
While an LLM goal about building is active and worked on, base projects SHALL wait. A paused goal,
or one untouched for 30 minutes, SHALL NOT hold them, and the projects its text names SHALL count
as asked for by its owner.

#### Scenario: Paused fortress goal
- **WHEN** the goal "Upgrade our fortress to fortress v2: stone floor, corner towers, walkway and gate torches" is paused waiting for its offline owner
- **THEN** floor, towers, walkway, walls and lighting are ready without a new ok

### Requirement: Stuck projects say why
A project whose last sessions got nothing done SHALL show the last session's reason on its queue
line and in the status view; a big project waiting for an ok with no owner online SHALL say so;
the builder SHALL name attachments it found nothing to place against, and the survey SHALL leave
alone attachments whose support block holds something the bot may not change.

#### Scenario: Walkway at 42/44
- **WHEN** two ladders have no wall block to hang on
- **THEN** the walkway line says which ladder hangs on which block and the stage can finish

### Requirement: Wall repairs keep the gate door
The builder SHALL take a door out only when a cell still to build is closed in behind it.

#### Scenario: A wall block missing
- **WHEN** the walls stage is missing one wall block and the door is in
- **THEN** the door stays in while the block is placed

### Requirement: Materials come from an ordered list of sources
The bot SHALL get what a build, a base project session or `gather_materials` still needs from the
sources in `materials.sources` order (default chests, substitutes, craft, nearby, mine, far), one
at a time, planned again after each, until nothing required is short or the time is up. A source
that gave nothing of an item SHALL be skipped for that item for `materials.retryMinutes`. The
session result, `projects`, `plan_base` and the status view SHALL say which sources were used,
what each gave, and why the others were skipped.

#### Scenario: Cobblestone in the chests, none to dig near home
- **WHEN** a repair needs 9 cobblestone, the bot carries none, its chests hold hundreds and stone near home is ruled out by the keep-out and water
- **THEN** it takes 9 cobblestone from its chests, digs nothing, and the line says chests were used

#### Scenario: Nothing in the chests, digging close by failed
- **WHEN** the chests hold no cobblestone and digging close by gave none a few minutes ago
- **THEN** nearby is skipped with that reason and the bot takes a trip down its own staircase mine for the cobblestone, then digs further out past the keep-out if the mine fell short

#### Scenario: Substitutes the blueprint allows
- **WHEN** the floor stage needs cobblestone and the chests hold only andesite, which the floor role accepts
- **THEN** it takes andesite; for the whole fortress (whose walls don't accept andesite) it does not

### Requirement: Holes in the floor are counted
The survey SHALL count an empty floor cell as still to build even when a block that isn't part of
the plan stands on top of it; only a cell that holds a block is left alone as covered.

#### Scenario: Chest over a gap
- **WHEN** a floor cell is air and a chest stands above it
- **THEN** the floor stage lists that cell as still to build

### Requirement: The farm plot grows to farming.plotSize
farm_plot SHALL keep an odd square from farming.plotMin (default 3) up to farming.plotSize (default 7)
inside the walls, a margin of 1 from them and clear of the gate. A kept plot smaller than plotSize
SHALL be grown to the biggest odd square that fits, a square holding the old plot first. The base's
own floor inside it counts as free; the storage and workshop rows, the inside mine's stairs and
hatch and columns with something standing on the floor (a bed, a chest, a table) SHALL stay out. The
new square SHALL be stored as the plot, so the floor project leaves it alone and base safety fills a
hole in it with dirt, and place farm_plot SHALL move to its centre.

#### Scenario: Pax's fortress
- **WHEN** the fortress at 560 67 -43 keeps a 3x3 plot at 557 -43, its floor is stone and nothing stands on it
- **THEN** farm_plot grows the plot to the 7x7 at 555 -45, which holds the old plot

#### Scenario: Nothing bigger fits
- **WHEN** every column around the plot is kept for something else
- **THEN** the plot stays as it is and the project notes there is no bigger free square

### Requirement: Blueprints shape their own projects
A base blueprint MAY give its working order (`meta.order`), draw its farm plot (`meta.plotGlyphs`)
and mark stages worked from inside the walls (`inside`). Base projects SHALL use that order over
the default, keep exactly the drawn plot for `farm_plot`, walk in through the gate before an inside
stage, find the gate among several doors (the one between the yard and the outside), and take the
interior from the floor's own layer. Generated blueprints registered in code SHALL be found by name
like library ones.

#### Scenario: The generated keep
- **WHEN** the base template is `keep` and the fortress run anchored it
- **THEN** the walls come first, then lights, the yard, the farm fence and the drawn 9x9 plot, then the house

### Requirement: No waiting for a dawn that never comes
At a night that never ends (the day/night cycle stopped), base projects SHALL not hold back the
projects outside the walls; the safety planner keeps the bot alive.

#### Scenario: Frozen night, walls not built
- **WHEN** the clock is stopped at night and the walls are not finished
- **THEN** the next step is still work on the walls

### Requirement: Upgrade stages swap a stand-in
A blueprint stage MAY name `strict` items per role: in that stage only that item counts, so a block
another stage accepted (a wooden door) is replaced, and only once the item is carried, never dug
out for nothing. A stage with `obtain` SHALL get its items through the requirements planner.

#### Scenario: No iron door yet
- **WHEN** gate_upgrade is worked on and the bot has no iron door after the requirements planner ran
- **THEN** the wooden door stays, the levers go up, and the stage stays open

### Requirement: Across the walls only through the gate
Once a base's gate is known, every walk to a fixed point on the other side of the walls SHALL go
through the gate first (in or out), and the base's shell (wall, lip, gate, levers) SHALL be
no-break and no-place for the pathfinder and the local planner, with nothing placed on the gate's
steps. When the lever behind an iron gate won't flip from the far side, the bot SHALL flip it from
the doorway, use this side's lever if the door shuts in its way, and otherwise leave the gate open
with a note; it SHALL never be left standing in the doorway.

#### Scenario: Leaving the fortress
- **WHEN** the bot inside the walls is sent to a point outside
- **THEN** it walks out through the gate, shuts it behind it, and digs no wall block

#### Scenario: The far lever refused
- **WHEN** the server refuses the use of the outside lever from inside the yard
- **THEN** the bot steps back into the doorway, turns it off from there and steps in, with the door shut
