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
- **WHEN** the place `fortress` is 560 68 -43 and the old plank walls stand one block up from the fortress origin (versions 1 to 3 share the wall ring round the same centre)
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
- **THEN** farm_plot grows the plot to the 7x7 at 555 -46, which holds the old plot and keeps clear of the stairs up to the walk

#### Scenario: Nothing bigger fits
- **WHEN** every column around the plot is kept for something else
- **THEN** the plot stays as it is and the project notes there is no bigger free square

### Requirement: The fortress keeps an air gap round its walls
The stock fortress SHALL keep air round the outside of its outer walls and towers so nothing next
to them lets a mob jump onto a wall or climb over it: every column outside the walls within
`settings.fortress.clearance` blocks (default 2, corners included, 0 or false turns it off) SHALL be
air from the layer above the fortress's ground layer up to `settings.fortress.clearanceAbove` blocks
(default 2) above the highest block of the fortress next to it. Cells the fortress plans there (the
spider lip, the gate torches) SHALL keep their block. The ground layer and what is under it SHALL
stay, so the gap is not a moat and the gate is reached on foot. The fortress SHALL keep its centre,
so an older fortress at the same origin still lines up. The base project `clearance` (after the
walls) SHALL dig out what stands in the gap: natural blocks, leaves, the bot's own blocks and tree
trunks; somebody's build there SHALL be left alone and named in the project's note.

#### Scenario: Dirt piled against the wall and a tree by it
- **WHEN** the fortress walls stand, dirt is heaped one block from the west wall and an oak grows two blocks out with its leaves over the merlons
- **THEN** the clearance project lists those blocks and digs them out, and the ground under them stays

#### Scenario: Someone's block in the gap
- **WHEN** a player's planks stand one block out from the wall
- **THEN** the clearance project leaves them alone and says so in its note

#### Scenario: Gap turned off
- **WHEN** settings.fortress.clearance is 0
- **THEN** the fortress is the 21x21 file design with no air cells and the clearance project has nothing to do
