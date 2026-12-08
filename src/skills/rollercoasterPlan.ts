// A rideable rollercoaster as pure data: one closed circuit of rails that starts and ends at a
// station. You get into a minecart at the station, press the button beside it, and the cart runs
// the whole track (a lift hill of powered rails, a top run, a drop, a square helix of one and a
// half turns, the long return) and stops at the station again.
//
// The track is drawn by a turtle: one rail per step, a level change of at most one per step and
// only on straight pieces (vanilla rails cannot slope in a curve), curves flat. Every rail lies on
// a bed block; a powered rail lies on a redstone block (always powered, nothing to break), except
// the two brake rails at the station, which are unpowered powered rails on a slope:
//
//   approach (flat, level 2) -> brake 1 (slope down to 1) -> brake 2 (slope down to 0) -> plain
//   rail -> boosters -> ...
//
// An unpowered powered rail halves a cart's speed every tick and stops it below 0.03 blocks a
// tick, so a cart coming back stops on one of the two brakes. A stone button on the platform
// beside brake 2 powers it (and brake 1 through the rail chain) for a second: on a slope a powered
// rail sends a standing cart downhill (gravity starts it, the powered rail adds 0.06 a tick), so
// the cart always leaves forwards. A flat stop would need a solid block at its back end to know
// which way to kick, and in a closed circuit both ends are track. A plain rail on each side of
// the brake pair keeps the boosters' power out of the brakes (power runs along connected powered
// rails), and no redstone block touches a brake.
//
// Vanilla decides a rail's shape from its neighbours when it is placed, so the design keeps every
// rail's neighbours to exactly the two rails before and after it on the circuit (nothing else
// within one block sideways, one up or one down); then the shapes come out as drawn whatever
// order the rails go in. validateCoaster checks that and the rest; the tests also emulate
// vanilla's rail placement and run a minecart round the track (test/coaster-helpers.ts).
//
// Nothing here touches the game. `designCoaster` paints a voxel grid (src/skills/voxelPlan.ts),
// `validateCoaster` checks it, `coasterBlueprint` turns it into a Blueprint, `coasterTopView`
// and `coasterSideView` print it. Registered as `rollercoaster` in rollercoaster.ts. Unit tests:
// test/rollercoaster.test.ts.
import type { Blueprint } from './blueprint.ts'
import {
  Grid, nameOf, viewOf, floatingBlocks, hangingBlocks, blockCounts, voxelBlueprint, topView, frontView,
  type VoxelDesign, type Materials
} from './voxelPlan.ts'

// ------------------------------------------------------------------ options

export const COASTER_THEMES = ['wood', 'stone', 'quartz'] as const
export type CoasterTheme = typeof COASTER_THEMES[number]

export interface CoasterOptions {
  /** Height of the lift hill's top above the station track (12 to 24). */
  height: number
  /** Extra straight track along the station side and the top run (0 to 16). */
  length: number
  /** The square helix after the drop (else the drop runs straight to the return). */
  helix: boolean
  /** Track beds, supports and the station: wood (spruce), stone (stone bricks) or quartz. */
  theme: CoasterTheme
  /** The station building: a roof on posts (the stop, the button, the platform and its lanterns are always there). */
  station: boolean
}

export const COASTER_DEFAULTS: CoasterOptions = { height: 14, length: 4, helix: true, theme: 'wood', station: true }
export const COASTER_MIN_HEIGHT = 12
export const COASTER_MAX_HEIGHT = 24
export const COASTER_MAX_LENGTH = 16

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The options with defaults, numbers rounded and clamped. Pure. */
export function coasterOptions (raw: Partial<CoasterOptions> = {}): CoasterOptions {
  const d = COASTER_DEFAULTS
  const num = (v: unknown, dflt: number) => { const n = Number(v); return v === undefined || v === '' || !Number.isFinite(n) ? dflt : Math.round(n) }
  const theme = (COASTER_THEMES as readonly string[]).includes(String(raw.theme)) ? raw.theme as CoasterTheme : d.theme
  return {
    height: clamp(num(raw.height, d.height), COASTER_MIN_HEIGHT, COASTER_MAX_HEIGHT),
    length: clamp(num(raw.length, d.length), 0, COASTER_MAX_LENGTH),
    helix: raw.helix === undefined ? d.helix : !!raw.helix,
    theme,
    station: raw.station === undefined ? d.station : !!raw.station
  }
}

// ------------------------------------------------------------------ materials

export const RAIL = 'rail'
export const POWERED = 'powered_rail'
export const REDSTONE = 'redstone_block'
export const BUTTON = 'stone_button'
const LANTERN = 'lantern'

interface Theme { bed: string, beam: string, pillar: string, platform: string, edge: string, roof: string, post: string, core: string }
export const THEMES: Record<CoasterTheme, Theme> = {
  wood: { bed: 'spruce_planks', beam: 'spruce_planks', pillar: 'stripped_spruce_log[axis=y]', platform: 'spruce_planks', edge: 'stripped_spruce_log[axis=x]', roof: 'spruce_slab[type=bottom]', post: 'stripped_spruce_log[axis=y]', core: 'stripped_spruce_log[axis=y]' },
  stone: { bed: 'stone_bricks', beam: 'stone_bricks', pillar: 'polished_andesite', platform: 'polished_andesite', edge: 'stone_bricks', roof: 'stone_brick_slab[type=bottom]', post: 'chiseled_stone_bricks', core: 'stone_bricks' },
  quartz: { bed: 'smooth_quartz', beam: 'smooth_quartz', pillar: 'quartz_pillar[axis=y]', platform: 'smooth_quartz', edge: 'quartz_bricks', roof: 'smooth_quartz_slab[type=bottom]', post: 'quartz_pillar[axis=y]', core: 'quartz_bricks' }
}

/** Every block the coaster uses, all themes. */
export const COASTER_BLOCKS = [...new Set([RAIL, POWERED, REDSTONE, BUTTON, LANTERN, ...Object.values(THEMES).flatMap(t => Object.values(t).map(nameOf))])]

/** The footing role: smooth stone where the ground dips, any natural ground already there counts. */
export const FOOTING = 'footing'
const FOOTING_ACCEPT = '^(smooth_stone|stone_bricks|dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|moss_block|stone|granite|diorite|andesite|deepslate|tuff|calcite|gravel|sand|red_sand|sandstone|red_sandstone|clay|terracotta|cobblestone|mossy_cobblestone|dirt_path|farmland|snow_block)$'

/** Rails, the button and lanterns: nothing to build on, nothing to stand on. */
const NOT_SUPPORT = /(^|_)rail$|_button$|lantern$/
export const COASTER_MATERIALS: Materials = {
  lights: new Set([LANTERN]),
  passes: k => /_slab$|rail$|_button$|lantern$/.test(nameOf(k)),
  noSpawn: k => /rail$|_button$|lantern$/.test(nameOf(k)) || (/_slab$/.test(nameOf(k)) && k.includes('type=bottom')),
  noStand: k => NOT_SUPPORT.test(nameOf(k))
}

// ------------------------------------------------------------------ the track

export type Dir = 'north' | 'east' | 'south' | 'west'
const DV: Record<Dir, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] }
const LEFT: Record<Dir, Dir> = { north: 'west', west: 'south', south: 'east', east: 'north' }
const RIGHT: Record<Dir, Dir> = { north: 'east', east: 'south', south: 'west', west: 'north' }
const OPP: Record<Dir, Dir> = { north: 'south', south: 'north', east: 'west', west: 'east' }

export type RailKind = 'rail' | 'booster' | 'brake'
export type RailShape =
  | 'north_south' | 'east_west' | 'ascending_east' | 'ascending_west' | 'ascending_north' | 'ascending_south'
  | 'south_east' | 'south_west' | 'north_west' | 'north_east'

/** One rail of the circuit, in travel order. x/z are grid cells, y the rail's layer, level its height above the station track. */
export interface TrackCell { x: number, y: number, z: number, level: number, kind: RailKind, shape: RailShape }

/** The direction from cell a to its horizontal neighbour b. */
export function dirTo (a: { x: number, z: number }, b: { x: number, z: number }): Dir | null {
  const dx = b.x - a.x
  const dz = b.z - a.z
  if (Math.abs(dx) + Math.abs(dz) !== 1) return null
  return dx === 1 ? 'east' : dx === -1 ? 'west' : dz === 1 ? 'south' : 'north'
}

/** The shape vanilla gives a rail between two neighbours (the higher one, if any, makes it ascend). Null for a U-turn. */
export function shapeBetween (a: Dir, b: Dir, up: Dir | null): RailShape | null {
  if (a === b) return null
  if (OPP[a] === b) {
    if (up) return `ascending_${up}` as RailShape
    return a === 'north' || a === 'south' ? 'north_south' : 'east_west'
  }
  if (up) return null
  const ns = a === 'north' || a === 'south' ? a : b
  const ew = a === 'east' || a === 'west' ? a : b
  return `${ns}_${ew}` as RailShape
}

/** The two directions a shape connects (the ascending side first for slopes). */
export function shapeExits (s: RailShape): [Dir, Dir] {
  switch (s) {
    case 'north_south': return ['north', 'south']
    case 'east_west': return ['east', 'west']
    case 'ascending_east': return ['east', 'west']
    case 'ascending_west': return ['west', 'east']
    case 'ascending_north': return ['north', 'south']
    case 'ascending_south': return ['south', 'north']
    default: { const [ns, ew] = s.split('_') as [Dir, Dir]; return [ns, ew] }
  }
}

export const isCurve = (s: RailShape) => !/^(north_south|east_west|ascending_)/.test(s)
export const isAscending = (s: RailShape) => s.startsWith('ascending_')

/** A turtle laying one rail per step. */
class Turtle {
  cells: { x: number, z: number, level: number, kind: RailKind }[] = []
  x: number
  z: number
  level: number
  h: Dir
  constructor (x: number, z: number, level: number, h: Dir, kind: RailKind = 'rail') {
    this.x = x; this.z = z; this.level = level; this.h = h
    this.cells.push({ x, z, level, kind })
  }

  /** One rail forward, `dy` up (1) or down (-1) from the last. */
  step (dy = 0, kind: RailKind = 'rail'): this {
    this.x += DV[this.h][0]; this.z += DV[this.h][1]; this.level += dy
    this.cells.push({ x: this.x, z: this.z, level: this.level, kind })
    return this
  }

  run (n: number, kind: RailKind = 'rail'): this { for (let i = 0; i < n; i++) this.step(0, kind); return this }
  left (): this { this.h = LEFT[this.h]; return this }
  right (): this { this.h = RIGHT[this.h]; return this }
}

/** Levels in the station: the approach, the two brakes (sloping down), the track at the ground. */
const APPROACH = 2
const HELIX_SIDES = 6

export interface CoasterLayout {
  /** The circuit in travel order (x/z relative, level above the station track). Index 0 is the corner before the station. */
  cells: { x: number, z: number, level: number, kind: RailKind }[]
  /** Index of the brake the cart rests on (the second, lower one), where the button is. */
  stop: number
  /** The helix's core (x/z of its 2x2 centre's north-west cell) or null. */
  core: { x: number, z: number } | null
  helixTop: number
}

/**
 * The circuit, drawn from the south-west corner heading east along the station: the approach
 * and the brakes, the boosters, the south-east corner, the lift hill north, the top run west, the
 * drop, the helix in the north-west corner (counter-clockwise, one level down on every side, a
 * full turn plus a half: every cell it passes twice is four levels apart) and the return south to
 * the corner. Pure.
 */
export function coasterLayout (o: CoasterOptions): CoasterLayout {
  const H = o.height
  const helixTop = APPROACH + (o.helix ? HELIX_SIDES : 0)
  const drop = H - helixTop
  const topRun = 2 + o.length
  const flatAfter = 2
  const ringEast = 3 // the helix's ring spans x 0..3
  // the south-east corner's x: the top run, the drop and a flat run west of it must end at the ring
  const xE = ringEast + 1 + flatAfter + drop + topRun
  const t = new Turtle(0, 0, APPROACH, 'east') // 0: the south-west corner
  t.step() // 1: the approach, flat, the slope's top rail
  t.step(-1, 'brake') // 2: brake 1
  t.step(-1, 'brake') // 3: brake 2, the stop (the button beside it)
  const stop = t.cells.length - 1
  t.step() // a plain rail: the boosters' power stays out of the brakes
  t.run(2, 'booster')
  t.run(xE - t.x) // the last is the south-east corner
  t.left()
  t.step() // flat before the lift
  t.step(0, 'booster') // the lift's first rail (ascends)
  for (let k = 1; k < H; k++) t.step(1, 'booster')
  t.step(1) // the top: flat
  t.run(2) // the last is the north-east corner
  t.left()
  // the top run: flat, the drop, then flat to the helix (or the corner)
  t.run(topRun)
  for (let k = 0; k < drop; k++) t.step(-1)
  t.run(flatAfter) // down to x = ringEast + 1
  let core: { x: number, z: number } | null = null
  if (o.helix) {
    // the ring: x 0..3, z from the top run's z (north side) to +3 (south side); its core is the 2x2 inside
    const zN = t.z
    core = { x: 1, z: zN + 1 }
    t.step() // x 3: the ring's north-east cell, straight on the first pass
    for (let side = 0; side < HELIX_SIDES; side++) {
      // two cells along the side, one level down between them, then the corner (the last side runs straight out)
      t.step()
      t.step(-1)
      if (side < HELIX_SIDES - 1) { t.step(); t.left() }
    }
    // out of the ring south: (0, zN + 3) is straight on the last pass
    t.step()
  } else {
    t.run(ringEast) // to x 1
    t.step() // x 0: the north-west corner
    t.left()
  }
  // the return south to the corner before the station (the circuit closes on cell 0)
  while (t.z < -1) t.step()
  if (t.x !== 0 || t.z !== -1 || t.level !== APPROACH) throw new Error(`rollercoaster: the circuit does not close (${t.x} ${t.z} level ${t.level})`)
  // the return: a pair of boosters in the middle of a long flat run
  return { cells: t.cells, stop, core, helixTop }
}

/** Shapes from the neighbours along the circuit. Throws on a U-turn or a slope in a curve. Pure. */
export function circuitShapes (cells: readonly { x: number, z: number, level: number }[]): RailShape[] {
  const n = cells.length
  return cells.map((c, i) => {
    const a = cells[(i - 1 + n) % n]!
    const b = cells[(i + 1) % n]!
    const da = dirTo(c, a)
    const db = dirTo(c, b)
    if (!da || !db) throw new Error(`rail ${i}: neighbours not beside it`)
    const up = a.level === c.level + 1 ? da : b.level === c.level + 1 ? db : null
    const s = shapeBetween(da, db, up)
    if (!s) throw new Error(`rail ${i}: no rail shape joins ${da} and ${db}${up ? ` rising ${up}` : ''}`)
    return s
  })
}

// ------------------------------------------------------------------ the design

type XYZ = { x: number, y: number, z: number }

export interface CoasterDesign extends VoxelDesign {
  options: CoasterOptions
  /** The circuit in travel order, grid cells. */
  track: TrackCell[]
  /** Index into `track` of the rail the cart rests on at the station (brake 2). */
  stop: number
  /** The button cell beside the stop. */
  button: XYZ
  /** Where a rider stands to get in (on the platform beside the stop). */
  boarding: XYZ
  /** Heights above the station track: the lift's top, the helix's top. */
  heights: { lift: number, helix: number }
}

/** Paints the rollercoaster. Pure and deterministic. */
export function designCoaster (raw: Partial<CoasterOptions> = {}): CoasterDesign {
  const o = coasterOptions(raw)
  const th = THEMES[o.theme]
  const lay = coasterLayout(o)
  const shapes = circuitShapes(lay.cells)
  const xs = lay.cells.map(c => c.x)
  const zs = lay.cells.map(c => c.z)
  const minX = Math.min(...xs)
  const minZ = Math.min(...zs)
  const M = 1 // margin round the track
  const ox = M - minX
  const oz = M - minZ
  const W = Math.max(...xs) - minX + 1 + 2 * M
  const platform = 2 // platform rows south of the station track
  const D = Math.max(...zs) - minZ + 1 + 2 * M + platform
  const gl = 1 // the ground layer (beds of the ground track, the platform); layer 0 is the footing
  const top = Math.max(...lay.cells.map(c => c.level))
  const H = gl + 1 + top + 3
  const g = new Grid(W, H, D)
  const railY = (level: number) => gl + 1 + level
  const track: TrackCell[] = lay.cells.map((c, i) => {
    const s = shapes[i]!
    const kind = c.kind
    return { x: c.x + ox, y: railY(c.level), z: c.z + oz, level: c.level, kind, shape: s }
  })
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`
  // cells nothing may fill: the rails and two cells of air over each (the rider's body)
  const reserved = new Set<string>()
  for (const r of track) for (let dy = 0; dy <= 2; dy++) reserved.add(key(r.x, r.y + dy, r.z))
  const free = (x: number, y: number, z: number) => !reserved.has(key(x, y, z)) && g.get(x, y, z) === ''
  const footing = (x: number, z: number) => { if (g.get(x, 0, z) === '') g.set(x, 0, z, FOOTING) }

  // the rails, their beds (redstone under boosters), the air over them
  for (const r of track) {
    const block = r.kind === 'rail' ? RAIL : POWERED
    g.set(r.x, r.y, r.z, `${block}[shape=${r.shape}]`)
    g.set(r.x, r.y - 1, r.z, r.kind === 'booster' ? REDSTONE : th.bed)
    if (r.y - 1 === gl) footing(r.x, r.z)
  }
  for (const r of track) for (let dy = 1; dy <= 2; dy++) g.set(r.x, r.y + dy, r.z, 'air')
  // slopes: a second block under the higher rail of each step joins its bed to the next one's
  // (beds one level apart only touch at an edge): the slopes are staircases that stand by themselves
  const n = track.length
  for (let i = 0; i < n; i++) {
    const a = track[i]!
    for (const b of [track[(i + 1) % n]!, track[(i - 1 + n) % n]!]) {
      if (a.level !== b.level + 1) continue
      const y = a.y - 2
      if (y >= gl && free(a.x, y, a.z)) g.set(a.x, y, a.z, th.beam)
    }
  }
  // the helix's core: a column inside the ring up to its top bed, a lantern on top
  if (lay.core) {
    const cx = lay.core.x + ox
    const cz = lay.core.z + oz
    const coreTop = railY(lay.helixTop) - 1
    for (let x = cx; x <= cx + 1; x++) {
      for (let z = cz; z <= cz + 1; z++) {
        footing(x, z)
        for (let y = gl; y <= coreTop; y++) g.set(x, y, z, th.core)
      }
    }
    g.set(cx, coreTop + 1, cz, LANTERN)
  }
  // pillars: under every third elevated rail (and every corner), down to the ground, where the
  // column under the bed is clear of other track
  for (let i = 0; i < n; i++) {
    const r = track[i]!
    if (r.level <= 0) continue
    if (i % 3 !== 0 && !isCurve(r.shape)) continue
    let y = r.y - 2
    while (y >= gl && g.get(r.x, y, r.z) !== '' && !reserved.has(key(r.x, y, r.z))) y-- // under the beam
    let clear = true
    for (let yy = y; yy >= gl; yy--) if (!free(r.x, yy, r.z)) clear = false
    if (!clear) continue
    for (let yy = y; yy >= gl; yy--) g.set(r.x, yy, r.z, yy === gl ? th.bed : th.pillar)
    footing(r.x, r.z)
  }

  // the station: platform south of the track from the approach to the boosters, the button
  // beside the stop, posts and a roof over the flat part, a lantern under it
  const st = track[lay.stop]!
  const sz = st.z
  const px0 = track[1]!.x
  const px1 = track[lay.stop + 4]!.x
  for (let x = px0 - 1; x <= px1 + 1; x++) {
    for (let z = sz + 1; z <= sz + platform; z++) {
      g.set(x, gl, z, z === sz + platform ? th.edge : th.platform)
      footing(x, z)
      for (let y = gl + 1; y <= gl + 3; y++) if (g.get(x, y, z) === '') g.set(x, y, z, 'air')
    }
  }
  const button = { x: st.x, y: gl + 1, z: sz + 1 }
  g.set(button.x, button.y, button.z, `${BUTTON}[face=floor]`)
  if (o.station) {
    const rx0 = st.x
    const rx1 = px1 + 1
    const roofY = gl + 4
    const roofZ0 = sz - 1
    const roofZ1 = sz + platform
    for (const x of [rx0, rx1]) {
      for (const z of [roofZ0, roofZ1]) {
        footing(x, z)
        if (z === roofZ0) g.set(x, gl, z, th.platform)
        for (let y = gl + 1; y < roofY; y++) g.set(x, y, z, th.post)
      }
    }
    for (let x = rx0; x <= rx1; x++) for (let z = roofZ0; z <= roofZ1; z++) if (!reserved.has(key(x, roofY, z))) g.set(x, roofY, z, th.roof)
  }
  // lanterns standing at both ends of the platform's outer edge (a hanging one would wait for the roof)
  for (const x of [px0 - 1, px1]) g.set(x, gl + 1, sz + platform, LANTERN)
  return {
    options: o,
    width: W,
    depth: D,
    height: H,
    cells: g.cells,
    palette: g.palette,
    groundLayer: gl,
    track,
    stop: lay.stop,
    button,
    boarding: { x: st.x + 1, y: gl + 1, z: sz + 1 },
    heights: { lift: o.height, helix: lay.helixTop }
  }
}

// ------------------------------------------------------------------ validation

export interface CoasterCheck {
  ok: boolean
  problems: string[]
  rails: number
  boosters: number
  brakes: number
}

const NEIGH6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const

/**
 * The rules that make the track ride: one closed circuit, every rail joined to the one before
 * and after it and to nothing else (so vanilla gives it the drawn shape in any placement order),
 * slopes of one block per block only on straights and with straight rails at their top, no
 * valleys, curves flat, a solid bed under every rail, a redstone block under every booster, no
 * power reaching the brakes but the button, the button beside the stop, two cells of air over
 * every rail, no water or lava, and every block held to the ground and placeable bottom-up
 * (rails, the button and lanterns don't count as something to build on). Pure.
 */
export function validateCoaster (d: CoasterDesign, site?: { width: number, depth: number }): CoasterCheck {
  const problems: string[] = []
  const v = viewOf(d, COASTER_MATERIALS)
  const at = (x: number, y: number, z: number) => v.at(x, y, z)
  const t = d.track
  const n = t.length
  if (site && (d.width > site.width || d.depth > site.depth)) problems.push(`footprint ${d.width}x${d.depth} does not fit the site ${site.width}x${site.depth}`)
  // the circuit
  const pos = new Map<string, number>()
  for (let i = 0; i < n; i++) {
    const c = t[i]!
    const k = `${c.x},${c.y},${c.z}`
    if (pos.has(k)) problems.push(`rail ${i} on rail ${pos.get(k)}`)
    pos.set(k, i)
  }
  for (let i = 0; i < n; i++) {
    const c = t[i]!
    const a = t[(i - 1 + n) % n]!
    const b = t[(i + 1) % n]!
    if (!dirTo(c, a) || !dirTo(c, b) || Math.abs(a.level - c.level) > 1 || Math.abs(b.level - c.level) > 1) { problems.push(`rail ${i} is not joined to its neighbours`); continue }
    const higher = [a, b].filter(x => x.level === c.level + 1).length
    if (higher > 1) problems.push(`rail ${i} sits in a one-block valley`)
    // the shape painted is the shape the neighbours make
    const k = at(c.x, c.y, c.z)
    if (!k.includes(`shape=${c.shape}`)) problems.push(`rail ${i}: painted ${k}, drawn ${c.shape}`)
    // slopes only on straights, curves flat, the top of a slope straight
    if (isAscending(c.shape) && dirTo(c, a) !== OPP[dirTo(c, b)!]) problems.push(`rail ${i} slopes in a curve`)
    if (isCurve(c.shape) && (a.level > c.level || b.level > c.level)) problems.push(`curve ${i} is not flat`)
    for (const x of [a, b]) if (x.level === c.level - 1 && isCurve(c.shape)) problems.push(`curve ${i} is the top of a slope`)
    // powered rails don't curve
    if (c.kind !== 'rail' && isCurve(c.shape)) problems.push(`powered rail ${i} in a curve`)
    // the bed
    const under = at(c.x, c.y - 1, c.z)
    if (under === '' || under === 'air' || NOT_SUPPORT.test(nameOf(under))) problems.push(`rail ${i} has no block under it`)
    if (c.kind === 'booster' && nameOf(under) !== REDSTONE) problems.push(`booster ${i} has no redstone block under it`)
    if (c.kind !== 'booster' && nameOf(under) === REDSTONE) problems.push(`rail ${i} lies on a redstone block`)
    // head room for the rider
    for (let dy = 1; dy <= 2; dy++) if (at(c.x, c.y + dy, c.z) !== 'air') problems.push(`rail ${i}: ${at(c.x, c.y + dy, c.z) || 'nothing set'} ${dy} over it`)
    // nothing that could join it but its two neighbours: no rail beside it, one up or one down
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      for (let dy = -1; dy <= 1; dy++) {
        const j = pos.get(`${c.x + dx},${c.y + dy},${c.z + dz}`)
        if (j === undefined) continue
        if (j !== (i + 1) % n && j !== (i - 1 + n) % n) problems.push(`rail ${i} could join rail ${j} beside it`)
      }
    }
    // no fluids beside
    for (const [dx, dy, dz] of NEIGH6) if (/water|lava/.test(at(c.x + dx, c.y + dy, c.z + dz))) problems.push(`rail ${i} next to a fluid`)
  }
  // the brakes: no redstone block or booster next to them, no powered rail chain from a booster
  const brakes = t.map((c, i) => ({ c, i })).filter(x => x.c.kind === 'brake')
  for (const { c, i } of brakes) {
    for (const [dx, dy, dz] of NEIGH6) if (nameOf(at(c.x + dx, c.y + dy, c.z + dz)) === REDSTONE) problems.push(`brake ${i} is powered by a redstone block`)
    for (const j of [(i + 1) % n, (i - 1 + n) % n]) if (t[j]!.kind === 'booster') problems.push(`brake ${i} is joined to booster ${j}: its power runs into the brake`)
  }
  if (t[d.stop]?.kind !== 'brake' || !isAscending(t[d.stop]!.shape)) problems.push('the stop is not a brake on a slope')
  const b = d.button
  if (!/_button\[.*face=floor/.test(at(b.x, b.y, b.z))) problems.push('no button at the stop')
  else {
    const st = t[d.stop]!
    if (Math.abs(b.x - st.x) + Math.abs(b.y - st.y) + Math.abs(b.z - st.z) !== 1) problems.push('the button is not beside the stop')
    if (!at(b.x, b.y - 1, b.z) || at(b.x, b.y - 1, b.z) === 'air') problems.push('the button has no block under it')
    for (let i = 0; i < n; i++) {
      const c = t[i]!
      if (c.kind === 'rail' || i === d.stop) continue
      if (Math.abs(b.x - c.x) + Math.abs(b.y - c.y) + Math.abs(b.z - c.z) === 1) problems.push(`the button also powers rail ${i}`)
    }
  }
  // fluids, falling blocks
  const names = [...new Set(d.palette.slice(2).map(nameOf))]
  for (const nm of names) if (/water|lava|(^|_)sand$|gravel|concrete_powder/.test(nm)) problems.push(`the design uses ${nm}`)
  // held and bottom-up, with the rails, the button and the lanterns as nothing to build on
  const cells = new Uint16Array(d.cells)
  for (let i = 0; i < cells.length; i++) if (NOT_SUPPORT.test(nameOf(d.palette[cells[i]!]!))) cells[i] = 0
  const bare = { ...d, cells }
  const bv = viewOf(bare, COASTER_MATERIALS)
  const floating = floatingBlocks(bare, bv)
  if (floating) problems.push(`${floating} blocks float`)
  const hanging = hangingBlocks(bare, bv)
  if (hanging) problems.push(`${hanging} blocks have nothing under or beside them to build on`)
  // lanterns: hanging under a block or standing on one
  for (let y = 0; y < d.height; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        const k = at(x, y, z)
        if (!k.startsWith(LANTERN)) continue
        const hold = k.includes('hanging=true') ? at(x, y + 1, z) : at(x, y - 1, z)
        if (!hold || hold === 'air' || NOT_SUPPORT.test(nameOf(hold))) problems.push(`lantern at ${x} ${y} ${z} hangs on nothing`)
      }
    }
  }
  return {
    ok: !problems.length,
    problems,
    rails: t.filter(c => c.kind === 'rail').length,
    boosters: t.filter(c => c.kind === 'booster').length,
    brakes: brakes.length
  }
}

// ------------------------------------------------------------------ counts, blueprint, previews

/** Blocks by name (footing counted apart, not in the total), and totals. Pure. */
export function coasterCounts (d: CoasterDesign): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  return blockCounts(d, FOOTING)
}

/** Seconds per lap for the description, rough: track length at 6 blocks a second. */
const roughLap = (d: CoasterDesign) => Math.round(d.track.length / 6)

/** The design as a Blueprint for the builder (the station on the south side as drawn, site "here"). Pure. */
export function coasterBlueprint (d: CoasterDesign, name = 'rollercoaster'): Blueprint {
  const o = d.options
  const parts = [`a ${o.height}-block lift hill`, `a ${o.height - d.heights.helix}-block drop`, o.helix && 'a square helix of one and a half turns', o.station ? 'a station with a roof' : 'a station platform'].filter(Boolean).join(', ')
  return voxelBlueprint(d, {
    name,
    description: `Rollercoaster ${d.width}x${d.depth}, ${d.height} high: ${d.track.length} rails in one circuit, ${parts}; ride a minecart from the stop, press the button, about ${roughLap(d)} s a lap`,
    meta: { tags: ['rollercoaster', 'minecart', 'rail', 'ride', 'redstone', 'decoration'], style: o.theme, source: 'designed (rollercoasterPlan)' },
    footing: { role: FOOTING, default: 'smooth_stone', accept: FOOTING_ACCEPT },
    // the button and the lanterns after the blocks they sit on and hang from
    kind: b => (/_button$|^lantern$/.test(b) ? 'attachment' : 'block')
  })
}

const glyph = (key: string): string => {
  const n = nameOf(key)
  if (n === RAIL) {
    const s = /shape=([a-z_]+)/.exec(key)?.[1] ?? ''
    return s.startsWith('ascending') ? '/' : s === 'north_south' ? '|' : s === 'east_west' ? '-' : '+'
  }
  if (n === POWERED) return 'P'
  if (n === REDSTONE) return 'r'
  if (/_button$/.test(n)) return 'b'
  if (n === LANTERN) return '*'
  if (/_slab$/.test(n)) return '_'
  if (n === FOOTING) return ' '
  return '#'
}

/** Top view: the highest block of each column, north at the top. Pure. */
export function coasterTopView (d: CoasterDesign): string { return topView(d, glyph) }

/** Side view from the south: the southernmost block of each x and height, top row first. Pure. */
export function coasterSideView (d: CoasterDesign): string { return frontView(d, glyph) }

export const COASTER_LEGEND = '- | rail, + curve, / slope, P powered rail, r redstone block, b button, * lantern, _ roof, # bed, beam, pillar, platform'
