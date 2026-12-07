# item-pickup Specification

## Purpose
Picking up dropped items (`pickup_items`, `pickupNearby` in `src/skills/pickup.ts`, the `collect_drops` behaviour, `recover_items`) and which drops it leaves alone: drops it kept running out of air going for (`src/skills/pickupPlan.ts`, settings `pickup.*`); and items an owner tosses to it (`src/skills/giftPlan.ts`, pure; glue in `src/skills/gifts.ts`). Docs in `docs/reference/config.md` (`settings.pickup`) and `docs/guide/live-config.md`.

## Requirements

### Requirement: Give up on drops it can't reach without air
The bot SHALL count, per dropped item (by entity id, or within `pickup.matchRadius` blocks of where it lay), how many times going for it was cut short by running out of air. After `pickup.maxAirBreaks` such air breaks (default 2; 0 = never give up) it SHALL treat the drop and the drops lying with it as unreachable for `pickup.unreachableMinutes` (default 10), skip them in pickup_items, in the collect_drops "anything to collect" check and in recover_items, and log one line when it gives up.

#### Scenario: items on the bottom of a lake
- **WHEN** the air reflex stops pickup_items twice while the bot swims down to the same drops
- **THEN** the bot logs that it gives up on them and collect_drops no longer scores those drops

#### Scenario: a drop it can reach
- **WHEN** a drop lies on dry land more than matchRadius blocks from the given-up ones
- **THEN** pickup_items still goes for it

#### Scenario: never give up
- **WHEN** pickup.maxAirBreaks is 0
- **THEN** no drop is ever skipped for air breaks

### Requirement: Forget air breaks after a while
Air breaks and given-up drops older than `pickup.unreachableMinutes` SHALL be forgotten, so drops there count as reachable again.

#### Scenario: given up long ago
- **WHEN** unreachableMinutes have passed since the last air break at a spot
- **THEN** the drops there count as reachable again

### Requirement: Recognise an owner's toss
Minecraft sends no thrower for an item entity, so the bot SHALL treat an item as an owner's gift when it spawns where a toss starts: within 1 block sideways of a player and 0.8 to 1.9 blocks above their feet, that player being the nearest such player and an owner (`agent.isOwner`). Gifts are forgotten 6 minutes after the toss (items despawn after 5).

#### Scenario: the owner throws bread
- **WHEN** an item spawns 1.32 above the owner's feet, straight above them
- **THEN** it counts as a gift from the owner

#### Scenario: a block or mob drop next to the owner
- **WHEN** an item spawns at the owner's feet level or more than a block to the side
- **THEN** it is an ordinary drop

### Requirement: Take a gift even while sheltered
collect_drops SHALL score an owner's gift lying within its radius at 45 (above chores and tool upgrades, below stay_safe's night trips) whatever its items filter. While the bot waits in a sealed pit (bunker) or walled in (enclose), the shelter SHALL check every 1.5 s for gifts: one on the lid of the pit makes it dig the lid, wait for the item to fall in and put the lid back; one just outside a wall makes it open both blocks of that wall, step into the gap, step back and close the wall again. It SHALL open up only with no hostile within 8 blocks, no creeper within 12, and not at 4 health or less with a hostile within 16. pickup_items sealed in at night does the same instead of walking out.

#### Scenario: toss on the lid of the bunker at night
- **WHEN** the owner throws bread onto the lid of the pit the bot is sealed in and no mob is within 8 blocks
- **THEN** the bot digs the lid, gets the bread, seals the pit again and stays sheltered

#### Scenario: a zombie by the hole
- **WHEN** the gift lies on the lid and a zombie is 4 blocks away
- **THEN** the bot leaves the lid shut and says it will open it once the zombie is gone

### Requirement: Say thanks, eat, or say why not
When the bot picks up gifts it SHALL say one line naming them once 1.5 s pass without more ("got 5 bread, thanks"). After taking a gift from a shelter it SHALL eat when food is 14 or less, or health under 16 with food under 18. A gift it can't take SHALL get a plain reason in chat (inventory full; landed on the ground away from the hole; too far from the wall; a mob or creeper this close; on a pillar), at most once a minute for the same words.

#### Scenario: hungry in the bunker
- **WHEN** the bot at food 11 takes 5 bread through the lid
- **THEN** it says "got 5 bread, thanks" and eats

#### Scenario: thrown beside the hole
- **WHEN** the gift lands on the ground 3 blocks from the sealed pit
- **THEN** the bot says it is sealed in a hole, the item landed 3 blocks from it out of reach, and to drop it right on top of the hole
