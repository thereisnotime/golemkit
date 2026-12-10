// The requirements planner: "missing X" becomes a plan to get X, not a refusal.
//
// Live failures on 29 Nov 2026 were all one kind: hours waiting with "no weapon, no food to take
// along" while never crafting a sword, no wood because the one tree picked was unreachable, a bed
// never made for want of wool, starving with nothing around. Each had its own gate and its own
// patch (trip remedies, wool and string fallbacks, wood helpers per behaviour). This planner is the
// one answer: a requirement graph built from the game's recipes (tag ingredients such as "any
// planks" as alternatives, mixedRecipe.ts) plus the ways to get an item in the world (mine a block
// with a tool tier, kill a mob, shear, fish, farm, smelt with fuel, take it from its own chests,
// trade), each costed from a world snapshot (what is in sight and reachable, places it remembers
// with animals or ripe crops, chests, time of day, danger, how long it has been starving). Given a goal it expands what is missing recursively (cycles cut, alternatives ranked by
// cost) into ordered steps and says why each is there, or says clearly what can't be had.
//
// Pure: no mineflayer. The knowledge comes from a registry object (bot.registry or minecraft-data
// in the tests, knowledgeFrom); the Minecraft side (requirements.ts) builds the world snapshot and
// runs the steps through existing actions. Unit tested in test/require-plan.test.ts.

// ------------------------------------------------------------------ knowledge

/** One ingredient slot group: `count` items, any mix of `alts` (a tag such as planks). */
export interface Ingredient { alts: readonly string[], count: number }
export interface Recipe { result: string, count: number, ingredients: readonly Ingredient[], table: boolean }

/** A way to get an item in the world (besides crafting and chests). */
export type Source =
  | { kind: 'mine', block: string, yield: number, tools: readonly string[] | null }
  | { kind: 'kill', mob: string, yield: number }
  | { kind: 'shear', mob: string, yield: number, tools: readonly string[] }
  | { kind: 'fish', yield: number, tools: readonly string[] }
  | { kind: 'smelt', input: readonly string[] }
  | { kind: 'farm', crop: string, seed: string, yield: number }

export interface Knowledge {
  recipes (item: string): readonly Recipe[]
  sources (item: string): readonly Source[]
  /** Food points of an item, 0 for non-food and food that hurts. */
  foodPoints (item: string): number
  /** Every food worth planning for. */
  foods (): readonly string[]
  hostile (mob: string): boolean
}

/** What knowledgeFrom reads from a registry (bot.registry, or minecraft-data). */
export interface RegistryLike {
  items: ArrayLike<{ name: string } | undefined> | Record<number, { name: string } | undefined>
  itemsByName: Record<string, { id: number } | undefined>
  blocksByName: Record<string, { harvestTools?: Record<string, boolean> } | undefined>
  recipes: Record<string, readonly RawRecipe[]>
  blockLoot?: Record<string, { drops: readonly RawDrop[] } | undefined>
  entityLoot?: Record<string, { drops: readonly RawDrop[] } | undefined>
  foodsByName?: Record<string, { foodPoints?: number } | undefined>
  entitiesByName?: Record<string, { type?: string } | undefined>
}
type RawCell = number | null | { id: number } | undefined
interface RawRecipe { inShape?: RawCell[][] | null, ingredients?: RawCell[] | null, result: { id: number, count?: number } }
interface RawDrop { item: string, dropChance?: number, stackSizeRange?: (number | null)[], silkTouch?: boolean, noSilkTouch?: boolean, blockAge?: number }

/** Food that hurts or is not worth carrying. */
export const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit', 'enchanted_golden_apple', 'golden_apple', 'golden_carrot'])

/** Smelting (minecraft-data has no furnace recipes): output -> inputs. */
export const SMELT: Record<string, readonly string[]> = {
  iron_ingot: ['raw_iron', 'iron_ore', 'deepslate_iron_ore'],
  gold_ingot: ['raw_gold', 'gold_ore', 'deepslate_gold_ore'],
  copper_ingot: ['raw_copper', 'copper_ore', 'deepslate_copper_ore'],
  cooked_beef: ['beef'],
  cooked_porkchop: ['porkchop'],
  cooked_mutton: ['mutton'],
  cooked_chicken: ['chicken'],
  cooked_rabbit: ['rabbit'],
  cooked_cod: ['cod'],
  cooked_salmon: ['salmon'],
  baked_potato: ['potato'],
  dried_kelp: ['kelp'],
  glass: ['sand', 'red_sand'],
  stone: ['cobblestone'],
  smooth_stone: ['stone'],
  brick: ['clay_ball']
}

const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry']
/** Logs that burn into charcoal and make planks. */
export const LOGS: readonly string[] = WOODS.map(w => `${w}_log`)
export const PLANKS: readonly string[] = [...WOODS, 'bamboo', 'crimson', 'warped'].map(w => `${w}_planks`)

/** A drop rate that low is no way to get an item (apples from leaves). */
const MIN_YIELD = 0.05

function addTo<T> (m: Map<string, T[]>, k: string, v: T): void {
  const l = m.get(k)
  if (l) l.push(v); else m.set(k, [v])
}

/**
 * The planner's knowledge from a registry: crafting recipes grouped by shape with per-slot
 * alternatives (the variants minecraft-data lists per member of a tag), block and mob drops, the
 * smelting table, shearing, fishing and farming. Pure.
 */
export function knowledgeFrom (reg: RegistryLike): Knowledge {
  const items = reg.items as Record<number, { name: string } | undefined>
  const name = (c: RawCell): string | null => {
    const id = c == null ? -1 : typeof c === 'number' ? c : c.id
    return id < 0 ? null : items[id]?.name ?? null
  }
  const recipes = new Map<string, Recipe[]>()
  for (const [rid, variants] of Object.entries(reg.recipes ?? {})) {
    const result = items[Number(rid)]?.name
    if (!result) continue
    const groups = new Map<string, RawRecipe[]>()
    for (const v of variants) {
      const grid = (v.inShape ?? []).map(row => row.map(c => (name(c) ? '#' : '.')).join('')).join('/')
      addTo(groups, `${v.result.count ?? 1}:${grid}:${(v.ingredients ?? []).length}`, v)
    }
    for (const group of groups.values()) {
      const first = group[0]!
      const flat = (v: RawRecipe) => [...(v.inShape ?? []).flat(), ...(v.ingredients ?? [])]
      const n = flat(first).length
      const slots: string[][] = []
      for (let i = 0; i < n; i++) {
        const alts = new Set<string>()
        for (const v of group) { const x = name(flat(v)[i]); if (x) alts.add(x) }
        if (alts.size) slots.push([...alts])
      }
      const merged = new Map<string, Ingredient>()
      for (const alts of slots) {
        const k = [...alts].sort().join(',')
        const m = merged.get(k)
        merged.set(k, { alts, count: (m?.count ?? 0) + 1 })
      }
      const rows = first.inShape?.length ?? 0
      const cols = Math.max(0, ...(first.inShape ?? []).map(r => r.length))
      const table = rows > 2 || cols > 2 || (first.ingredients?.length ?? 0) > 4
      addTo(recipes, result, { result, count: first.result.count ?? 1, ingredients: [...merged.values()], table })
    }
  }
  const sources = new Map<string, Source[]>()
  const tools = (block: string): string[] | null => {
    const h = reg.blocksByName[block]?.harvestTools
    if (!h) return null
    const t = Object.keys(h).map(id => items[Number(id)]?.name).filter((x): x is string => !!x)
    return t.length ? t.sort((a, b) => toolRank(a) - toolRank(b)) : null
  }
  const avg = (d: RawDrop) => { const [lo = 1, hi] = d.stackSizeRange ?? [1, 1]; return ((lo ?? 1) + (hi ?? lo ?? 1)) / 2 }
  for (const [block, loot] of Object.entries(reg.blockLoot ?? {})) {
    for (const d of loot?.drops ?? []) {
      if (d.silkTouch) continue
      // the data splits silk touch and not 50/50, and gives crops' ripe drops a chance: both are certain
      const chance = d.noSilkTouch || d.blockAge !== undefined ? 1 : (d.dropChance ?? 1)
      const y = chance * avg(d)
      if (y < MIN_YIELD) continue
      addTo(sources, d.item, { kind: 'mine', block, yield: y, tools: tools(block) })
    }
  }
  // grass has no loot table in the data: seeds about 1 in 8
  addTo(sources, 'wheat_seeds', { kind: 'mine', block: 'short_grass', yield: 0.125, tools: null })
  addTo(sources, 'wheat_seeds', { kind: 'mine', block: 'tall_grass', yield: 0.25, tools: null })
  for (const [mob, loot] of Object.entries(reg.entityLoot ?? {})) {
    for (const d of loot?.drops ?? []) {
      const y = (d.dropChance ?? 1) * avg(d)
      if (y >= MIN_YIELD) addTo(sources, d.item, { kind: 'kill', mob, yield: y })
    }
  }
  // wool is by colour, not in the loot data: a white sheep drops 1 when killed, 1 to 3 when sheared
  addTo(sources, 'white_wool', { kind: 'shear', mob: 'sheep', yield: 2, tools: ['shears'] })
  addTo(sources, 'white_wool', { kind: 'kill', mob: 'sheep', yield: 1 })
  addTo(sources, 'cod', { kind: 'fish', yield: 0.6, tools: ['fishing_rod'] })
  addTo(sources, 'salmon', { kind: 'fish', yield: 0.25, tools: ['fishing_rod'] })
  for (const [crop, seed] of [['wheat', 'wheat_seeds'], ['carrot', 'carrot'], ['potato', 'potato'], ['beetroot', 'beetroot_seeds']] as const) {
    addTo(sources, crop, { kind: 'farm', crop, seed, yield: 1 })
  }
  for (const [out, input] of Object.entries(SMELT)) addTo(sources, out, { kind: 'smelt', input })
  const foods = Object.entries(reg.foodsByName ?? {})
    .filter(([n, f]) => !BAD_FOOD.has(n) && (f?.foodPoints ?? 0) >= 1)
    .map(([n]) => n)
  return {
    recipes: item => recipes.get(item) ?? [],
    sources: item => sources.get(item) ?? [],
    foodPoints: item => BAD_FOOD.has(item) ? 0 : Math.max(0, reg.foodsByName?.[item]?.foodPoints ?? 0),
    foods: () => foods,
    hostile: mob => reg.entitiesByName?.[mob]?.type === 'hostile'
  }
}

const kbCache = new WeakMap<object, Knowledge>()
/** knowledgeFrom, built once per registry. */
export function knowledgeFor (reg: RegistryLike): Knowledge {
  let k = kbCache.get(reg)
  if (!k) { k = knowledgeFrom(reg); kbCache.set(reg, k) }
  return k
}

// ------------------------------------------------------------------ tools and goals

/** Tool tiers, cheapest first (golden mines like wood and wears out fast: last). */
export const TOOL_TIERS = ['wooden', 'stone', 'iron', 'diamond', 'netherite'] as const
export type ToolTierName = typeof TOOL_TIERS[number]
export type ToolKindName = 'pickaxe' | 'axe' | 'shovel' | 'sword' | 'hoe'

function toolRank (item: string): number {
  const t = item.split('_')[0] ?? ''
  const i = (TOOL_TIERS as readonly string[]).indexOf(t)
  return i < 0 ? (t === 'golden' ? 10 : 20) : i
}

/** Tools of a kind at `tier` or better, cheapest first. */
export function toolsOf (kind: ToolKindName, tier: ToolTierName = 'wooden'): string[] {
  return TOOL_TIERS.slice(TOOL_TIERS.indexOf(tier)).map(t => `${t}_${kind}`)
}

/** "a" or "an" before a word. */
export const article = (w: string) => /^[aeiou]/.test(w) ? 'an' : 'a'

const COLOURS = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray', 'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black']
export const BEDS: readonly string[] = COLOURS.map(c => `${c}_bed`)
const ARMOUR_SLOTS = ['helmet', 'chestplate', 'leggings', 'boots'] as const

/** What a goal asks for: some of an item, some of any of a set, or food points carried. */
export type Need =
  | { item: string, count?: number }
  | { anyOf: readonly string[], count?: number, label?: string }
  | { food: number }

export interface Goal { name: string, needs: readonly Need[] }

export interface GoalOptions {
  /** Food points to carry for the food goal. Default 20 (a full bar). */
  foodPoints?: number
  /** Blocks to keep for a quick shelter. Default 16. */
  shelterBlocks?: number
}

/**
 * The goal library. Survival basics: weapon, food, bed, pickaxe, shelter (blocks to wall in),
 * shovel (on snowy ground, terrainGoals);
 * tool tiers: stone_tools, iron_pickaxe, iron_tools, diamond_tools, bucket; gear: shield,
 * iron_armour. `<tier>_<kind>` (stone_sword) means that tier or better; any other item name is
 * that item. Null for nothing known.
 */
export function goalNamed (name: string, o: GoalOptions = {}): Goal | null {
  const tool = (kind: ToolKindName, tier: ToolTierName): Need => ({ anyOf: toolsOf(kind, tier), label: `${article(tier)} ${tier} ${kind} or better` })
  switch (name) {
    case 'weapon': return { name, needs: [{ anyOf: [...toolsOf('sword'), ...toolsOf('axe')], label: 'a weapon' }] }
    case 'food': return { name, needs: [{ food: o.foodPoints ?? 20 }] }
    case 'bed': return { name, needs: [{ anyOf: BEDS, label: 'a bed' }] }
    case 'pickaxe': return { name, needs: [tool('pickaxe', 'wooden')] }
    case 'shovel': return { name, needs: [tool('shovel', 'wooden')] }
    case 'shelter': return { name, needs: [{ anyOf: ['cobblestone', 'cobbled_deepslate', 'dirt', ...PLANKS], count: o.shelterBlocks ?? 16, label: 'blocks for a shelter' }] }
    case 'stone_tools': return { name, needs: [tool('pickaxe', 'stone'), tool('sword', 'stone'), tool('axe', 'stone')] }
    case 'iron_pickaxe': return { name, needs: [tool('pickaxe', 'iron')] }
    case 'iron_tools': return { name, needs: [tool('sword', 'iron'), tool('axe', 'iron'), tool('shovel', 'iron')] }
    case 'diamond_tools': return { name, needs: [tool('pickaxe', 'diamond'), tool('sword', 'diamond'), tool('axe', 'diamond')] }
    case 'bucket': return { name, needs: [{ anyOf: ['bucket', 'water_bucket', 'lava_bucket', 'powder_snow_bucket'], label: 'a bucket' }] }
    case 'shield': return { name, needs: [{ item: 'shield' }] }
    case 'iron_armour': return { name, needs: ARMOUR_SLOTS.map(s => ({ anyOf: ['iron', 'diamond', 'netherite'].map(t => `${t}_${s}`), label: `an iron ${s} or better` })) }
  }
  const m = /^(wooden|stone|iron|diamond|netherite)_(pickaxe|axe|shovel|sword|hoe)$/.exec(name)
  if (m) return { name, needs: [tool(m[2] as ToolKindName, m[1] as ToolTierName)] }
  return /^[a-z0-9_]+$/.test(name) ? { name, needs: [{ item: name }] } : null
}

/** The default goal list, in priority order: survival basics, then tool tiers, then gear. */
export const DEFAULT_GOALS: readonly string[] = ['weapon', 'food', 'bed', 'pickaxe', 'shelter', 'stone_tools', 'iron_pickaxe', 'shield', 'iron_armour', 'iron_tools']
/**
 * The goal list for the ground it is on: on snowy ground a shovel joins the survival basics right
 * after the shelter blocks (snow dug by hand drops nothing; with a shovel it is fast and drops
 * snowballs, four make a snow block to seal a dug shelter with: sealPlan.ts). Lists without
 * 'shelter' (a single goal, a tool tier run) are left as they are. Pure.
 */
export function terrainGoals (list: readonly string[], w: Pick<ReqWorld, 'snowy'>): string[] {
  if (!w.snowy || list.includes('shovel') || !list.includes('shelter')) return [...list]
  const at = list.indexOf('shelter') + 1
  return [...list.slice(0, at), 'shovel', ...list.slice(at)]
}

/** Which band a goal is in (the driver scores by band). */
export function goalBand (name: string): 'survival' | 'tools' | 'gear' {
  if (['weapon', 'food', 'bed', 'pickaxe', 'shelter', 'shovel'].includes(name)) return 'survival'
  if (['shield', 'iron_armour'].includes(name)) return 'gear'
  return 'tools'
}

/** Food points carried. */
export function foodHeld (inv: Record<string, number>, kb: Pick<Knowledge, 'foodPoints'>): number {
  return Object.entries(inv).reduce((n, [k, v]) => n + kb.foodPoints(k) * Math.max(0, v), 0)
}

function needLeft (need: Need, inv: Record<string, number>, kb: Pick<Knowledge, 'foodPoints'>): number {
  if ('food' in need) return Math.max(0, need.food - foodHeld(inv, kb))
  const alts = 'item' in need ? [need.item] : need.anyOf
  return Math.max(0, (need.count ?? 1) - alts.reduce((n, a) => n + Math.max(0, inv[a] ?? 0), 0))
}

export function goalMet (goal: Goal, inv: Record<string, number>, kb: Pick<Knowledge, 'foodPoints'>): boolean {
  return goal.needs.every(n => needLeft(n, inv, kb) <= 0)
}

// ------------------------------------------------------------------ the world

export interface Pos { x: number, y: number, z: number }
/** The nearest sighting of a block or mob. Unreachable ones (a tree up a cliff, ore in a cave it may not enter) don't count. */
export interface Sighting { dist: number, reachable?: boolean, count?: number, at?: Pos, id?: number }
export interface ReqChest { at?: Pos, dist: number, contents: Record<string, number> }
export type ReqCan = 'dig' | 'craft' | 'smelt' | 'hunt' | 'fight' | 'shear' | 'fish' | 'farm' | 'harvest' | 'withdraw' | 'search' | 'prospect' | 'trade'

export interface ReqWorld {
  inv: Record<string, number>
  /** Its own chests, with what it last saw inside. */
  chests?: readonly ReqChest[]
  blocks?: Readonly<Record<string, Sighting>>
  mobs?: Readonly<Record<string, Sighting>>
  /** Stations within reach (no need to make one). */
  stations?: { crafting_table?: boolean, furnace?: boolean }
  /** Open water for fishing and a farm. */
  water?: Sighting | null
  night?: boolean
  /** 0..1: hostiles about; walking costs more. */
  danger?: number
  /** What it can do; anything left out counts as yes. */
  can?: Partial<Record<ReqCan, boolean>>
  trades?: readonly { give: { item: string, count: number }, get: { item: string, count: number }, dist: number }[]
  /** Sources that failed lately and are skipped: `block:oak_log`, `mob:cow`, `fish`, `farm`. */
  avoid?: readonly string[]
  /** Places away from here where animals or ripe crops are known (remembered food spots, its farms, configured food places). */
  places?: readonly ReqPlace[]
  /** Snowy ground around it (snow layers, snow blocks, powder snow): a shovel is a survival item (terrainGoals). */
  snowy?: boolean
  /** Starving at home with no food to plan for this many minutes; whether starting over somewhere else can be carried out. */
  starving?: { minutes: number, canRelocate: boolean }
}

/** A known place with a mob (cow, sheep...) or ripe crops (wheat, carrot, potato, beetroot: the item), and how far. */
export interface ReqPlace { kind: 'mob' | 'crops', name: string, dist: number, at: Pos, label?: string }

/**
 * Starving at a poor home: after `widenAfter` minutes food searches go out to `wideRadius` and at
 * night too; after `relocateAfter` minutes with no food plan at all it starts over somewhere else.
 */
export interface StarveRules { widenAfter: number, relocateAfter: number, wideRadius: number }
export const STARVE_RULES: StarveRules = { widenAfter: 8, relocateAfter: 30, wideRadius: 1000 }

/** How long it has been starving at home with nothing to plan (keep_fed keeps it). */
export interface StarveClock { since?: number, relocatedAt?: number }

/**
 * The starving clock: runs while it is starving (`starving`: food low enough) at home with no food
 * plan, stops as soon as it isn't (it ate, left home, or a plan came up). relocatedAt is kept. Pure.
 */
export function starveClock (st: StarveClock, f: { now: number, starving: boolean, atHome: boolean, planned: boolean }): StarveClock {
  if (f.starving && f.atHome && !f.planned) return st.since !== undefined ? st : { ...st, since: f.now }
  return st.since === undefined ? st : { ...(st.relocatedAt !== undefined ? { relocatedAt: st.relocatedAt } : {}) }
}

/** Seconds to find something not in sight, by search key; a key not listed can't be searched for. */
export const SEARCH_COST: Readonly<Record<string, number>> = {
  logs: 120,
  stone: 30,
  dirt: 20,
  short_grass: 90,
  tall_grass: 150,
  sand: 240,
  gravel: 240,
  clay: 400,
  'ore:coal': 300,
  'ore:copper': 400,
  'ore:iron': 500,
  'ore:gold': 1200,
  'ore:redstone': 1200,
  'ore:lapis': 1500,
  'ore:diamond': 2400,
  cow: 240,
  pig: 240,
  sheep: 240,
  chicken: 240,
  rabbit: 400
}

/** The search key of a block or mob: any wood is "logs", stone and deepslate dig down, ores need prospecting. */
export function searchKey (name: string): string {
  if (/^(?!stripped_)[a-z_]+_(log|stem)$/.test(name)) return 'logs'
  if (name === 'deepslate') return 'stone'
  if (name === 'grass_block') return 'dirt'
  const ore = /^(?:deepslate_)?([a-z]+)_ore$/.exec(name)
  if (ore) return `ore:${ore[1]}`
  return name
}

export interface PlanOptions {
  /** Most node expansions in one plan (the graph is wide: 12 kinds of planks). Default 40000. */
  budget?: number
  /** Look for things out of sight at night too. Default false (stone and ores underground excepted). */
  searchAtNight?: boolean
  /** Search costs by key (SEARCH_COST overrides; a value < 0 forbids it). */
  searchCost?: Readonly<Record<string, number>>
  /** Seconds a farm takes to grow. Default 1500. */
  farmSeconds?: number
  /** How far a search for animals goes, blocks. Default 160. */
  searchRadius?: number
  /** Starving at home (world.starving): widen the food search, then start over. Default STARVE_RULES. */
  starve?: StarveRules
  /** Held items kept for more important goals (reservedFor): not spent on this one. */
  reserved?: Readonly<Record<string, number>>
}

const SEARCH_RADIUS = 160

// ------------------------------------------------------------------ steps

export type ReqStep =
  | { do: 'withdraw', item: string, count: number, chest: number, at?: Pos, why: string }
  | { do: 'craft', item: string, count: number, why: string }
  | { do: 'smelt', item: string, input: string, count: number, fuel: string, why: string }
  | { do: 'mine', block: string, item: string, count: number, blocks: number, search?: true, at?: Pos, why: string }
  | { do: 'hunt', mob: string, item: string, count: number, kills: number, search?: true, radius?: number, night?: true, id?: number, at?: Pos, place?: string, hostile?: true, why: string }
  | { do: 'shear', mob: string, item: string, count: number, sheep: number, search?: true, radius?: number, night?: true, at?: Pos, place?: string, why: string }
  | { do: 'fish', item: string, count: number, why: string }
  | { do: 'farm', crop: string, seed: string, item: string, count: number, at?: Pos, place?: string, why: string }
  | { do: 'trade', give: string, giveCount: number, item: string, count: number, why: string }
  | { do: 'relocate', why: string }

export interface ReqPlan {
  goal: string
  /** Already met: nothing to do. */
  done: boolean
  /** A plan was found (done counts). */
  ok: boolean
  steps: ReqStep[]
  /** Estimated seconds. */
  cost: number
  /** Why it can't be done, when not ok. */
  missing: string[]
  text: string
  /** What the plan takes from what is held (the planks for the table and the bed). */
  uses?: Record<string, number>
}

const n_ = (s: string) => s.replace(/_/g, ' ')

/** "chop 3 oak log", "craft 4 stick", ... */
export function describeStep (s: ReqStep): string {
  switch (s.do) {
    case 'withdraw': return `take ${s.count} ${n_(s.item)} from my chest`
    case 'craft': return `craft ${s.count} ${n_(s.item)}`
    case 'smelt': return `smelt ${s.count} ${n_(s.input)} into ${n_(s.item)} (${n_(s.fuel)} as fuel)`
    case 'mine': return `${s.search ? 'find and ' : ''}${/_(log|stem)$/.test(s.block) ? 'chop' : 'mine'} ${s.blocks} ${n_(s.block)}${s.block !== s.item ? ` for ${s.count} ${n_(s.item)}` : ''}`
    case 'hunt': return `${s.search ? 'find and ' : s.place ? `go to ${s.place} and ` : ''}kill ${s.kills} ${n_(s.mob)} for ${s.count} ${n_(s.item)}`
    case 'shear': return `${s.search ? 'find and ' : s.place ? `go to ${s.place} and ` : ''}shear ${s.sheep} ${n_(s.mob)} for ${s.count} ${n_(s.item)}`
    case 'fish': return `fish for ${s.count} ${n_(s.item)}`
    case 'farm': return s.place ? `harvest ${s.count} ${n_(s.crop)} at ${s.place}` : `farm ${s.count} ${n_(s.crop)} from ${n_(s.seed)}`
    case 'trade': return `trade ${s.giveCount} ${n_(s.give)} for ${s.count} ${n_(s.item)}`
    case 'relocate': return 'start over somewhere with food'
  }
}

// ------------------------------------------------------------------ planning

/** Costs, in seconds. */
const STEP = 3
const CRAFT_RUN = 1.5
const SMELT_ITEM = 10
const DIG = 2
const KILL = 12
const SHEAR = 4
const CATCH = 20
/** A held item used up costs a little, so a plan uses coal (1 per 8) before planks (6 per 8). */
const HELD_USE = 0.05
const MAX_DEPTH = 14
const SPEED = 3

interface St { inv: Record<string, number>, chests: Record<string, number>[], steps: ReqStep[], cost: number }
interface Fail { fail: string, over?: true }
type R = St | Fail
const isFail = (r: R): r is Fail => 'fail' in r
const OVER: Fail = { fail: 'too costly', over: true }
const clone = (s: St): St => ({ inv: { ...s.inv }, chests: s.chests.map(c => ({ ...c })), steps: [...s.steps], cost: s.cost })

interface Ctx { kb: Knowledge, w: ReqWorld, o: PlanOptions, evals: number }

const can = (c: Ctx, k: ReqCan) => c.w.can?.[k] !== false
const walk = (c: Ctx, dist: number) => dist / SPEED * (1 + 2 * Math.min(1, Math.max(0, c.w.danger ?? 0))) * (c.w.night ? 1.5 : 1)
const label = (alts: readonly string[]) => alts.length === 1 ? n_(alts[0]!) : `any ${commonTail(alts)}`
function commonTail (alts: readonly string[]): string {
  const t = alts[0]!.split('_').pop() ?? ''
  return alts.every(a => a.endsWith(`_${t}`) || a === t) ? n_(t) : alts.slice(0, 3).map(n_).join(' / ')
}

function searchCost (c: Ctx, key: string): number | null {
  const v = c.o.searchCost?.[key] ?? SEARCH_COST[key]
  return v === undefined || v < 0 ? null : v
}

/** How likely an item is cheap, for trying alternatives in a good order (the cut-off then prunes the rest). */
function hint (c: Ctx, st: St, item: string): number {
  if ((st.inv[item] ?? 0) > 0 || st.chests.some(ch => (ch[item] ?? 0) > 0)) return 0
  const seen = (s: Source) => (s.kind === 'mine' && c.w.blocks?.[s.block]?.reachable !== false && !!c.w.blocks?.[s.block]) ||
    ((s.kind === 'kill' || s.kind === 'shear') && !!c.w.mobs?.[s.mob])
  if (c.kb.sources(item).some(seen)) return 1
  if (c.kb.recipes(item).some(r => r.ingredients.every(i => i.alts.some(a => (st.inv[a] ?? 0) > 0)))) return 1
  return 2
}

/**
 * Makes sure `count` of any of `alts` are there: used up (consume) or just held (keep: tools,
 * stations, seeds). What is held counts first, any mix of the alternatives; the rest comes from
 * the cheapest single alternative. `pick` gets the alternative used most.
 */
function obtain (c: Ctx, st: St, alts: readonly string[], count: number, keep: boolean, stack: readonly string[], why: string, limit: number, pick?: { item?: string }): R {
  if (count <= 0) return st
  const have = (a: string) => Math.max(0, st.inv[a] ?? 0)
  let left = count
  if (keep) {
    const h = alts.reduce((n, a) => n + have(a), 0)
    if (h >= count) { if (pick) pick.item = alts.find(a => have(a) > 0); return st }
    left = count - h
  } else {
    let most = 0
    for (const a of [...alts].sort((x, y) => have(y) - have(x))) {
      const t = Math.min(have(a), left)
      if (t <= 0) continue
      st.inv[a] = have(a) - t
      st.cost += t * HELD_USE
      left -= t
      if (pick && t > most) { most = t; pick.item = a }
      if (!left) return st
    }
  }
  const cands = alts.filter(a => !stack.includes(a))
  if (!cands.length) return { fail: `${label(alts)} would need itself` }
  // likeliest first; among equals the common kind (oak) first, so a failure names that one
  const common = (a: string) => a.startsWith('oak_') || a.startsWith('cobblestone') ? 0 : 1
  const ordered = cands.length > 1 ? [...cands].sort((a, b) => hint(c, st, a) - hint(c, st, b) || common(a) - common(b)) : cands
  let best: St | null = null
  let bestItem = ''
  const whys: string[] = []
  for (const a of ordered) {
    const lim = best ? Math.min(limit, best.cost) : limit
    const r = obtainOne(c, ordered.length > 1 ? clone(st) : st, a, left, stack, why, lim)
    if (isFail(r)) { if (!r.over) whys.push(r.fail); continue }
    if (!keep) r.inv[a] = (r.inv[a] ?? 0) - left
    if (!best || r.cost < best.cost) { best = r; bestItem = a }
  }
  // the first alternative tried is the one that looked likeliest (or the cheapest tier): its reason says the most
  if (!best) return whys.length ? { fail: whys[0]! } : OVER
  if (pick && !pick.item) pick.item = bestItem
  return best
}

/** Puts `n` more of `item` into the simulated inventory, the cheapest way. */
function obtainOne (c: Ctx, st: St, item: string, n: number, stack: readonly string[], why: string, limit: number): R {
  if (++c.evals > (c.o.budget ?? 40_000)) return OVER
  if (st.cost > limit) return OVER
  if (stack.length >= MAX_DEPTH) return { fail: `${n_(item)}: too many steps deep` }
  const here = [...stack, item]
  const forWhat = why ? `${n_(item)} for ${why}` : n_(item)
  // its own chests first: nearly free
  if (can(c, 'withdraw')) {
    const order = (c.w.chests ?? []).map((ch, i) => ({ ch, i })).sort((a, b) => a.ch.dist - b.ch.dist)
    for (const { ch, i } of order) {
      const t = Math.min(st.chests[i]?.[item] ?? 0, n)
      if (t <= 0) continue
      st.chests[i]![item] = (st.chests[i]![item] ?? 0) - t
      st.inv[item] = (st.inv[item] ?? 0) + t
      st.cost += STEP + walk(c, ch.dist)
      st.steps.push({ do: 'withdraw', item, count: t, chest: i, ...(ch.at ? { at: ch.at } : {}), why: forWhat })
      n -= t
      if (n <= 0) return st
    }
  }
  // the usual ways first (smelting, mining natural blocks): a failure reports those, not iron golems
  const methods: ((s: St, lim: number) => R)[] = []
  const sources = c.kb.sources(item)
  const natural = (b: string) => !!c.w.blocks?.[b] || searchCost(c, searchKey(b)) !== null
  const usual = sources.filter(x => x.kind === 'smelt' || (x.kind === 'mine' && natural(x.block)))
  // then animals, fish and farms, then crafting, then the rest (blocks nobody finds lying about, golems)
  const living = sources.filter(x => x.kind === 'shear' || x.kind === 'fish' || x.kind === 'farm' || (x.kind === 'kill' && !c.kb.hostile(x.mob)))
  for (const src of [...usual, ...living]) methods.push((s, lim) => viaSource(c, s, src, item, n, here, forWhat, lim))
  if (can(c, 'craft')) {
    for (const r of c.kb.recipes(item)) {
      // a recipe that uses what is being made up the chain is a loop (ingot -> block -> ingot, dyeing a bed)
      if (r.ingredients.some(i => i.alts.some(a => here.includes(a)))) continue
      methods.push((s, lim) => viaRecipe(c, s, r, n, here, forWhat, lim))
    }
  }
  for (const src of sources) if (!usual.includes(src) && !living.includes(src)) methods.push((s, lim) => viaSource(c, s, src, item, n, here, forWhat, lim))
  for (const t of c.w.trades ?? []) {
    if (t.get.item !== item || !can(c, 'trade') || here.includes(t.give.item)) continue
    methods.push((s, lim) => {
      const runs = Math.ceil(n / t.get.count)
      const r = obtain(c, s, [t.give.item], t.give.count * runs, false, here, forWhat, lim)
      if (isFail(r)) return r
      r.cost += STEP + walk(c, t.dist) + 5 * runs
      r.inv[item] = (r.inv[item] ?? 0) + runs * t.get.count
      r.steps.push({ do: 'trade', give: t.give.item, giveCount: t.give.count * runs, item, count: runs * t.get.count, why: forWhat })
      return r
    })
  }
  if (!methods.length) return { fail: `no way to get ${n_(item)}` }
  let best: St | null = null
  const whys: string[] = []
  for (const m of methods) {
    const lim = best ? Math.min(limit, best.cost) : limit
    const r = m(methods.length > 1 ? clone(st) : st, lim)
    if (isFail(r)) { if (!r.over) whys.push(r.fail); continue }
    if (!best || r.cost < best.cost) best = r
  }
  if (best) return best
  return whys.length ? { fail: whys[0]! } : OVER
}

function viaRecipe (c: Ctx, st: St, r: Recipe, n: number, stack: readonly string[], why: string, limit: number): R {
  const runs = Math.ceil(n / r.count)
  let s: R = st
  for (const ing of r.ingredients) {
    s = obtain(c, s, ing.alts, ing.count * runs, false, stack, why, limit)
    if (isFail(s)) return s
  }
  // the table after the ingredients, the way a player does it (it is kept)
  if (r.table && !c.w.stations?.crafting_table) {
    s = obtain(c, s, ['crafting_table'], 1, true, stack, why, limit)
    if (isFail(s)) return s
  }
  s.inv[r.result] = (s.inv[r.result] ?? 0) + runs * r.count
  s.cost += STEP + CRAFT_RUN * runs
  s.steps.push({ do: 'craft', item: r.result, count: runs * r.count, why })
  return s.cost > limit ? OVER : s
}

/** A known place with `name` (mob or crops), nearest first; places further than the snapshot's radius are trips, by day only. */
function knownPlace (c: Ctx, kind: ReqPlace['kind'], name: string): ReqPlace | null {
  const far = (p: ReqPlace) => c.w.night && !c.o.searchAtNight && p.dist > 64
  const avoided = (p: ReqPlace) => (c.w.avoid ?? []).includes(`place:${placeLabel(p)}`)
  return (c.w.places ?? []).filter(p => p.kind === kind && p.name === name && !far(p) && !avoided(p)).sort((a, b) => a.dist - b.dist)[0] ?? null
}

/** Where to find a block or mob: in sight and reachable, else a place it knows, else a search when that is allowed. */
function locate (c: Ctx, name: string, sight: Sighting | undefined, what: string): { search: boolean, cost: number, sight?: Sighting, place?: ReqPlace } | Fail {
  if (sight && sight.reachable !== false) return { search: false, cost: walk(c, sight.dist), sight }
  const place = knownPlace(c, 'mob', name)
  if (place) return { search: false, cost: STEP + walk(c, place.dist), place }
  const key = searchKey(name)
  const cost = searchCost(c, key)
  const none = sight ? `the ${n_(name)} I saw is out of reach` : `no ${n_(name)} in sight`
  if (cost === null) return { fail: `${what}: ${none}` }
  if (!can(c, 'search')) return { fail: `${what}: ${none}, and searching is off` }
  if (key.startsWith('ore:') && !can(c, 'prospect')) return { fail: `${what}: ${none}, and I'm not ready to mine for it` }
  const underground = key === 'stone' || key.startsWith('ore:')
  if (c.w.night && !c.o.searchAtNight && !(underground && key === 'stone')) return { fail: `${what}: ${none}, and I don't go looking at night` }
  return { search: true, cost: cost * (1 + Math.min(1, Math.max(0, c.w.danger ?? 0))) }
}

function viaSource (c: Ctx, st: St, src: Source, item: string, n: number, stack: readonly string[], why: string, limit: number): R {
  const avoided = (k: string) => (c.w.avoid ?? []).includes(k)
  let s: R = st
  switch (src.kind) {
    case 'smelt': {
      if (!can(c, 'smelt')) return { fail: `${why}: smelting is off` }
      const pick: { item?: string } = {}
      s = obtain(c, s, src.input.filter(i => !stack.includes(i)), n, false, stack, why, limit, pick)
      if (isFail(s)) return s
      if (!c.w.stations?.furnace) { s = obtain(c, s, ['furnace'], 1, true, stack, why, limit); if (isFail(s)) return s }
      const fuel = smeltFuel(c, s, n, stack, why, limit)
      if ('fail' in fuel) return fuel
      s = fuel.st
      s.inv[item] = (s.inv[item] ?? 0) + n
      s.cost += STEP + SMELT_ITEM * n
      s.steps.push({ do: 'smelt', item, input: pick.item ?? src.input[0]!, count: n, fuel: fuel.fuel, why })
      return s.cost > limit ? OVER : s
    }
    case 'mine': {
      if (!can(c, 'dig')) return { fail: `${why}: digging is off` }
      if (avoided(`block:${src.block}`)) return { fail: `${why}: ${n_(src.block)} failed lately` }
      const at = locate(c, src.block, c.w.blocks?.[src.block], why)
      if ('fail' in at) return at
      const blocks = Math.ceil(n / src.yield)
      if (src.tools) { s = obtain(c, s, src.tools, 1, true, stack, `mining ${n_(src.block)}`, limit); if (isFail(s)) return s }
      s.cost += STEP + at.cost + DIG * blocks
      s.inv[item] = (s.inv[item] ?? 0) + n
      s.steps.push({ do: 'mine', block: src.block, item, count: n, blocks, ...(at.search ? { search: true as const } : {}), ...(at.sight?.at ? { at: at.sight.at } : {}), why })
      return s.cost > limit ? OVER : s
    }
    case 'kill': {
      const hostile = c.kb.hostile(src.mob)
      if (hostile ? !can(c, 'fight') : !can(c, 'hunt')) return { fail: `${why}: ${hostile ? 'fighting' : 'hunting'} is off` }
      if (avoided(`mob:${src.mob}`)) return { fail: `${why}: ${n_(src.mob)} failed lately` }
      const sight = c.w.mobs?.[src.mob]
      // hostile mobs are fought when they come, never looked for
      if (hostile && (!sight || sight.reachable === false)) return { fail: `${why}: no ${n_(src.mob)} about` }
      const at = locate(c, src.mob, sight, why)
      if ('fail' in at) return at
      const kills = Math.ceil(n / src.yield)
      s.cost += STEP + at.cost + KILL * kills * (hostile ? 3 : 1)
      s.inv[item] = (s.inv[item] ?? 0) + n
      s.steps.push({ do: 'hunt', mob: src.mob, item, count: n, kills, ...(at.search ? searchFields(c) : {}), ...(at.sight?.id !== undefined ? { id: at.sight.id } : {}), ...placeFields(at.place), ...(hostile ? { hostile: true as const } : {}), why })
      return s.cost > limit ? OVER : s
    }
    case 'shear': {
      if (!can(c, 'shear')) return { fail: `${why}: shearing is off` }
      if (avoided(`shear:${src.mob}`)) return { fail: `${why}: shearing failed lately` }
      const at = locate(c, src.mob, c.w.mobs?.[src.mob], why)
      if ('fail' in at) return at
      s = obtain(c, s, src.tools, 1, true, stack, `shearing ${n_(src.mob)}`, limit)
      if (isFail(s)) return s
      const sheep = Math.ceil(n / src.yield)
      s.cost += STEP + at.cost + SHEAR * sheep
      s.inv[item] = (s.inv[item] ?? 0) + n
      s.steps.push({ do: 'shear', mob: src.mob, item, count: n, sheep, ...(at.search ? searchFields(c) : {}), ...placeFields(at.place), why })
      return s.cost > limit ? OVER : s
    }
    case 'fish': {
      if (!can(c, 'fish')) return { fail: `${why}: fishing is off` }
      if (avoided('fish')) return { fail: `${why}: fishing failed lately` }
      const w = c.w.water
      if (!w || w.reachable === false) return { fail: `${why}: no open water to fish in` }
      s = obtain(c, s, src.tools, 1, true, stack, 'fishing', limit)
      if (isFail(s)) return s
      s.cost += STEP + walk(c, w.dist) + CATCH * Math.ceil(n / src.yield)
      s.inv[item] = (s.inv[item] ?? 0) + n
      s.steps.push({ do: 'fish', item, count: n, why })
      return s.cost > limit ? OVER : s
    }
    case 'farm': {
      // ripe crops it knows of (its farm, a village, a configured food place): harvest them, no growing to wait for
      const ripe = can(c, 'dig') && can(c, 'harvest') ? knownPlace(c, 'crops', src.crop) : null
      if (ripe) {
        s.cost += STEP + walk(c, ripe.dist) + 3 * n
        s.inv[item] = (s.inv[item] ?? 0) + n
        s.steps.push({ do: 'farm', crop: src.crop, seed: src.seed, item, count: n, ...placeFields(ripe), why })
        return s.cost > limit ? OVER : s
      }
      if (!can(c, 'farm') || !can(c, 'dig')) return { fail: `${why}: farming is off` }
      if (avoided('farm')) return { fail: `${why}: the farm failed lately` }
      if (!c.w.water || c.w.water.reachable === false) return { fail: `${why}: no water for a farm` }
      // seeds are planted and come back; a hoe tills
      s = obtain(c, s, [src.seed], Math.min(n, 9), true, stack, `a ${n_(src.crop)} farm`, limit)
      if (isFail(s)) return s
      s = obtain(c, s, toolsOf('hoe'), 1, true, stack, `a ${n_(src.crop)} farm`, limit)
      if (isFail(s)) return s
      s.cost += STEP + (c.o.farmSeconds ?? 1500) + 3 * n
      s.inv[item] = (s.inv[item] ?? 0) + n
      s.steps.push({ do: 'farm', crop: src.crop, seed: src.seed, item, count: n, why })
      return s.cost > limit ? OVER : s
    }
  }
}

/** A search step's radius and night flag when they differ from the usual (160 blocks, by day). */
function searchFields (c: Ctx): { search: true, radius?: number, night?: true } {
  const r = c.o.searchRadius ?? SEARCH_RADIUS
  return { search: true, ...(r !== SEARCH_RADIUS ? { radius: r } : {}), ...(c.w.night && c.o.searchAtNight ? { night: true as const } : {}) }
}

/** A place's name in steps and the avoid list (`place:<label>`). */
export const placeLabel = (p: ReqPlace) => p.label ?? `the ${n_(p.name)} at ${Math.round(p.at.x)} ${Math.round(p.at.z)}`

function placeFields (p: ReqPlace | undefined | null): { at?: Pos, place?: string } {
  return p ? { at: p.at, place: placeLabel(p) } : {}
}

/** Fuel for `n` smelts: coal or charcoal (8 each), else planks or logs (1.5 each), the cheapest. */
function smeltFuel (c: Ctx, st: St, n: number, stack: readonly string[], why: string, limit: number): { st: St, fuel: string } | Fail {
  const options: [readonly string[], number][] = [[['coal', 'charcoal'], Math.ceil(n / 8)], [PLANKS, Math.ceil(n / 1.5)], [LOGS, Math.ceil(n / 1.5)]]
  let best: { st: St, fuel: string } | null = null
  const whys: string[] = []
  for (const [alts, count] of options) {
    const pick: { item?: string } = {}
    const r = obtain(c, clone(st), alts.filter(a => !stack.includes(a)), count, false, stack, `fuel for ${why}`, best ? Math.min(limit, best.st.cost) : limit, pick)
    if (isFail(r)) { if (!r.over) whys.push(r.fail); continue }
    if (!best || r.cost < best.st.cost) best = { st: r, fuel: pick.item ?? alts[0]! }
  }
  return best ?? (whys.length ? { fail: `fuel: ${whys[0]}` } : OVER)
}

const GATHER = new Set<ReqStep['do']>(['withdraw', 'mine', 'hunt', 'shear', 'fish'])

/**
 * Gathering what is in sight before going to look for what isn't: a search step moves after the
 * gathering steps right behind it (they don't depend on it; crafts stay where they are). Seen in
 * the scenarios: the bed plan scouted 128 blocks for sheep with the birch trees it also needed
 * right below it, and night fell before it came back. Pure.
 */
export function certainFirst (steps: readonly ReqStep[]): ReqStep[] {
  const out = [...steps]
  const searching = (s: ReqStep) => 'search' in s && !!s.search
  for (let pass = 0; pass < out.length; pass++) {
    let moved = false
    for (let i = 0; i + 1 < out.length; i++) {
      const a = out[i]!; const b = out[i + 1]!
      if (searching(a) && GATHER.has(a.do) && GATHER.has(b.do) && !searching(b)) { out[i] = b; out[i + 1] = a; moved = true }
    }
    if (!moved) break
  }
  return out
}

/** Joins a step into an earlier one of the same kind where that is safe (gathering the same thing). */
function mergeSteps (steps: readonly ReqStep[]): ReqStep[] {
  const out: ReqStep[] = []
  const key = (s: ReqStep): string | null => {
    switch (s.do) {
      case 'withdraw': return `w:${s.chest}:${s.item}`
      case 'mine': return `m:${s.block}:${s.item}`
      case 'hunt': return `h:${s.mob}:${s.item}`
      case 'shear': return `s:${s.mob}`
      case 'fish': return `f:${s.item}`
      default: return null
    }
  }
  for (const s of steps) {
    const k = key(s)
    const prev = out[out.length - 1]
    // an earlier gathering step for the same thing already had what it needed (its tool): fold this one in
    const into = k ? out.find(o => key(o) === k) : prev && prev.do === 'craft' && s.do === 'craft' && prev.item === s.item ? prev : undefined
    if (!into) { out.push({ ...s }); continue }
    const t = into as { count: number, blocks?: number, kills?: number, sheep?: number }
    const u = s as { count: number, blocks?: number, kills?: number, sheep?: number }
    t.count += u.count
    if (t.blocks !== undefined) t.blocks += u.blocks ?? 0
    if (t.kills !== undefined) t.kills += u.kills ?? 0
    if (t.sheep !== undefined) t.sheep += u.sheep ?? 0
  }
  return out
}

/**
 * Plans a goal: what to do, in order, to meet every need from the world as it is. Needs are
 * planned one after the other on one simulated inventory, so a shared ingredient (the sticks for a
 * pickaxe and a sword) is counted once. Pure.
 */
export function planRequirements (goal: Goal, w: ReqWorld, kb: Knowledge, o: PlanOptions = {}): ReqPlan {
  const c: Ctx = { kb, w, o, evals: 0 }
  if (goalMet(goal, w.inv, kb)) return { goal: goal.name, done: true, ok: true, steps: [], cost: 0, missing: [], text: `${goal.name}: done` }
  const start: Record<string, number> = { ...w.inv }
  for (const [k, n] of Object.entries(o.reserved ?? {})) if (start[k] !== undefined) start[k] = Math.max(0, start[k]! - n)
  let st: R = { inv: { ...start }, chests: (w.chests ?? []).map(ch => ({ ...ch.contents })), steps: [], cost: 0 }
  const missing: string[] = []
  for (const need of goal.needs) {
    if (isFail(st)) break
    const left = needLeft(need, st.inv, kb)
    if (left <= 0) continue
    let r: R
    if ('food' in need) r = planFoodStarving(c, st, left, goal.name)
    else {
      const alts = 'item' in need ? [need.item] : need.anyOf
      const what = 'label' in need && need.label ? need.label : label(alts)
      r = obtain(c, clone(st), alts, left, true, [], goal.name === what ? '' : goal.name, Infinity)
      if (isFail(r)) r = { fail: r.over ? `${what}: too many possibilities to work out` : `${what}: ${r.fail}` }
    }
    if (isFail(r)) { missing.push(r.fail); continue }
    st = r
  }
  if (missing.length || isFail(st)) {
    return { goal: goal.name, done: false, ok: false, steps: [], cost: Infinity, missing, text: `${goal.name}: can't: ${missing.join('; ')}` }
  }
  const steps = certainFirst(mergeSteps(st.steps))
  // not met, yet nothing to do: say so as a "can't" instead of an ok plan with no first step
  // (meet_needs read steps[0] of one and crashed, 2026-12-10)
  if (!steps.length) {
    const why = 'the plan came out empty although the goal is not met'
    return { goal: goal.name, done: false, ok: false, steps: [], cost: Infinity, missing: [why], text: `${goal.name}: can't: ${why}` }
  }
  const uses: Record<string, number> = {}
  for (const [k, n] of Object.entries(start)) { const d = n - (st.inv[k] ?? 0); if (d > 0) uses[k] = d }
  return { goal: goal.name, done: false, ok: true, steps, cost: Math.round(st.cost), missing: [], text: `${goal.name}: ${steps.map(describeStep).join(', then ')}`, uses }
}

const needNames = (g: Goal): string[] => g.needs.flatMap(n => 'item' in n ? [n.item] : 'anyOf' in n ? [...n.anyOf] : ['food'])

/** Two goals that one item can meet (a pickaxe and a wooden pickaxe, a weapon and a stone sword). Pure. */
export function goalsOverlap (a: Goal, b: Goal): boolean {
  const names = new Set(needNames(a))
  return needNames(b).some(n => names.has(n))
}

/**
 * What the more important goals will take from what is held, so a lesser goal doesn't spend it:
 * Pax had planks for a bed (sheep around) and keep_tools_upgraded made them into sticks. Each of
 * `higher` that isn't met, can be had and doesn't overlap a goal in `mine` (a pickaxe goal doesn't
 * hold back the planks of a wooden pickaxe) reserves what its plan uses, in order. Pure.
 */
export function reservedFor (higher: readonly Goal[], mine: readonly Goal[], w: ReqWorld, kb: Knowledge, o: PlanOptions = {}): Record<string, number> {
  const out: Record<string, number> = { ...(o.reserved ?? {}) }
  for (const g of higher) {
    if (mine.some(m => goalsOverlap(g, m))) continue
    const p = planRequirements(g, w, kb, { ...o, reserved: out, budget: Math.min(o.budget ?? SIDE_BUDGET, SIDE_BUDGET) })
    if (!p.ok || p.done) continue
    for (const [k, n] of Object.entries(p.uses ?? {})) out[k] = (out[k] ?? 0) + n
  }
  return out
}

/**
 * Food, with the starving rules (world.starving, options.starve): starving at home long enough, the
 * search goes wider and at night too; longer still with no food to plan, it starts over somewhere
 * else (when that can be carried out).
 */
function planFoodStarving (c: Ctx, st: St, points: number, why: string): R {
  const m = c.w.starving?.minutes ?? 0
  const rules = c.o.starve ?? STARVE_RULES
  const wide = m >= rules.widenAfter
  const cw: Ctx = wide ? { ...c, o: { ...c.o, searchAtNight: true, searchRadius: Math.max(c.o.searchRadius ?? SEARCH_RADIUS, rules.wideRadius) } } : c
  const r = planFood(cw, st, points, why)
  if (!isFail(r) || !c.w.starving?.canRelocate || m < rules.relocateAfter) return r
  const out = clone(st)
  out.cost += 600
  out.steps.push({ do: 'relocate', why: `starving at home for ${Math.round(m)} minutes and ${r.fail}` })
  return out
}

const STAPLES = ['cooked_beef', 'cooked_porkchop', 'bread', 'cooked_mutton', 'cooked_chicken', 'baked_potato', 'cooked_cod', 'cooked_salmon', 'beef', 'porkchop', 'mutton', 'chicken', 'apple', 'carrot', 'potato']

/** Food points: the food that gets them cheapest (cooked beef from cows in sight, bread from a farm, fish). */
function planFood (c: Ctx, st: St, points: number, why: string): R {
  let best: St | null = null
  const whys: string[] = []
  // likeliest first, staples before fancy dishes (so a failure names cooked beef, not rabbit stew)
  const staple = (f: string) => { const i = STAPLES.indexOf(f); return i < 0 ? STAPLES.length : i }
  const foods = [...c.kb.foods()].sort((a, b) => hint(c, st, a) - hint(c, st, b) || staple(a) - staple(b) || c.kb.foodPoints(b) - c.kb.foodPoints(a))
  for (const f of foods) {
    const pts = c.kb.foodPoints(f)
    if (pts <= 0) continue
    // more of it on top of what is held (held food is already counted in `points`)
    const r = obtain(c, clone(st), [f], (st.inv[f] ?? 0) + Math.ceil(points / pts), true, [], why, best ? best.cost : Infinity)
    if (isFail(r)) { if (!r.over) whys.push(r.fail); continue }
    if (!best || r.cost < best.cost) best = r
  }
  if (best) return best
  const reasons = [...new Set(whys)].slice(0, 3)
  return { fail: `${points} food points: ${reasons.length ? reasons.join('; ') : 'no food to be had'}` }
}

export interface NextRequirement {
  /** The goal worked on, its plan; null when every goal is met or none can be planned. */
  goal: string | null
  plan: ReqPlan | null
  /** Goals passed over: met, or not possible now (with why). */
  skipped: { goal: string, why: string }[]
}

/** Later goals looked at past a search, and the node budget for those and for reservations. */
const LOOK_PAST = 3
const SIDE_BUDGET = 6000

/** A step that goes looking for something out of sight (a trip, a scout). Pure. */
export const isSearch = (s: ReqStep | undefined): boolean => !!s && 'search' in s && !!s.search

/**
 * The first goal in the list that is not met and can be planned. A goal that can't be had right
 * now doesn't block the ones after it (no sheep for a bed: the pickaxe is still worth making).
 * And what is at hand comes before a search: when that goal's next step is to go looking for
 * something (sheep 128 blocks out), a later goal whose next step is right here (the trees for a
 * pickaxe) and that doesn't spend what the first one needs goes first. Pure.
 */
export function nextRequirement (goals: readonly (string | Goal)[], w: ReqWorld, kb: Knowledge, o: PlanOptions & GoalOptions = {}): NextRequirement {
  const skipped: { goal: string, why: string }[] = []
  let first: { goal: string, plan: ReqPlan } | null = null
  let looked = 0
  for (const g of goals) {
    const goal = typeof g === 'string' ? goalNamed(g, o) : g
    const name = typeof g === 'string' ? g : g.name
    if (!goal) { skipped.push({ goal: name, why: 'unknown goal' }); continue }
    if (first) {
      // looking past a search for something at hand (a few goals, on a smaller budget: it runs
      // every time the planner does), holding back what the first goal needs
      if (++looked > LOOK_PAST) break
      const reserved = { ...(o.reserved ?? {}) }
      for (const [k, n] of Object.entries(first.plan.uses ?? {})) reserved[k] = (reserved[k] ?? 0) + n
      const plan = planRequirements(goal, w, kb, { ...o, reserved, budget: Math.min(o.budget ?? SIDE_BUDGET, SIDE_BUDGET) })
      if (plan.ok && !plan.done && !isSearch(plan.steps[0])) return { goal: name, plan, skipped }
      continue
    }
    const plan = planRequirements(goal, w, kb, o)
    if (plan.done) continue
    if (!plan.ok) { skipped.push({ goal: name, why: plan.missing.join('; ') }); continue }
    if (!isSearch(plan.steps[0])) return { goal: name, plan, skipped }
    first = { goal: name, plan }
  }
  return first ? { ...first, skipped } : { goal: null, plan: null, skipped }
}

const CRAFT_ONLY: ReqWorld['can'] = { dig: false, smelt: false, hunt: false, fight: false, shear: false, fish: false, farm: false, harvest: false, withdraw: false, search: false, trade: false, prospect: false }

/**
 * The crafts that make `count` more of `item` from what is held alone (logs -> planks -> sticks ->
 * the pickaxe), in order, the last one making the item; null when the inventory can't. Pax had
 * logs and failed a chest for want of planks. Pure.
 */
export function craftChain (kb: Knowledge, inv: Record<string, number>, item: string, count: number): ReqStep[] | null {
  const want = (inv[item] ?? 0) + count
  const plan = planRequirements({ name: item, needs: [{ item, count: want }] }, { inv, can: CRAFT_ONLY, stations: { crafting_table: true } }, kb, { budget: 5000 })
  return plan.ok ? plan.steps : null
}
