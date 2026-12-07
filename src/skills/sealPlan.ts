// Can a dug shelter be sealed here? One pure read of the ground under the bot and what it carries,
// shared by the safety planner (readSituation's `diggable`, the dig time) and the bunker action.
//
// Why: production Pax on snowy slopes dug in again and again where the ground could not close the
// hole: a snow block dug by hand drops nothing (with a shovel it drops snowballs, never the block),
// ice drops nothing without silk touch, snow layers on top are no depth at all, and powder snow
// under the surface opens into a pit it sinks and freezes in. The old check listed snow_block as a
// block the ground "gives" by hand and only looked at the top block.
//
// The read walks the column down from the feet: snow layers at the top are a removable top (dug
// away first, never counted as depth), then up to `depth` blocks of shaft, each with what it drops
// with the tools carried. The lid comes from carried filler, a dug block that is a filler, or four
// snowballs (carried and dug with a shovel) crafted into a snow block in the inventory grid. Pure.

/** Cheap full blocks that don't fall, for pillars, bridges, lids and emergency shelters. */
export const FILLER = /^(dirt|coarse_dirt|grass_block|rooted_dirt|mud|clay|cobblestone|cobbled_deepslate|mossy_cobblestone|netherrack|stone|deepslate|andesite|diorite|granite|calcite|tuff|blackstone|basalt|end_stone|sandstone|red_sandstone|terracotta|.*_terracotta|.*_planks|.*_log|snow_block)$/

export const isFillerName = (name: string): boolean => FILLER.test(name)

/** One cell of the column: its block name, and when known whether it is a full block, its hardness, its snow layers. */
export interface SealCell { name: string, solid?: boolean, hardness?: number | null, layers?: number }

export interface SealKit {
  /** Filler blocks carried (FILLER), all kinds. */
  blocks: number
  /** Snowballs carried. */
  snowballs: number
  /** Item names of the tools carried (pickaxes, shovels, axes). */
  tools: readonly string[]
}

export type SealSource = 'carried' | 'floor' | 'snowballs' | 'none'

export interface SealRead {
  ok: boolean
  source: SealSource
  /** Snow layers to dig away first (at the feet, and loose ones under them): no depth. */
  clear: number
  /** Shaft blocks it would dig (below the cleared top). */
  depth: number
  /** Rough seconds to clear the top, dig the shaft, craft a lid and seal it. */
  digS: number
  /** The lid from the ground (dirt, snow_block, cobblestone), null when carried or none. */
  lid: string | null
  /** Snowballs to craft into the lid (4 per snow block); 0 when the lid is not crafted. */
  snowballs: number
  /** Why it can't be done (or how it would be). */
  why: string
}

const SNOWBALLS_PER_BLOCK = 4
const AIR = /^(air|cave_air|void_air)$/
const LIQUID = /water|lava|bubble_column/
const UNBREAKABLE = /^(bedrock|barrier|end_portal_frame|end_portal|nether_portal|reinforced_deepslate|command_block|structure_block|jigsaw|light)$/
const DIRTS = /^(dirt|grass_block|podzol|mycelium|dirt_path|farmland|coarse_dirt|rooted_dirt|mud)$/
const STONES = /^(stone|cobblestone|mossy_cobblestone|deepslate|cobbled_deepslate|andesite|diorite|granite|tuff|calcite|sandstone|red_sandstone|blackstone|basalt|netherrack|end_stone|terracotta|.*_terracotta)$/
const SHOVELLED = /^(dirt|grass_block|podzol|mycelium|dirt_path|farmland|coarse_dirt|rooted_dirt|mud|clay|sand|red_sand|gravel|snow|snow_block|powder_snow|soul_sand|soul_soil)$/
const HARDNESS: Record<string, number> = {
  snow: 0.1, snow_block: 0.2, powder_snow: 0.25, dirt: 0.5, coarse_dirt: 0.5, rooted_dirt: 0.5, mud: 0.5, sand: 0.5, red_sand: 0.5,
  grass_block: 0.6, podzol: 0.5, mycelium: 0.6, gravel: 0.6, clay: 0.6, ice: 0.5, packed_ice: 0.5, blue_ice: 2.8,
  stone: 1.5, cobblestone: 2, deepslate: 3, cobbled_deepslate: 3.5, netherrack: 0.4, end_stone: 3
}
const TIER_SPEED: Record<string, number> = { wooden: 2, stone: 4, iron: 6, diamond: 8, netherite: 9, golden: 12 }

const has = (tools: readonly string[], kind: string) => tools.some(t => t.endsWith(`_${kind}`))
const bestSpeed = (tools: readonly string[], kind: string) =>
  tools.filter(t => t.endsWith(`_${kind}`)).reduce((m, t) => Math.max(m, TIER_SPEED[t.split('_')[0] ?? ''] ?? 1), 1)

/** Is a cell a full block it can stand on and dig (its solid flag when known, else by name). */
function solidCell (c: SealCell): boolean {
  if (c.solid !== undefined) return c.solid
  return !AIR.test(c.name) && !LIQUID.test(c.name) && c.name !== 'snow' && c.name !== 'powder_snow' && !/torch|grass$|fern|flower|bush/.test(c.name)
}

/** What digging a block drops with these tools, as far as a lid goes: the item and how many, or null for nothing (or nothing worth having). Pure. */
export function dropOf (c: SealCell, tools: readonly string[]): { item: string, count: number } | null {
  const n = c.name
  if (n === 'snow_block') return has(tools, 'shovel') ? { item: 'snowball', count: SNOWBALLS_PER_BLOCK } : null
  if (n === 'snow') return has(tools, 'shovel') ? { item: 'snowball', count: Math.max(1, c.layers ?? 1) } : null
  if (/ice$/.test(n) || n === 'powder_snow') return null
  if (DIRTS.test(n)) return { item: /^(coarse_dirt|rooted_dirt|mud)$/.test(n) ? n : 'dirt', count: 1 }
  if (STONES.test(n)) return has(tools, 'pickaxe') ? { item: n === 'stone' ? 'cobblestone' : n === 'deepslate' ? 'cobbled_deepslate' : n, count: 1 } : null
  if (/_(log|planks|wood)$/.test(n)) return { item: n.replace(/_wood$/, '_log'), count: 1 }
  return null // sand and gravel fall onto its head, clay gives balls, the rest is no lid
}

/** Rough seconds to dig a block with the best fitting tool carried (vanilla: hardness x 1.5 when harvestable, x 5 when not, over the tool speed). Pure. */
export function digSeconds (c: SealCell, tools: readonly string[]): number {
  const h = c.hardness ?? HARDNESS[c.name] ?? 1
  if (h <= 0) return 0.05
  const kind = SHOVELLED.test(c.name) ? 'shovel' : STONES.test(c.name) || /ice$|_ore$/.test(c.name) ? 'pickaxe' : /_(log|planks|wood)$/.test(c.name) ? 'axe' : null
  const speed = kind ? bestSpeed(tools, kind) : 1
  // stone-like needs a pickaxe to drop anything (and digs at a fifth of the speed without one)
  const harvest = !STONES.test(c.name) || has(tools, 'pickaxe')
  return h * (harvest ? 1.5 : 5) / speed
}

export interface SealOptions {
  /** Shaft depth wanted (the bunker's depth). Default 3. */
  depth?: number
  /** Shallower than this is no shelter. Default 2. */
  minDepth?: number
}

/**
 * Can it dig down here and seal the hole, and how: `column` is the cells from the feet down
 * ([feet, below, ...], depth + 2 or more), `kit` what it carries. Snow layers at the top are
 * cleared first and don't count; the shaft stops above anything that is not a full block (a cave,
 * liquid, powder snow) and at unbreakable blocks; powder snow or ice-melt in the way is named. Pure.
 */
export function sealRead (column: readonly SealCell[], kit: SealKit, o: SealOptions = {}): SealRead {
  const depthWanted = o.depth ?? 3
  const minDepth = o.minDepth ?? 2
  const no = (why: string, extra: Partial<SealRead> = {}): SealRead => ({ ok: false, source: 'none', clear: 0, depth: 0, digS: 0, lid: null, snowballs: 0, why, ...extra })
  const feet = column[0]
  if (!feet) return no('nothing known under me')
  if (feet.name === 'powder_snow') return no('standing in powder snow')
  let clear = 0
  let digS = 0
  let snowballs = 0
  const drops: string[] = []
  const take = (c: SealCell) => {
    digS += digSeconds(c, kit.tools) + 0.4 // and the fall into the hole
    const d = dropOf(c, kit.tools)
    if (d?.item === 'snowball') snowballs += d.count
    else if (d && isFillerName(d.item)) drops.push(d.item)
  }
  if (feet.name === 'snow') { clear++; take(feet) }
  let j = 1
  while (column[j]?.name === 'snow') { clear++; take(column[j]!); j++ }
  let depth = 0
  let stop = ''
  for (let k = 0; k < depthWanted; k++) {
    const c = column[j + k]
    const under = column[j + k + 1]
    if (!c || !under) { stop = 'the ground under me is not loaded'; break }
    if (c.name === 'powder_snow') { stop = `powder snow ${k + 1 + clear} below me`; break }
    if (!solidCell(c) || UNBREAKABLE.test(c.name) || (c.hardness !== undefined && c.hardness !== null && c.hardness < 0)) { stop = `${c.name} ${k + 1} below me`; break }
    if (under.name === 'powder_snow') { stop = `powder snow under the ${c.name} ${k + 1} below me`; break }
    if (!solidCell(under) || LIQUID.test(under.name)) { stop = `${AIR.test(under.name) ? 'a hollow' : under.name} under the ${c.name} ${k + 1} below me`; break }
    take(c)
    depth++
  }
  const dug = column.slice(j, j + depth).map(c => c.name)
  const ground = [...(clear ? ['snow layers'] : []), ...dug].join(', ') || column[j]?.name || 'nothing'
  if (depth < minDepth) return no(`ground here is too thin to dig a shelter in (${stop || `only ${depth} deep`})`, { clear, depth })
  const done = (source: SealSource, lid: string | null, craft = 0, extraS = 0): SealRead =>
    ({ ok: true, source, clear, depth, digS: digS + extraS + 0.5, lid, snowballs: craft, why: `dig ${depth} down${clear ? ` (clearing the snow first)` : ''} and seal with ${lid ?? 'a carried block'}` })
  if (kit.blocks > 0) return done('carried', null)
  if (drops.length) return done('floor', drops[0]!)
  if (kit.snowballs + snowballs >= SNOWBALLS_PER_BLOCK) return done('snowballs', 'snow_block', SNOWBALLS_PER_BLOCK, 1)
  const snowy = clear > 0 || dug.some(n => /snow/.test(n))
  const hint = snowy && !has(kit.tools, 'shovel') ? ' (snow dug by hand drops nothing; a shovel would give snowballs)'
    : dug.some(n => STONES.test(n)) && !has(kit.tools, 'pickaxe') ? ' (stone needs a pickaxe)'
      : dug.some(n => /ice$/.test(n)) ? ' (ice drops nothing)' : ''
  return no(`no block to seal a shelter with and the ground here (${ground}) won't give me one${hint}`, { clear, depth })
}

/** Horizontal offsets out to `max` blocks, nearest first (the spot search around the bot). Pure. */
export function sealSpotOffsets (max = 8): [number, number][] {
  const out: [number, number][] = []
  for (let dx = -max; dx <= max; dx++) for (let dz = -max; dz <= max; dz++) if ((dx || dz) && dx * dx + dz * dz <= max * max) out.push([dx, dz])
  return out.sort((a, b) => (a[0] ** 2 + a[1] ** 2) - (b[0] ** 2 + b[1] ** 2))
}

// ------------------------------------------------------------------ a sealed pit, broken into

/**
 * The cells that keep a sealed pit shut, as offsets from the feet: the four sides at the feet and
 * at the head, and the lid two above the head (the bunker's cover). Pure.
 */
export const PIT_WALLS: readonly { dx: number, dy: number, dz: number, what: string }[] = [
  ...[0, 1].flatMap(dy => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ dx: dx!, dy, dz: dz!, what: dy ? 'a wall at my head' : 'a wall at my feet' }))),
  { dx: 0, dy: 2, dz: 0, what: 'the lid' }
]

/**
 * What is open in a sealed pit (solid per PIT_WALLS cell, in order), or null when it is still shut.
 * Seen live (Pax, 2026-12-07): the owner dug into the pit, the bunker kept waiting "sealed", the
 * defend reflex stood aside for the shelter, and a zombie killed it in diamond armour. Pure.
 */
export function pitBreach (solid: readonly boolean[]): { open: number[], why: string } | null {
  const open = PIT_WALLS.map((_, i) => i).filter(i => solid[i] === false)
  if (!open.length) return null
  const whats = [...new Set(open.map(i => PIT_WALLS[i]!.what))]
  return { open, why: `${whats.join(' and ')} ${open.length === 1 ? 'is' : 'are'} open` }
}
