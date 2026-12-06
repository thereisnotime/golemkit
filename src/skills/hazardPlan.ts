// Hazard blocks, pure and unit tested (test/hazard-plan.test.ts): which blocks hurt or trap the
// bot to stand in or on, what that costs the pathfinder, and where it may not pillar.
//
// Why: Pax fled two zombies at 11 health into a field of powder snow, sank in, tried to pillar
// out ("Server refused to place spruce_log ...: the block is still powder_snow": a block can't go
// where powder snow is) and froze to death. Powder snow has no collision box, so the pathfinder
// sees it as air and walks into it; standing in it slows the bot to a crawl and, after 7 s, freezes
// it for 1 damage every 2 s. Leather boots let a player walk on top of it (vanilla).
// Lava, fire, magma, campfires, cactus, berry bushes and wither roses are hazards too. Every
// steered step (steer.ts) goes through the step guard (stepGuard.ts), which uses this list.

export interface Wear {
  /** Leather boots worn: powder snow holds the bot up. */
  leatherBoots?: boolean
  /** Fire resistance: fire and lava don't hurt (they still are not ground). */
  fireResistance?: boolean
}

/** Hurts or traps to stand in (feet or head) or on. */
const HAZARDS: Record<string, string> = {
  powder_snow: 'powder snow (freezes, can\'t build in it)',
  lava: 'lava',
  fire: 'fire',
  soul_fire: 'fire',
  magma_block: 'a magma block',
  campfire: 'a campfire',
  soul_campfire: 'a campfire',
  cactus: 'a cactus',
  sweet_berry_bush: 'a berry bush',
  wither_rose: 'a wither rose',
  cobweb: 'a cobweb (traps)'
}
const FIRE = new Set(['lava', 'fire', 'soul_fire', 'magma_block', 'campfire', 'soul_campfire'])

/** Why a block is a hazard for the bot as it is now (null: it isn't). */
export function hazardOf (name: string | null | undefined, wear: Wear = {}): string | null {
  const n = name ?? ''
  const why = HAZARDS[n]
  if (!why) return null
  if (n === 'powder_snow' && wear.leatherBoots) return null
  if (FIRE.has(n) && n !== 'lava' && wear.fireResistance) return null
  return why
}

/** Extra pathfinder cost per step into a hazard (like a water step, much worse). */
export const HAZARD_STEP_COST = 100

/**
 * Pathfinder step cost for a node: its feet block, the block above it (head) and the block under
 * it (powder snow under the feet means sinking into it). 0 when none of them is a hazard.
 */
export function hazardStepCost (cells: { feet?: string | null, head?: string | null, below?: string | null }, wear: Wear = {}): number {
  if (hazardOf(cells.feet, wear) || hazardOf(cells.head, wear)) return HAZARD_STEP_COST
  if (cells.below === 'powder_snow' && !wear.leatherBoots) return HAZARD_STEP_COST
  if (cells.below && cells.below !== 'powder_snow' && hazardOf(cells.below, wear) && cells.below !== 'cobweb') return HAZARD_STEP_COST
  return 0
}

/**
 * Why it must not pillar (or dig in) where it stands, or null: in powder snow or any hazard at the
 * feet or head (a block can't be placed into powder snow, and the bot can't jump out of it), or
 * standing on one.
 */
export function pillarRefusal (cells: { feet?: string | null, head?: string | null, below?: string | null }, wear: Wear = {}): string | null {
  // the placement goes into the feet cell: powder snow there refuses it whatever the boots
  if (cells.feet === 'powder_snow' || cells.head === 'powder_snow') return 'standing in powder snow'
  const h = hazardOf(cells.feet, wear) ?? hazardOf(cells.head, wear) ?? hazardOf(cells.below, wear)
  return h ? `standing in or on ${h}` : null
}

/** Whether it is stuck in a hazard now (feet or head), and which. */
export function inHazard (cells: { feet?: string | null, head?: string | null }, wear: Wear = {}): string | null {
  return hazardOf(cells.feet, wear) ?? hazardOf(cells.head, wear)
}

/**
 * Why a block must not be dug: lava on any face of it (the sides, below, above) or diagonally
 * beside it, where it would run into the hole. `around` names each neighbour (north, below,
 * north-east, ...). The bunker checks every block before it digs it (survival.ts).
 */
export function lavaDigRefusal (around: Record<string, string | null | undefined>): string | null {
  for (const [where, n] of Object.entries(around)) if (n === 'lava') return `lava ${where} of it`
  return null
}

/** The neighbours lavaDigRefusal looks at, as offsets from the block to dig. */
export const DIG_NEIGHBOURS: Record<string, readonly [number, number, number]> = {
  north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0],
  'north-west': [-1, 0, -1], 'north-east': [1, 0, -1], 'south-west': [-1, 0, 1], 'south-east': [1, 0, 1],
  below: [0, -1, 0], above: [0, 1, 0]
}
