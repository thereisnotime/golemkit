// A parametric fortress: a walled home a bot can build in survival and live in. Pure: the design
// (generateFortress), the proof that it keeps mobs out (validateFortress), the blueprint base
// projects build from it (fortressBlueprint), the bill of materials, the site choice
// (fortressSiteVerdict, scoutTargets, floorLevel) and the run's state machine (fortressStep).
// skills/fortress.ts reads the world into these and drives them; base projects (projects.ts) do
// the building stage by stage. docs/guide/fortress.md, tests: test/fortress-plan.test.ts.
//
// The design, seen from above (gate side south as drawn; the base can face any way):
//
//   LLLLLLLLLLLLLLLLLLLLLLLLL   L  lip: one block out from the top course, all round, corners too
//   L#######################L   #  wall, `wallHeight` or more above the ground outside
//   L#hhhhhhh   fffffffffff#L   h  house: walls, flat roof, door to the yard; bed, chests,
//   L#h.....h   f.........f#L        crafting table, furnace inside, a light
//   L#h.....h   f.........f#L   f  fence round the farm plot (an open gap on its yard side)
//   L#h.....D   f....w....f#L   w  the plot's water (poured by the plot farm), every farmland
//   L#hhhhhhh   f.........f#L        cell within 4 of it
//   L#          fffff fffff#L   *  lights: standing torches where the computed cover needs them
//   L#     *         *     #L        (yard, wall top, roof), so no block inside reaches light 0
//   L#                     #L
//   L##########D############L   D  gate: a door in the wall, the lip runs over it
//   LLLLLLLLLLLLLLLLLLLLLLLLL
//
// The gate on Hard (gateKind): zombies, husks and vindicators break wooden doors there, so it is an
// iron door with a lever on the wall face next to it on each side (v; mobs can't use levers, a
// pressure plate outside would let a zombie in, an arrow presses a wooden button). Until it has the
// iron door a wooden one stands in, so the walls never wait for iron; the stage gate_upgrade swaps it.
//
//        #v#   inside, the lever at head height on the wall beside the door
//        #D#   the iron door (walls: any door; gate_upgrade: iron only)
//        #v#   outside, the same on the outer face
//
// The lip, in cross-section (outside on the left): a spider climbs the outer face and meets the
// underside of the lip; it can't climb round an overhang, so it never reaches the top.
//
//        L#        <- top course (y = top): wall and lip, a torch stands on the wall
//         #
//         #           inside
//         #  ......  yard floor (y = 0, the bot walks at y = 1)
//       ggF        <- foundation goes down to the ground under every wall column (no gaps)
//
// Everything is in a local frame: x east, z south, y relative to the yard floor (0 is the block
// the yard stands on). The terrain comes in as ground offsets per column (the top solid block's y
// in that frame); dips under the walls get foundation, dips in the yard get filled, bumps in the
// yard are dug away, and the top course is high enough above the highest ground outside.

import { toggleSettings } from '../core/toggles.ts'
import type { Blueprint, Cell, Role, BlockState } from './blueprint.ts'
import { siteVerdict, type SiteFacts, type StartOverSettings, type SiteVerdict, START_OVER_DEFAULTS } from './startOverPlan.ts'

// ------------------------------------------------------------------ settings

/** settings.fortress. Type, range and description of every key live in the fortress.* toggles (core/toggles.ts). */
export interface FortressSettings {
  /** Choose a site and build a fortress there on its own (remembered: once per run id). */
  go: boolean
  /** With go: a run id; a new id starts one more fortress run even after one finished. */
  run: string
  /** Inside of the walls, blocks along x (west-east) and z (north-south). */
  width: number
  depth: number
  /** The top course stands at least this high above the ground outside. */
  wallHeight: number
  /** Planks may stand in for stone in the walls when it has no stone at all. */
  planks: boolean
  /** Farm plot side (odd, 3 to 9; 0 = no farm). */
  farmSize: number
  /** House inside, blocks (0 = no house). */
  houseWidth: number
  houseDepth: number
  /** An animal pen (fenced, with a fence gate), side inside the fence (0 = none). */
  penSize: number
  /** Lights: torch (light 14) or lantern (15). */
  light: 'torch' | 'lantern'
  /** The gate: auto (iron on Hard, or whenever it has an iron door or the iron to spare; wood otherwise), wood or iron. */
  gate: 'auto' | 'wood' | 'iron'
  /** Site: ground within the footprint may differ by at most this many blocks from the floor level. */
  maxStep: number
  /** Site: earthwork (blocks dug or filled under the yard) per footprint cell that still counts as flat. */
  maxEarthwork: number
  /** Site: distance band from world spawn, blocks (outside spawn protection, a short walk after a death until the bed is down). */
  spawnMin: number
  spawnMax: number
  /** Scouting: rings round world spawn, or round where the run starts (no usable spawn, a test). */
  scoutFrom: 'spawn' | 'here'
  /** Scouting: ring radii and bearings per ring. */
  rings: number[]
  bearings: number
  /** Looks before it settles for the best place seen. */
  maxLooks: number
  /** Whisper the owners the site and the milestones. */
  tell: boolean
  /** Progress whispers at most this often, minutes (milestones always). */
  tellMinutes: number
}

export const FORTRESS_DEFAULTS: FortressSettings = {
  go: false,
  run: '',
  width: 21,
  depth: 21,
  wallHeight: 4,
  planks: true,
  farmSize: 9,
  houseWidth: 5,
  houseDepth: 4,
  penSize: 0,
  light: 'torch',
  gate: 'auto',
  maxStep: 3,
  maxEarthwork: 0.6,
  spawnMin: 60,
  spawnMax: 200,
  scoutFrom: 'spawn',
  rings: [90, 130, 170],
  bearings: 8,
  maxLooks: 12,
  tell: true,
  tellMinutes: 20
}

/** settings.fortress over the defaults, per key; sizes made odd where they must be. Pure. */
export function fortressSettings (raw: unknown): FortressSettings {
  const s = toggleSettings('fortress', raw, FORTRESS_DEFAULTS)
  s.farmSize = s.farmSize > 0 ? Math.max(3, s.farmSize % 2 ? s.farmSize : s.farmSize - 1) : 0
  s.spawnMax = Math.max(s.spawnMin + 16, s.spawnMax)
  return s
}

/** The template name base projects use for the generated fortress (settings projects.template). */
export const FORTRESS_TEMPLATE = 'keep'

// ------------------------------------------------------------------ blocks

const STONE = 'cobblestone|mossy_cobblestone|cobbled_deepslate|stone|stone_bricks|mossy_stone_bricks|cracked_stone_bricks|andesite|polished_andesite|diorite|polished_diorite|granite|polished_granite|deepslate_bricks|deepslate_tiles|polished_deepslate|tuff|tuff_bricks|blackstone|polished_blackstone|polished_blackstone_bricks|smooth_stone|bricks'
/** Wood planks (the lever's wall may be planks where the walls are). */
const PLANKS = 'oak_planks|spruce_planks|birch_planks|jungle_planks|acacia_planks|dark_oak_planks|mangrove_planks|cherry_planks|pale_oak_planks|bamboo_planks|crimson_planks|warped_planks'

/**
 * Carries redstone power to the door: a full, opaque block (the stone family, bricks, planks).
 * Not glass, leaves, slabs, stairs, walls, ice, glowstone or the other see-through or partial
 * blocks a lever on them wouldn't power the door through. Pure.
 */
export function conductive (name: string): boolean {
  if (/glass|leaves|slab|stairs|_wall$|fence|pane|carpet|ice$|^snow|glowstone|sea_lantern|redstone_block|observer|piston|tnt|slime|honey|scaffolding|farmland|dirt_path|soul_sand|mud$|chest|barrel|shulker|hopper|door|lantern|torch|lever|button|plate|sign|banner|_bed$|spawner|beacon/.test(name)) return false
  return new RegExp(`^(${STONE}|${PLANKS})$`).test(name)
}

/** Every item a role takes (its default, the alternatives of its accept pattern, its fallbacks) carries power. Pure. */
export function roleConductive (r: Pick<Role, 'default' | 'accept' | 'fallback'>): boolean {
  const alts = (r.accept ?? `^${r.default}$`).replace(/^\^\(?/, '').replace(/\)?\$$/, '').split('|')
  const fbs = (r.fallback ?? []).map(f => typeof f === 'string' ? f : f.item)
  return [r.default, ...alts, ...fbs].every(conductive)
}

const GROUND = 'grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|moss_block|mud|farmland|dirt_path|sand|red_sand|gravel|clay|snow_block|stone|deepslate|andesite|diorite|granite|tuff|calcite|cobblestone|cobbled_deepslate'

/** The roles of the generated blueprint. */
export function fortressRoles (s: Pick<FortressSettings, 'planks' | 'light'>, gate: GateKind = 'wood'): Record<string, Role> {
  const role = (r: Partial<Role> & { default: string }): Role => ({ kind: 'block', optional: false, material: false, wood: false, gather: true, ...r })
  const planks = s.planks ? { fallback: ['oak_planks'] } : {}
  return {
    foundation: role({ default: 'cobblestone', accept: `^(${STONE})$` }),
    wall: role({ default: 'cobblestone', accept: `^(${STONE})$`, material: true, ...planks }),
    lip: role({ default: 'cobblestone', accept: `^(${STONE})$`, ...planks }),
    // any door closes the wall (a wooden one stands in for iron until it has one: gate_upgrade swaps it)
    door: role({ default: 'oak_door', accept: '_door$', kind: 'door', wood: true }),
    ...(gate === 'iron'
      ? {
          lever: role({ default: 'lever', accept: '^lever$', kind: 'attachment' }),
          // the two wall blocks the levers hang on carry the power to the door: conductive blocks only
          lever_wall: role({ default: 'cobblestone', accept: `^(${STONE}|${PLANKS})$` })
        }
      : {}),
    floor: role({ default: 'dirt', accept: `^(${GROUND})$` }),
    fill: role({ default: 'dirt', accept: `^(${GROUND}|${STONE})$` }),
    light: role({ default: s.light, accept: s.light === 'lantern' ? '^lantern$|^(wall_)?torch$' : '^(wall_)?torch$|^lantern$', kind: 'attachment' }),
    fence: role({ default: 'oak_fence', accept: '_fence$', wood: true }),
    pen_gate: role({ default: 'oak_fence_gate', accept: '_fence_gate$', wood: true }),
    house: role({ default: 'oak_planks', accept: `^([a-z_]+_planks|${STONE}|[a-z_]+_log)$`, wood: true }),
    roof: role({ default: 'cobblestone', accept: `^(${STONE}|[a-z_]+_planks)$` }),
    house_door: role({ default: 'oak_door', accept: '_door$', kind: 'door', wood: true }),
    bed: role({ default: 'white_bed', accept: '_bed$', kind: 'furnish', optional: true, gather: false }),
    chest: role({ default: 'chest', accept: '^(chest|trapped_chest|barrel)$', kind: 'furnish' }),
    table: role({ default: 'crafting_table', kind: 'furnish' }),
    furnace: role({ default: 'furnace', accept: '^(furnace|smoker|blast_furnace)$', kind: 'furnish' })
  }
}

/** Blocks light doesn't pass (full blocks). Doors, fences, beds, chests and lights let it through. */
const OPAQUE = new Set(['foundation', 'wall', 'lever_wall', 'lip', 'floor', 'fill', 'house', 'roof', 'table', 'furnace'])
/**
 * What the wall ring may be made of: full blocks and the shut gate. Not a fence or a fence gate
 * (spiders climb them, and nothing that isn't a full block carries the lip), not a chest or a bed.
 */
const BARRIER = new Set([...OPAQUE, 'door'])
/** Fences and the pen gate: inside only (the farm, the pen), never in the perimeter. */
const FENCES = new Set(['fence', 'pen_gate'])

// ------------------------------------------------------------------ the gate

export type GateKind = 'wood' | 'iron'
export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard'

/** The game's difficulty from what the client reports (a name, or 0 to 3); null when unknown. Pure. */
export function difficultyOf (raw: unknown): Difficulty | null {
  const names: Difficulty[] = ['peaceful', 'easy', 'normal', 'hard']
  if (typeof raw === 'number') return names[raw] ?? null
  if (typeof raw === 'string') { const n = raw.toLowerCase().replace(/^minecraft:/, ''); return (names as string[]).includes(n) ? n as Difficulty : null }
  return null
}

/** Mobs that break wooden doors do it on Hard only (zombies, husks, zombie villagers, vindicators). */
export const doorBreakers = (d: Difficulty | null) => d === 'hard'

export interface GateHave {
  /** Iron doors it carries or keeps in its chests. */
  ironDoors: number
  ironIngots: number
  /** It has an iron pickaxe or better (else 3 ingots are kept for one). */
  ironPickaxe: boolean
}

/**
 * The gate to build: fortress.gate wood or iron as set; auto: iron on Hard (or when the difficulty
 * is unknown), and on any difficulty when it has an iron door or the 6 ingots to spare; wood
 * otherwise. Once iron, it stays iron (`current`). Pure.
 */
export function gateKind (setting: FortressSettings['gate'], difficulty: Difficulty | null, have: GateHave, current?: GateKind | null): { kind: GateKind, why: string } {
  if (setting === 'wood') return { kind: 'wood', why: 'fortress.gate is wood' }
  if (setting === 'iron') return { kind: 'iron', why: 'fortress.gate is iron' }
  if (current === 'iron') return { kind: 'iron', why: 'the gate is iron already' }
  if (difficulty === null) return { kind: 'iron', why: 'difficulty unknown: iron, in case it is Hard' }
  if (doorBreakers(difficulty)) return { kind: 'iron', why: 'Hard: zombies break wooden doors' }
  if (have.ironDoors > 0) return { kind: 'iron', why: 'it has an iron door' }
  const spare = have.ironIngots - (have.ironPickaxe ? 0 : 3)
  if (spare >= 6) return { kind: 'iron', why: `${have.ironIngots} iron ingots, 6 to spare for an iron door` }
  return { kind: 'wood', why: `${difficulty}: nothing breaks a wooden door` }
}

/** What the gate takes beyond the wall: the door and, for iron, the two levers, and what they are made of. Pure. */
export function gateBill (kind: GateKind): { items: Record<string, number>, raw: Record<string, number> } {
  return kind === 'iron'
    ? { items: { iron_door: 1, lever: 2 }, raw: { iron_ingot: 6, stick: 2, cobblestone: 2 } }
    : { items: { oak_door: 1 }, raw: { oak_planks: 2 } }
}

// ------------------------------------------------------------------ the design

export interface XZ { x: number, z: number }
export interface P3 { x: number, y: number, z: number }

export interface MCell { role: string, state?: BlockState, passive?: boolean, glyph?: string }

/** Ground offset of the top solid block per local column (null: unknown, taken as level). */
export type GroundAt = (x: number, z: number) => number | null

export interface FortressModel {
  /** Footprint, the lip ring included. */
  w: number
  d: number
  /** The top course's y. */
  top: number
  /** Lowest y with a cell. */
  minY: number
  cells: Map<string, MCell>
  ground: (x: number, z: number) => number
  /** Wall ring column of the gate, the cell in front of it outside and the first one inside; its kind and (iron) levers. */
  gate: { at: XZ, outside: XZ, inside: XZ, kind: GateKind, levers: P3[] }
  /** The farm plot (the plot farm tills it and pours the water) and its water cells. */
  plot: { x0: number, z0: number, size: number } | null
  water: XZ[]
  /** House outer box (its walls included) and the roof's y. */
  house: { x0: number, z0: number, x1: number, z1: number, roofY: number } | null
  pen: { x0: number, z0: number, x1: number, z1: number } | null
  lights: P3[]
  settings: FortressSettings
}

const k3 = (x: number, y: number, z: number) => `${x},${y},${z}`
const k2 = (x: number, z: number) => `${x},${z}`

/** Ring index of a column: 0 the lip ring, 1 the wall ring, 2+ inside. */
function ringOf (m: Pick<FortressModel, 'w' | 'd'>, x: number, z: number): number {
  return Math.min(x, z, m.w - 1 - x, m.d - 1 - z)
}

/** Light a source gives (torch 14, lantern 15). */
export const lightLevel = (light: FortressSettings['light']) => light === 'lantern' ? 15 : 14

/**
 * The fortress for these settings on this ground. Pure. Gate on the south side (local frame);
 * fortressBlueprint turns it to face any way.
 */
export function generateFortress (settings: Partial<FortressSettings> = {}, groundAt: GroundAt = () => 0, gateIn?: GateKind | null): FortressModel {
  const s = { ...FORTRESS_DEFAULTS, ...settings }
  const iw = Math.max(9, s.width)
  const id = Math.max(9, s.depth)
  const w = iw + 4
  const d = id + 4
  const ground = (x: number, z: number) => { const g = groundAt(x, z); return g === null || !Number.isFinite(g) ? 0 : Math.round(g) }
  const cells = new Map<string, MCell>()
  const put = (x: number, y: number, z: number, c: MCell) => { cells.set(k3(x, y, z), c) }
  const ringCols: XZ[] = []
  for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) if (ringOf({ w, d }, x, z) <= 1) ringCols.push({ x, z })
  // the top course: wallHeight above the highest ground under the walls and the lip, never below the yard's
  const top = s.wallHeight + Math.max(0, ...ringCols.map(c => ground(c.x, c.z)))
  const gx = Math.floor(w / 2)
  // auto with nothing decided yet: iron (the wooden stand-in keeps the walls from waiting for it)
  const kind: GateKind = gateIn ?? (s.gate === 'wood' ? 'wood' : 'iron')
  const gate = { at: { x: gx, z: d - 2 }, outside: { x: gx, z: d - 1 }, inside: { x: gx, z: d - 3 }, kind, levers: [] as P3[] }

  for (let x = 0; x < w; x++) {
    for (let z = 0; z < d; z++) {
      const ring = ringOf({ w, d }, x, z)
      const g = ground(x, z)
      if (ring === 1) {
        // the wall: foundation from the ground up to the yard floor, then the wall to the top course
        for (let y = Math.min(g, 0); y <= 0; y++) put(x, y, z, { role: 'foundation', glyph: 'c' })
        for (let y = 1; y <= top; y++) put(x, y, z, { role: 'wall', glyph: '#' })
      } else if (ring === 0) {
        put(x, top, z, { role: 'lip', glyph: 'L' })
      } else {
        // the yard: flat at y = 0, dips filled, bumps dug away
        for (let y = g + 1; y < 0; y++) put(x, y, z, { role: 'fill', glyph: 'u' })
        put(x, 0, z, { role: 'floor', glyph: '=' })
        for (let y = 1; y <= g; y++) put(x, y, z, { role: 'air' })
      }
    }
  }
  // the gate: a door in the wall, a step outside with room to stand, the lip stays over it
  put(gate.at.x, 1, gate.at.z, { role: 'door', state: { facing: 'north', hinge: 'left', half: 'lower' }, glyph: 'D' })
  put(gate.at.x, 2, gate.at.z, { role: 'door', state: { facing: 'north', hinge: 'left', half: 'upper' }, passive: true, glyph: 'D' })
  const og = ground(gate.outside.x, gate.outside.z)
  for (let y = Math.min(og, 0); y <= 0; y++) put(gate.outside.x, y, gate.outside.z, { role: 'foundation', glyph: 'c' })
  for (let y = 1; y <= Math.max(2, og); y++) if (y < top) put(gate.outside.x, y, gate.outside.z, { role: 'air' })
  if (kind === 'iron') {
    // a lever each side on the wall block east of the door, at head height: it powers that block,
    // which powers the door. Outside, the column is dug clear round it when the ground is high.
    const lx = gx + 1
    const ly = Math.min(2, top - 1)
    const lg = ground(lx, gate.outside.z)
    for (let y = 1; y <= lg; y++) if (y < top && y !== ly) put(lx, y, gate.outside.z, { role: 'air' })
    put(lx, ly, gate.at.z, { role: 'lever_wall', glyph: '#' })
    put(lx, ly, gate.outside.z, { role: 'lever', state: { face: 'wall', facing: 'south' }, glyph: 'v' })
    put(lx, ly, gate.inside.z, { role: 'lever', state: { face: 'wall', facing: 'north' }, glyph: 'v' })
    gate.levers = [{ x: lx, y: ly, z: gate.inside.z }, { x: lx, y: ly, z: gate.outside.z }]
  }

  // inside: x 2..w-3, z 2..d-3
  const ix0 = 2; const iz0 = 2; const ix1 = w - 3; const iz1 = d - 3
  // the house in the north-west corner, its door on the east side facing the yard
  let house: FortressModel['house'] = null
  if (s.houseWidth > 0 && s.houseDepth > 0) {
    const hw = Math.min(s.houseWidth, iw - 4)
    const hd = Math.min(s.houseDepth, id - 4)
    const x0 = ix0; const z0 = iz0; const x1 = ix0 + hw + 1; const z1 = iz0 + hd + 1
    const roofY = 4
    house = { x0, z0, x1, z1, roofY }
    const doorZ = z0 + 1 + Math.floor((hd - 1) / 2)
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) {
        const edge = x === x0 || x === x1 || z === z0 || z === z1
        for (let y = 1; y < roofY; y++) if (edge) put(x, y, z, { role: 'house', glyph: 'h' })
        put(x, roofY, z, { role: 'roof', glyph: 'R' })
      }
    }
    put(x1, 1, doorZ, { role: 'house_door', state: { facing: 'west', hinge: 'left', half: 'lower' }, glyph: 'd' })
    put(x1, 2, doorZ, { role: 'house_door', state: { facing: 'west', hinge: 'left', half: 'upper' }, passive: true, glyph: 'd' })
    // along the north wall inside: bed (head to the west), chest, chest; table and furnace on the west wall
    const inner = (x: number, z: number) => x > x0 && x < x1 && z > z0 && z < z1
    const fx = x0 + 1; const fz = z0 + 1
    put(fx + 1, 1, fz, { role: 'bed', state: { facing: 'west', part: 'foot' }, glyph: 'b' })
    put(fx, 1, fz, { role: 'bed', state: { facing: 'west', part: 'head' }, passive: true, glyph: 'b' })
    if (inner(fx + 2, fz)) put(fx + 2, 1, fz, { role: 'chest', state: { facing: 'south' }, glyph: 'C' })
    if (inner(fx + 4, fz)) put(fx + 4, 1, fz, { role: 'chest', state: { facing: 'south' }, glyph: 'C' })
    if (inner(fx, fz + 2)) put(fx, 1, fz + 2, { role: 'table', glyph: 'T' })
    if (inner(fx, fz + 3)) put(fx, 1, fz + 3, { role: 'furnace', state: { facing: 'east' }, glyph: 'F' })
  }
  // the farm in the north-east corner: the plot, a fence round it with a gap on the south side
  let plot: FortressModel['plot'] = null
  const water: XZ[] = []
  if (s.farmSize >= 3) {
    const size = Math.min(s.farmSize, iw - (house ? house.x1 - house.x0 + 2 : 0) - 2, id - 4)
    const n = size % 2 ? size : size - 1
    if (n >= 3) {
      const fx1 = ix1; const fx0 = ix1 - n - 1; const fz0 = iz0; const fz1 = iz0 + n + 1
      plot = { x0: fx0 + 1, z0: fz0 + 1, size: n }
      // water so that every farmland cell is within 4 (one in the middle up to 9x9)
      for (let wx = plot.x0 + Math.min(4, Math.floor(n / 2)); wx < plot.x0 + n; wx += 9) {
        for (let wz = plot.z0 + Math.min(4, Math.floor(n / 2)); wz < plot.z0 + n; wz += 9) water.push({ x: wx, z: wz })
      }
      const gap = { x: fx0 + 1 + Math.floor(n / 2), z: fz1 }
      for (let x = fx0; x <= fx1; x++) {
        for (let z = fz0; z <= fz1; z++) {
          const edge = x === fx0 || x === fx1 || z === fz0 || z === fz1
          if (!edge) { const c = cells.get(k3(x, 0, z)); if (c) c.glyph = water.some(q => q.x === x && q.z === z) ? 'w' : 'p'; continue }
          if (x === gap.x && z === gap.z) continue
          put(x, 1, z, { role: 'fence', glyph: 'f' })
        }
      }
    }
  }
  // an animal pen in the south-west corner, fenced with a gate
  let pen: FortressModel['pen'] = null
  if (s.penSize >= 2) {
    const n = Math.min(s.penSize, Math.floor(iw / 2) - 2, Math.floor(id / 2) - 2)
    if (n >= 2) {
      const x0 = ix0; const x1 = ix0 + n + 1; const z1 = iz1; const z0 = iz1 - n - 1
      pen = { x0, z0, x1, z1 }
      const gateAt = { x: x1, z: z0 + 1 + Math.floor(n / 2) }
      for (let x = x0; x <= x1; x++) {
        for (let z = z0; z <= z1; z++) {
          if (!(x === x0 || x === x1 || z === z0 || z === z1)) continue
          put(x, 1, z, x === gateAt.x && z === gateAt.z ? { role: 'pen_gate', state: { facing: 'east' }, glyph: 'g' } : { role: 'fence', glyph: 'f' })
        }
      }
    }
  }
  const minY = Math.min(...[...cells.keys()].map(key => Number(key.split(',')[1])))
  const model: FortressModel = { w, d, top, minY, cells, ground, gate, plot, water, house, pen, lights: [], settings: s }
  model.lights = placeLights(model)
  for (const l of model.lights) put(l.x, l.y, l.z, { role: 'light', glyph: '*' })
  return model
}

// ------------------------------------------------------------------ light

const isWaterCell = (m: Pick<FortressModel, 'water'>, x: number, z: number) => m.water.some(q => q.x === x && q.z === z)
const inPlot = (m: Pick<FortressModel, 'plot'>, x: number, z: number) => !!m.plot && x >= m.plot.x0 && x < m.plot.x0 + m.plot.size && z >= m.plot.z0 && z < m.plot.z0 + m.plot.size

/** Solid to light: a planned full block, or the natural ground under the column (nothing planned there). */
function opaqueAt (m: FortressModel, x: number, y: number, z: number): boolean {
  const c = m.cells.get(k3(x, y, z))
  if (c) return OPAQUE.has(c.role)
  if (ringOf(m, x, z) >= 2) return y <= 0
  return y <= m.ground(x, z)
}

/** Free for a mob's body (no barrier, no light, no ground). */
function freeAt (m: FortressModel, x: number, y: number, z: number): boolean {
  const c = m.cells.get(k3(x, y, z))
  if (c) return c.role === 'air'
  if (ringOf(m, x, z) >= 2) return y > 0
  return y > m.ground(x, z)
}

/** Planned full block (something to stand on). */
function standOn (m: FortressModel, x: number, y: number, z: number): boolean {
  const c = m.cells.get(k3(x, y, z))
  return c ? OPAQUE.has(c.role) : (ringOf(m, x, z) >= 2 ? y <= 0 : y <= m.ground(x, z))
}

/**
 * The cells a mob could spawn in (feet level) once it is built: the yard and the house floor, the
 * wall top, the lip and the roof; not the farm plot (farmland isn't a full block) or its water.
 */
export function spawnCells (m: FortressModel): P3[] {
  const out: P3[] = []
  for (let x = 0; x < m.w; x++) {
    for (let z = 0; z < m.d; z++) {
      const ring = ringOf(m, x, z)
      const ys: number[] = ring >= 2 ? [1] : [m.top + 1]
      if (m.house && ring >= 2 && x >= m.house.x0 && x <= m.house.x1 && z >= m.house.z0 && z <= m.house.z1) ys.push(m.house.roofY + 1)
      for (const y of ys) {
        if (ring >= 2 && y === 1 && (inPlot(m, x, z) || isWaterCell(m, x, z))) continue
        if (!standOn(m, x, y - 1, z) || !freeAt(m, x, y, z) || !freeAt(m, x, y + 1, z)) continue
        out.push({ x, y, z })
      }
    }
  }
  return out
}

/** Light levels from `sources` (each `level` at its cell, one less per step through what isn't opaque). Pure. */
export function lightMap (m: FortressModel, sources: readonly P3[], level = lightLevel(m.settings.light)): Map<string, number> {
  const lit = new Map<string, number>()
  const queue: [number, number, number, number][] = []
  for (const s of sources) { lit.set(k3(s.x, s.y, s.z), level); queue.push([s.x, s.y, s.z, level]) }
  const yMin = m.minY - 1
  const yMax = m.top + 4
  for (let i = 0; i < queue.length; i++) {
    const [x, y, z, l] = queue[i]!
    if (l <= 1) continue
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const nx = x + dx; const ny = y + dy; const nz = z + dz
      if (nx < -1 || nz < -1 || nx > m.w || nz > m.d || ny < yMin || ny > yMax) continue
      if (opaqueAt(m, nx, ny, nz)) continue
      const key = k3(nx, ny, nz)
      if ((lit.get(key) ?? 0) >= l - 1) continue
      lit.set(key, l - 1)
      queue.push([nx, ny, nz, l - 1])
    }
  }
  return lit
}

/**
 * Where the lights go: standing lights on cells mobs could spawn in, picked greedily until every
 * such cell has light 1 or more (1.21: monsters spawn only at block light 0). Never on the farm,
 * in front of the gate or a door, or in the house's furniture row. Pure.
 */
export function placeLights (m: FortressModel): P3[] {
  const targets = spawnCells(m)
  const tkeys = targets.map(t => k3(t.x, t.y, t.z))
  const keep = new Set([k2(m.gate.inside.x, m.gate.inside.z)])
  // the step in front of the house door stays free too
  if (m.house) for (const [key, c] of m.cells) if (c.role === 'house_door' && !c.passive) { const [x, , z] = key.split(',').map(Number); keep.add(k2(x! + 1, z!)); keep.add(k2(x! - 1, z!)) }
  const cands = targets.filter(t => !keep.has(k2(t.x, t.z)))
  const level = lightLevel(m.settings.light)
  const cover = cands.map(c => { const lit = lightMap(m, [c], level); return new Set(tkeys.filter(k => (lit.get(k) ?? 0) >= 1)) })
  const left = new Set(tkeys)
  const out: P3[] = []
  while (left.size) {
    let best = -1; let bestN = 0
    for (let i = 0; i < cands.length; i++) {
      let n = 0
      for (const k of cover[i]!) if (left.has(k)) n++
      if (n > bestN) { bestN = n; best = i }
    }
    if (best < 0) break
    out.push(cands[best]!)
    for (const k of cover[best]!) left.delete(k)
  }
  return out
}

// ------------------------------------------------------------------ the proof

export interface FortressCheck { ok: boolean, problems: string[] }

/**
 * Proves what the fortress is for, on the model as it will stand: the wall closes all round (every
 * wall column solid or the shut gate from the ground up to the top course, no gap under it), it
 * stands wallHeight above the ground outside, the lip runs all round (corners too) one block out
 * at the top course, every cell a mob could spawn in has light, every farmland cell is within 4 of
 * water, and the gate has ground to stand on either side. Pure.
 */
export function validateFortress (m: FortressModel, o: { difficulty?: Difficulty | null } = {}): FortressCheck {
  const problems: string[] = []
  const at = (x: number, y: number, z: number) => m.cells.get(k3(x, y, z))
  let gates = 0
  for (let x = 0; x < m.w; x++) {
    for (let z = 0; z < m.d; z++) {
      const ring = ringOf(m, x, z)
      if (ring === 1) {
        const g = Math.min(m.ground(x, z), 0)
        for (let y = g; y <= m.top; y++) {
          const c = at(x, y, z)
          if (!c || !BARRIER.has(c.role)) { problems.push(`gap in the wall at ${x} ${y} ${z}`); break }
          if (c.role === 'door' && !c.passive) gates++
        }
        if (m.top - Math.max(m.ground(x, z), 0) < m.settings.wallHeight) problems.push(`wall at ${x} ${z} only ${m.top - Math.max(m.ground(x, z), 0)} high`)
      } else if (ring === 0) {
        const c = at(x, m.top, z)
        if (!c || !OPAQUE.has(c.role)) problems.push(`no lip at ${x} ${z}`)
        if (m.top - m.ground(x, z) < m.settings.wallHeight) problems.push(`ground outside at ${x} ${z} is within ${m.top - m.ground(x, z)} of the top`)
      }
    }
  }
  if (gates !== 1) problems.push(`${gates} gates in the wall`)
  // spiders climb fences: none in the perimeter (the wall ring and the lip ring), at any height
  for (const [key, c] of m.cells) {
    if (!FENCES.has(c.role)) continue
    const [x, , z] = key.split(',').map(Number) as [number, number, number]
    if (ringOf(m, x, z) <= 1) problems.push(`${c.role} in the perimeter at ${key.replace(/,/g, ' ')}`)
  }
  problems.push(...gateProblems(m, o.difficulty))
  // nothing but the door between the gate's two steps
  for (const p of [m.gate.outside, m.gate.inside]) {
    if (!standOn(m, p.x, 0, p.z) || !freeAt(m, p.x, 1, p.z) || !freeAt(m, p.x, 2, p.z)) problems.push(`no room to stand at the gate at ${p.x} ${p.z}`)
  }
  // light
  const lit = lightMap(m, m.lights)
  const dark = spawnCells(m).filter(c => (lit.get(k3(c.x, c.y, c.z)) ?? 0) < 1)
  if (dark.length) problems.push(`${dark.length} dark cells a mob could spawn in (first ${dark[0]!.x} ${dark[0]!.y} ${dark[0]!.z})`)
  for (const l of m.lights) if (!standOn(m, l.x, l.y - 1, l.z)) problems.push(`light at ${l.x} ${l.y} ${l.z} has nothing to stand on`)
  // the farm
  if (m.plot) {
    for (let x = m.plot.x0; x < m.plot.x0 + m.plot.size; x++) {
      for (let z = m.plot.z0; z < m.plot.z0 + m.plot.size; z++) {
        if (isWaterCell(m, x, z)) continue
        if (!m.water.some(q => Math.max(Math.abs(q.x - x), Math.abs(q.z - z)) <= 4)) problems.push(`farmland at ${x} ${z} is dry`)
      }
    }
  }
  return { ok: problems.length === 0, problems }
}

/**
 * The gate fits the difficulty (no wooden door where zombies break them) and an iron one can be
 * opened from both sides and only by the bot: one lever inside and one outside, each hanging on a
 * full wall block next to the door (that block powers it), nothing else (no pressure plate, no
 * button) by it. Pure.
 */
export function gateProblems (m: FortressModel, difficulty?: Difficulty | null): string[] {
  const out: string[] = []
  if (m.gate.kind === 'wood' && doorBreakers(difficulty ?? null)) out.push(`a wooden gate on ${difficulty}: zombies break wooden doors`)
  const near = (key: string) => { const [x, y, z] = key.split(',').map(Number) as [number, number, number]; return Math.abs(x - m.gate.at.x) <= 2 && Math.abs(z - m.gate.at.z) <= 2 && y >= 0 && y <= 3 }
  for (const [key, c] of m.cells) if (near(key) && /plate|button/.test(c.role)) out.push(`${c.role} by the gate at ${key.replace(/,/g, ' ')}: mobs or arrows would open it`)
  if (m.gate.kind !== 'iron') return out
  const levers = [...m.cells.entries()].filter(([, c]) => c.role === 'lever')
  const roles = fortressRoles(m.settings, m.gate.kind)
  let inside = 0; let outside = 0
  for (const [key, c] of levers) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number]
    const f = c.state?.facing
    const back = f === 'north' ? [0, 1] : f === 'south' ? [0, -1] : f === 'east' ? [-1, 0] : f === 'west' ? [1, 0] : null
    if (!back || c.state?.face !== 'wall') { out.push(`lever at ${x} ${y} ${z} isn't on a wall`); continue }
    const sx = x + back[0]!; const sz = z + back[1]!
    const sup = m.cells.get(k3(sx, y, sz))
    if (!sup || !OPAQUE.has(sup.role)) { out.push(`lever at ${x} ${y} ${z} hangs on nothing solid`); continue }
    const host = roles[sup.role]
    if (!host || !roleConductive(host)) { out.push(`lever at ${x} ${y} ${z} hangs on ${sup.role}, which may be a block that doesn't carry power to the door`); continue }
    if (Math.abs(sx - m.gate.at.x) + Math.abs(sz - m.gate.at.z) !== 1 || y < 1 || y > 2) { out.push(`lever at ${x} ${y} ${z} doesn't hang next to the door`); continue }
    if (ringOf(m, x, z) === 0) outside++
    else if (ringOf(m, x, z) >= 2) inside++
  }
  if (!inside) out.push('no lever inside the iron gate')
  if (!outside) out.push('no lever outside the iron gate')
  return out
}

// ------------------------------------------------------------------ blueprint and materials

/**
 * The base-project blueprint of a model (gate south as drawn; base projects turn it). Layer 0 is
 * the model's lowest y; meta.floorLayer says which layer is the yard floor, so the origin's y is
 * the yard floor's world y minus floorLayer. Stages: walls (foundation, wall, lip, gate), lights,
 * floor (fill, dug bumps, the yard), farm (fence), pen, house; meta.order is the working order
 * and meta.plotGlyphs mark the farm plot. Pure.
 */
export function fortressBlueprint (m: FortressModel): Blueprint {
  const cells: Cell[] = []
  for (const [key, c] of m.cells) {
    const [x, y, z] = key.split(',').map(Number) as [number, number, number]
    const cell: Cell = { x, y: y - m.minY, z, role: c.role }
    if (c.glyph) cell.glyph = c.glyph
    if (c.state) cell.state = c.state
    if (c.passive) cell.passive = true
    cells.push(cell)
  }
  cells.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x)
  const height = Math.max(...cells.map(c => c.y)) + 1
  const s = m.settings
  return {
    name: FORTRESS_TEMPLATE,
    description: `Walled home ${s.width}x${s.depth} inside: stone walls ${s.wallHeight}+ high with an overhang spiders can't climb, ${m.gate.kind === 'iron' ? 'an iron gate with a lever each side' : 'a wooden gate'}, lit inside, ${m.plot ? `a ${m.plot.size}x${m.plot.size} farm, ` : ''}${m.house ? 'a small house with bed, chests, table and furnace' : 'no house'}`,
    facing: 'south',
    site: 'near',
    roles: fortressRoles(s, m.gate.kind),
    width: m.w,
    depth: m.d,
    height,
    cells,
    meta: {
      tags: ['defence', 'fort', 'walls', 'stone', 'home', 'farm', 'generated'],
      author: 'golemkit',
      source: 'generated (fortressPlan.ts)',
      floorLayer: -m.minY,
      plotGlyphs: ['p', 'w'],
      stages: [
        { name: 'walls', title: 'walls, lip and gate', roles: ['foundation', 'wall', 'lever_wall', 'lip', 'door'] },
        // an iron gate: the wooden stand-in swapped for the iron door, the levers either side; its
        // items come through the requirements planner (iron is mined and smelted, not gathered)
        ...(m.gate.kind === 'iron' ? [{ name: 'gate_upgrade', title: 'iron door and levers at the gate', roles: ['door', 'lever'], strict: { door: 'iron_door' }, obtain: true, after: ['walls'] }] : []),
        { name: 'lights', title: 'lights inside, on the walls and the roof', roles: ['light'], after: ['walls'], inside: true },
        { name: 'floor', title: 'the yard levelled', roles: ['floor', 'air'], glyphs: ['u'], after: ['walls'], skipCovered: true, inside: true },
        { name: 'farm', title: 'fence round the farm plot', roles: ['fence'], after: ['walls'], inside: true },
        { name: 'pen', title: 'animal pen', roles: ['pen_gate'], glyphs: ['g'], after: ['walls'], inside: true },
        { name: 'house', title: 'house with bed, chests, table and furnace', roles: ['house', 'roof', 'house_door', 'bed', 'chest', 'table', 'furnace'], after: ['walls'], inside: true }
      ],
      order: ['walls', 'integrity', 'gate_upgrade', 'lights', 'lighting', 'floor', 'farm', 'farm_plot', 'house', 'pen', 'storage', 'workshop']
    }
  }
}

/** Blocks per role the whole fortress takes (passive halves and air left out). Pure. */
export function fortressBill (m: FortressModel): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of m.cells.values()) if (c.role !== 'air' && !c.passive) out[c.role] = (out[c.role] ?? 0) + 1
  return out
}

/** Stone it takes (foundation, wall and the levers' wall, lip, roof), the most it has to gather. Pure. */
export function stoneNeeded (bill: Record<string, number>): number {
  return (bill.foundation ?? 0) + (bill.wall ?? 0) + (bill.lever_wall ?? 0) + (bill.lip ?? 0) + (bill.roof ?? 0)
}

// ------------------------------------------------------------------ the site

/** Footprint with the lip ring for these settings. */
export const footprint = (s: Pick<FortressSettings, 'width' | 'depth'>) => ({ w: Math.max(9, s.width) + 4, d: Math.max(9, s.depth) + 4 })

export interface Terrain {
  /** Top solid block y per column (world), row-major [z][x] over the footprint; null: water, lava or unloaded. */
  heights: (number | null)[][]
  /** Columns whose top is water or lava. */
  wet: number
}

/** The yard floor level for a footprint: the median ground (least digging and filling). Pure. */
export function floorLevel (t: Pick<Terrain, 'heights'>): number | null {
  const hs = t.heights.flat().filter((h): h is number => h !== null).sort((a, b) => a - b)
  if (!hs.length) return null
  return hs[Math.floor(hs.length / 2)]!
}

export interface Flatness { floor: number, step: number, earthwork: number, wet: number, unknown: number }

/** How flat a footprint is around its floor level: the largest step, blocks dug or filled per cell. Pure. */
export function flatness (t: Terrain): Flatness | null {
  const floor = floorLevel(t)
  if (floor === null) return null
  let step = 0; let work = 0; let unknown = 0; let n = 0
  for (const row of t.heights) {
    for (const h of row) {
      n++
      if (h === null) { unknown++; continue }
      step = Math.max(step, Math.abs(h - floor))
      work += Math.abs(h - floor)
    }
  }
  return { floor, step, earthwork: n ? Math.round(work / n * 100) / 100 : 0, wet: t.wet, unknown: unknown - t.wet }
}

export interface FortressSiteFacts {
  site: SiteFacts
  flat: Flatness | null
  /** Distance from world spawn, blocks (null: unknown spawn). */
  spawnDist: number | null
  /** Overlaps a protected area or claim anywhere on the footprint. */
  protectedFootprint?: boolean
}

/**
 * Whether a place suits a fortress: the start-over site rules (grass, trees, water, animals, the
 * food score, no bad biome, no build, not protected) with the fortress's own on top: flat enough
 * (maxStep, maxEarthwork), dry (no water or lava under the footprint), not on protected ground, in
 * the spawn band (spawnMin..spawnMax; outside it the place still scores, less). Pure.
 */
export function fortressSiteVerdict (f: FortressSiteFacts, s: FortressSettings, so: StartOverSettings = START_OVER_DEFAULTS): SiteVerdict {
  // a fortress site needs less around it than a start-over does: it farms inside its walls
  const rules = { ...so, minGrass: Math.min(so.minGrass, 8), minAnimals: Math.min(so.minAnimals, 1), minFood: Math.min(so.minFood, 6) }
  const v = siteVerdict(f.site, rules)
  const no: string[] = v.ok ? [] : [v.why.split(';')[0]!]
  let score = v.score
  if (!f.flat) { no.push('ground not loaded'); score -= 100 } else {
    if (f.flat.step > s.maxStep) no.push(`too steep (${f.flat.step} blocks)`)
    if (f.flat.earthwork > s.maxEarthwork) no.push(`too much digging (${f.flat.earthwork} a block)`)
    if (f.flat.wet > 0) no.push(`water under it (${f.flat.wet})`)
    if (f.flat.unknown > 0) no.push('not all loaded')
    score -= f.flat.earthwork * 20 + f.flat.wet * 5
  }
  if (f.protectedFootprint) { no.push('protected ground'); score -= 1000 }
  if (f.spawnDist !== null) {
    const off = f.spawnDist < s.spawnMin ? s.spawnMin - f.spawnDist : f.spawnDist > s.spawnMax ? f.spawnDist - s.spawnMax : 0
    if (f.spawnDist < s.spawnMin) no.push(`too close to spawn (${Math.round(f.spawnDist)})`)
    score -= off * 0.5
  }
  const have = `${v.why.includes(';') ? v.why.split('; ').slice(1).join('; ') : v.why}${f.flat ? `, step ${f.flat.step}, earthwork ${f.flat.earthwork}` : ''}${f.spawnDist !== null ? `, ${Math.round(f.spawnDist)} from spawn` : ''}`
  return no.length ? { ok: false, score: Math.round(score * 10) / 10, why: `${no.join(', ')}; ${have}` } : { ok: true, score: Math.round(score * 10) / 10, why: have }
}

/**
 * Places to look at: rings round spawn (radii within the band) at `bearings` directions, nearest
 * to the bot first, so the walk between looks is short. Pure.
 */
export function scoutTargets (spawn: XZ, from: XZ, s: Pick<FortressSettings, 'rings' | 'bearings' | 'spawnMin' | 'spawnMax'> & Partial<Pick<FortressSettings, 'scoutFrom'>>): XZ[] {
  // round where it starts: every ring counts (the spawn band still scores the places)
  const radii = s.scoutFrom === 'here' ? s.rings : s.rings.filter(r => r >= s.spawnMin && r <= s.spawnMax)
  const rings = radii.length ? radii : [Math.round((s.spawnMin + s.spawnMax) / 2)]
  const out: XZ[] = []
  for (const r of rings) {
    for (let i = 0; i < s.bearings; i++) {
      const a = (i / s.bearings) * Math.PI * 2 + (r % 2 ? Math.PI / s.bearings : 0)
      out.push({ x: Math.round(spawn.x + Math.cos(a) * r), z: Math.round(spawn.z + Math.sin(a) * r) })
    }
  }
  const d = (p: XZ) => Math.hypot(p.x - from.x, p.z - from.z)
  return out.sort((a, b) => d(a) - d(b))
}

// ------------------------------------------------------------------ the run

export type FortressPhase = 'scouting' | 'settling' | 'building' | 'done' | 'failed'

export interface FortressSite { x: number, y: number, z: number, facing: 'north' | 'east' | 'south' | 'west', why: string, score: number }

export interface FortressState {
  phase: FortressPhase
  run: string
  startedAt: number
  /** Scouting: the places to look at and how many it has looked at. */
  targets?: XZ[]
  looked?: number
  /** Targets it couldn't walk to (skipped). */
  failed?: number
  best?: FortressSite | null
  /** The best place's ground offsets, kept for settling there after the looks. */
  bestGround?: (number | null)[][]
  /** The chosen site: origin of the base (x, z the centre; y the yard floor) and the gate side. */
  site?: FortressSite
  /** Ground offsets per footprint column [z][x] relative to the yard floor, in the turned frame. */
  ground?: (number | null)[][]
  /** Settling: bed, spawn and chest done. */
  bed?: boolean
  spawn?: boolean
  chest?: boolean
  /** Milestones told (stage names), and when progress was last told. */
  told?: string[]
  toldAt?: number
  /** Building: when the run last looked at base projects' progress. */
  checkedAt?: number
  /** The gate it builds (gateKind at settling, upgraded to iron when it can) and the difficulty seen then. */
  gate?: GateKind
  difficulty?: Difficulty | null
  gateWhy?: string
  note?: string
}

export interface FortressFacts {
  /** Daylight, or no dawn coming (frozen time): it may walk. */
  canWalk: boolean
  /** A look at the place it stands (after a walk to a target). */
  look?: { at: FortressSite, verdict: SiteVerdict } | null
  /** Stages left per name (base projects), when building. */
  stages?: Record<string, number>
  hasBed: boolean
  hasChestMaterial: boolean
}

export type FortressStep =
  | { do: 'scout', target: XZ, index: number }
  | { do: 'settle', site: FortressSite, why: string }
  | { do: 'bed' } | { do: 'spawn' } | { do: 'chest' }
  | { do: 'build' }
  | { do: 'wait', why: string }
  | { do: 'done' }
  | { do: 'give_up', why: string }

/**
 * The next step of a fortress run. scouting: walk to the next target and look (the behaviour
 * applies the look); the first site that passes wins, after maxLooks (or out of targets) the best
 * seen; nothing seen at all is a give-up. settling: the bed first (it sets the respawn point),
 * then the spawn click, then a chest. building: base projects do the stages; done when none is
 * left. Pure.
 */
export function fortressStep (st: FortressState | null | undefined, f: FortressFacts, s: Pick<FortressSettings, 'maxLooks'>): FortressStep {
  if (!st || st.phase === 'done' || st.phase === 'failed') return { do: 'done' }
  if (st.phase === 'scouting') {
    const looked = st.looked ?? 0
    const targets = st.targets ?? []
    const index = looked + (st.failed ?? 0)
    if (looked >= s.maxLooks || index >= targets.length) {
      if (st.best) return { do: 'settle', site: st.best, why: `the best of ${looked} places: ${st.best.why}` }
      return { do: 'give_up', why: index >= targets.length ? `no place to look at left (${targets.length} targets, ${st.failed ?? 0} out of reach)` : 'looked everywhere, nothing usable' }
    }
    if (!f.canWalk) return { do: 'wait', why: 'night: scouting by day' }
    return { do: 'scout', target: targets[index]!, index }
  }
  if (st.phase === 'settling') {
    if (!st.site) return { do: 'give_up', why: 'settling without a site' }
    if (!st.bed) return f.hasBed ? { do: 'bed' } : { do: 'build' }
    if (!st.spawn) return { do: 'spawn' }
    if (!st.chest && f.hasChestMaterial) return { do: 'chest' }
    return { do: 'build' }
  }
  if (st.phase === 'building') {
    // settled without a bed: once it has one (the requirements planner's bed goal), it goes down first
    if (!st.bed && f.hasBed) return { do: 'bed' }
    if (st.bed && !st.spawn) return { do: 'spawn' }
    const left = Object.entries(f.stages ?? {}).filter(([, n]) => n > 0)
    if (f.stages && !left.length) return { do: 'done' }
    return { do: 'build' }
  }
  return { do: 'done' }
}

/** After a look: the best so far, and settle when it passed. Pure. */
export function applyFortressLook (st: FortressState, look: { at: FortressSite, verdict: SiteVerdict }): FortressState {
  const site = { ...look.at, why: look.verdict.why, score: look.verdict.score }
  const best = !st.best || site.score > st.best.score ? site : st.best
  if (look.verdict.ok) return { ...st, looked: (st.looked ?? 0) + 1, best, phase: 'settling', site }
  return { ...st, looked: (st.looked ?? 0) + 1, best }
}

/**
 * Milestones to tell: stages that are done now and weren't told yet, in working order; plus a
 * progress line at most every tellMinutes. Pure.
 */
export function fortressNews (st: Pick<FortressState, 'told' | 'toldAt'>, stages: Record<string, { left: number, total: number }>, now: number, s: Pick<FortressSettings, 'tellMinutes'>): { milestones: string[], progress: string | null } {
  const told = new Set(st.told ?? [])
  const milestones = Object.entries(stages).filter(([n, v]) => v.total > 0 && v.left === 0 && !told.has(n)).map(([n]) => n)
  const total = Object.values(stages).reduce((a, v) => a + v.total, 0)
  const left = Object.values(stages).reduce((a, v) => a + v.left, 0)
  const due = st.toldAt === undefined || now - st.toldAt >= s.tellMinutes * 60_000
  const progress = due && total > 0 && left > 0 ? `${Math.round((1 - left / total) * 100)}% built (${total - left} of ${total} blocks)` : null
  return { milestones, progress }
}
