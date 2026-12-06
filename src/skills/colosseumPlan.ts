// Colosseum: a parametric Roman amphitheatre after the Flavian Amphitheatre, as pure data. An
// elliptical plan on a stepped stylobate; an outer facade of three arcaded storeys framed by
// engaged half-columns (plain Tuscan below, Ionic in the middle, Corinthian with white capitals
// above), an entablature and a cornice over each storey and a balustrade in the upper arches; an
// attic with pilasters, small square windows in every other bay and velarium masts on corbels;
// two vaulted ambulatories behind the open arches (stone piers, terracotta vault springers) with
// stairs between the storeys; four axial entrances with taller, wider arches (the south one is
// the main gate, framed in quartz) and passages straight through to the arena; the cavea: a
// marble-seated lower tier and a sandstone upper tier of stepped seats rising from the podium
// wall, with walkways between, vomitoria from the substructure onto the podium and the middle
// walkway, and a colonnade round the top walkway under a terrace; a sand arena inside a calcite
// podium wall. Knobs: the hypogeum (a grid of corridors under the arena with trapdoor lines in
// the floor and a stair down) and `ruined` (the east side of the outer ring broken down as on the
// real one). Light blocks hidden in floors and paving light every surface a mob could spawn on.
//
// Nothing here touches the game. `designColosseum` paints a voxel grid (src/skills/voxelPlan.ts),
// `validateColosseum` checks it (supported, sand on something, lit, reachable from the main gate,
// no place to stand that cannot be walked to, fits the site), `colosseumBlueprint` turns it into a Blueprint the big-build section loop
// executes, and `colosseumTopView` / `colosseumFrontView` print it. The generated design is
// registered as `colosseum` in colosseum.ts. Unit tests: test/colosseum.test.ts.
import type { Blueprint } from './blueprint.ts'
import {
  Grid, UNSET, nameOf, viewOf, gridView, lightUp, walkable, heldCells, floatingBlocks, lightAndWalk, blockCounts, voxelBlueprint, topView, frontView,
  unreachableAreas, unreachableProblem,
  type VoxelDesign, type Materials
} from './voxelPlan.ts'

// ------------------------------------------------------------------ options

export interface ColosseumOptions {
  /** Footprint, west-east and north-south (odd), steps and half-columns included. */
  width: number
  depth: number
  /** Layers at and under ground level that fill dips (natural ground already there counts). */
  footing: number
  /** Height of each of the three arcaded storeys. */
  storey: number
  /** Height of the attic, the fourth storey. */
  attic: number
  /** Podium wall height above the arena floor (the lowest walkway). */
  podium: number
  /** Width of one bay on the facade (arch and pier), in blocks. */
  bay: number
  /** Spacing of the light grid in the arena floor. */
  lightSpacing: number
  /** Corridors under the arena with trapdoor lines in the floor and a stair down. */
  hypogeum: boolean
  /** The east side of the outer ring broken down (the real one lost its south side). */
  ruined: boolean
  /** Velarium masts above the attic. */
  velarium: boolean
}

export const COLOSSEUM_DEFAULTS: ColosseumOptions = {
  width: 95,
  depth: 79,
  footing: 3,
  storey: 7,
  attic: 6,
  podium: 4,
  bay: 4.6,
  lightSpacing: 6,
  hypogeum: false,
  ruined: false,
  velarium: true
}

const odd = (n: number) => (n % 2 ? n : n + 1)
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** Ring widths from the outside in, for a footprint. */
function ringWidths (width: number) {
  const k = ((width - 1) / 2) / 47
  return { outer: Math.max(1, Math.round(2 * k)), amb1: Math.max(2, Math.round(3 * k)), inner: k >= 1.4 ? 2 : 1, amb2: Math.max(2, Math.round(2 * k)), back: 1 }
}
/** Rows of the cavea: podium walkway (2), lower seats, middle walkway (3), upper seats, top walkway (1). */
const caveaRows = (storey: number, podium: number) => 2 * storey - podium + 4
/** Arena half depth left over (north-south) once every ring is in. */
function arenaHalfDepth (o: Pick<ColosseumOptions, 'width' | 'depth' | 'storey' | 'podium'>): number {
  const r = ringWidths(o.width)
  return (o.depth - 1) / 2 - 2 - (r.outer + r.amb1 + r.inner + r.amb2 + r.back + caveaRows(o.storey, o.podium) + 1)
}

/**
 * The options with defaults; `scale` (0.75 to 1.5) grows or shrinks every size and height from
 * the defaults first, then explicit values win. The storey and podium shrink when the arena would
 * get too small. Pure.
 */
export function colosseumOptions (raw: Partial<ColosseumOptions> & { scale?: number } = {}): ColosseumOptions {
  const s = clamp(Number(raw.scale ?? 1) || 1, 0.75, 1.5)
  const d = COLOSSEUM_DEFAULTS
  const base: ColosseumOptions = {
    width: odd(Math.round(d.width * s)),
    depth: odd(Math.round(d.depth * s)),
    footing: d.footing,
    storey: Math.max(6, Math.round(d.storey * s)),
    attic: Math.max(5, Math.round(d.attic * s)),
    podium: Math.max(3, Math.round(d.podium * s)),
    bay: Math.max(4.2, d.bay * s),
    lightSpacing: d.lightSpacing,
    hypogeum: d.hypogeum,
    ruined: d.ruined,
    velarium: d.velarium
  }
  const out = { ...base }
  for (const k of Object.keys(base) as (keyof ColosseumOptions)[]) {
    const v = raw[k]
    if (v === undefined) continue
    if (k === 'hypogeum' || k === 'ruined' || k === 'velarium') out[k] = !!v
    else if (typeof v === 'number' && Number.isFinite(v)) (out as unknown as Record<string, number>)[k] = k === 'bay' ? v : Math.round(v)
  }
  out.width = odd(clamp(out.width, 71, 143))
  out.depth = odd(clamp(out.depth, 59, Math.min(119, out.width)))
  out.footing = clamp(out.footing, 1, 6)
  out.storey = clamp(out.storey, 6, 12)
  out.attic = clamp(out.attic, 4, 10)
  out.podium = clamp(out.podium, 3, Math.min(6, out.storey - 2))
  out.bay = clamp(out.bay, 4, 8)
  out.lightSpacing = clamp(out.lightSpacing, 3, 10)
  while (arenaHalfDepth(out) < 6 && out.storey > 6) out.storey--
  while (arenaHalfDepth(out) < 6 && out.podium > 3) out.podium--
  return out
}

// ------------------------------------------------------------------ materials

/** Every block the colosseum uses (sand only ever rests on a block). */
export const COLOSSEUM_BLOCKS = [
  'smooth_sandstone', 'cut_sandstone', 'chiseled_sandstone', 'sandstone', 'smooth_sandstone_stairs', 'sandstone_stairs',
  'smooth_sandstone_slab', 'sandstone_wall', 'stone_bricks', 'stone_brick_stairs', 'stone_brick_slab', 'smooth_stone', 'polished_granite',
  'granite_wall', 'terracotta', 'calcite', 'quartz_pillar', 'chiseled_quartz_block', 'smooth_quartz_stairs', 'sand',
  'ochre_froglight', 'spruce_fence', 'spruce_trapdoor'
] as const

/** The footing role: stone bricks where the ground dips, any natural ground already there counts. */
export const FOOTING = 'footing'
const FOOTING_ACCEPT = '^(stone_bricks|dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|moss_block|stone|granite|diorite|andesite|deepslate|tuff|calcite|gravel|sand|red_sand|sandstone|red_sandstone|clay|terracotta|cobblestone|mossy_cobblestone|dirt_path|farmland|snow_block)$'

const LIGHT = 'ochre_froglight'
const LIGHTS = new Set([LIGHT])
/** Blocks a light may replace when a surface needs light (full, opaque, part of the look). */
const LIGHT_HOSTS = new Set(['smooth_sandstone', 'cut_sandstone', 'sandstone', 'stone_bricks', 'smooth_stone', 'sand', 'calcite', 'polished_granite', 'terracotta'])
const GRAVITY = /(^|_)sand$|gravel|concrete_powder|^snow$|anvil|scaffolding|dragon_egg|pointed_dripstone|suspicious/
const THIN = /_wall$|_fence$|_trapdoor$|glass|^iron_bars$/

/** What the colosseum's blocks do: stairs and slabs let light through, mobs spawn on top halves only. */
export const COLOSSEUM_MATERIALS: Materials = {
  lights: LIGHTS,
  passes: k => { const n = nameOf(k); return THIN.test(n) || /_stairs$/.test(n) || (/_slab$/.test(n) && !k.includes('type=double')) },
  noSpawn: k => {
    const n = nameOf(k)
    if (THIN.test(n)) return true
    if (/_stairs$/.test(n)) return !k.includes('half=top')
    if (/_slab$/.test(n)) return k.includes('type=bottom')
    return false
  },
  noStand: k => /_wall$|_fence$/.test(nameOf(k))
}

// ------------------------------------------------------------------ the design

/** Rings from the outside in. */
const STEP = 0
const STYLO = 1
const OUTER = 2
const AMB1 = 3
const INNER = 4
const AMB2 = 5
const BACK = 6
const CAVEA = 7
const PODIUM = 8
const ARENA = 9

export interface ColosseumDesign extends VoxelDesign {
  options: ColosseumOptions
  /** Bays round the facade. */
  bays: number
  /** Arena size inside the podium wall (west-east, north-south). */
  arena: [number, number]
  /** Height of the roof walk above the ground floor. */
  roof: number
  /** Where a visitor starts (on the steps of the main gate) and the places they must reach (local). */
  start: { x: number, y: number, z: number }
  targets: { arena: XYZ, top: XYZ, roof: XYZ, hypogeum?: XYZ }
  /** Light blocks added to light surfaces the base layout left dark. */
  extraLights: number
}
type XYZ = { x: number, y: number, z: number }

/** Perimeter of an ellipse (Ramanujan). */
function perimeter (a: number, b: number): number {
  const h = ((a - b) / (a + b)) ** 2
  return Math.PI * (a + b) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h)))
}

type Facing = 'north' | 'south' | 'east' | 'west'
const cardinal = (dx: number, dz: number): Facing => (Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north'))
const smooth = (t: number) => t * t * (3 - 2 * t)

/** Paints the colosseum. Pure and deterministic: the same options give the same building. */
export function designColosseum (raw: Partial<ColosseumOptions> & { scale?: number } = {}): ColosseumDesign {
  const o = colosseumOptions(raw)
  const W = o.width
  const D = o.depth
  const cx = (W - 1) / 2
  const cz = (D - 1) / 2
  const A = cx - 2 // wall face, west-east half axis
  const B = cz - 2
  const rw = ringWidths(W)
  const Hs = o.storey
  const P = o.podium
  const cav = caveaRows(Hs, P)
  const bounds: number[] = [-2, -1, 0]
  for (const wdt of [rw.outer, rw.amb1, rw.inner, rw.amb2, rw.back, cav, 1]) bounds.push(bounds[bounds.length - 1]! + wdt)
  // bounds[t] is where ring t starts; bounds[ARENA] the arena
  const hy = o.hypogeum ? 5 : 0
  const F = o.footing
  const gl = F - 1 + hy
  const R0 = gl + 2 // y of the ground floor's walk level ("r = 0")
  const top = 3 * Hs + o.attic // roof walk, relative
  const mastTop = o.velarium ? top + 3 : top
  const H = R0 + mastTop + 2
  const g = new Grid(W, H, D)
  const put = (x: number, r: number, z: number, key: string) => g.set(x, R0 + r, z, key)
  const getR = (x: number, r: number, z: number) => g.get(x, R0 + r, z)

  // -------- per column: depth into the ring (w), position round it (s), bay and offset from the bay centre (u)
  const n = W * D
  const wv = new Float64Array(n)
  const sv = new Float64Array(n)
  const per = perimeter(A, B)
  const N = Math.max(32, 4 * Math.round(per / o.bay / 4))
  // arc length round the wall face from the south point, by angle
  const M = 4096
  const arc = new Float64Array(M + 1)
  for (let i = 1; i <= M; i++) {
    const t0 = Math.PI / 2 + ((i - 1) / M) * 2 * Math.PI
    const t1 = Math.PI / 2 + (i / M) * 2 * Math.PI
    arc[i] = arc[i - 1]! + Math.hypot(A * (Math.cos(t1) - Math.cos(t0)), B * (Math.sin(t1) - Math.sin(t0)))
  }
  const total = arc[M]!
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx
      const dz = z - cz
      const i = z * W + x
      if (dx === 0 && dz === 0) { wv[i] = B; sv[i] = 0; continue }
      const f = (w: number) => (dx * dx) / ((A - w) ** 2) + (dz * dz) / ((B - w) ** 2) - 1
      let lo = -8
      let hi = B - 1e-6
      if (f(lo) > 0) { wv[i] = -99; continue }
      for (let it = 0; it < 50; it++) { const mid = (lo + hi) / 2; if (f(mid) > 0) hi = mid; else lo = mid }
      const w = Math.round(((lo + hi) / 2) * 1e6) / 1e6
      wv[i] = w
      let phi = Math.atan2(dz / (B - w), dx / (A - w)) - Math.PI / 2
      phi = ((phi % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
      const p = (phi / (2 * Math.PI)) * M
      const j = Math.min(M - 1, Math.floor(p))
      sv[i] = (arc[j]! + (arc[j + 1]! - arc[j]!) * (p - j)) / total
    }
  }
  // rings, so that a thin ring always closes (no cell skips a ring next to its neighbour)
  const ring = new Int8Array(n).fill(-1)
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const i = z * W + x
      const w = wv[i]!
      if (w < bounds[0]! - 1e-6) continue
      let t = 0
      while (t + 1 < bounds.length && w >= bounds[t + 1]!) t++
      let minN = Infinity
      for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + ax
        const nz = z + az
        minN = Math.min(minN, nx < 0 || nz < 0 || nx >= W || nz >= D ? -99 : wv[nz * W + nx]!)
      }
      while (t > STYLO && minN < bounds[t - 1]!) t--
      ring[i] = t
    }
  }
  const sOf = (x: number, z: number) => sv[z * W + x]!
  const bayOf = (x: number, z: number) => ((Math.round(sOf(x, z) * N) % N) + N) % N
  /** Offset from the bay centre along the ring at this column, in blocks. */
  const uOf = (x: number, z: number) => {
    const s = sOf(x, z)
    const w = wv[z * W + x]!
    return (s * N - Math.round(s * N)) * perimeter(Math.max(1, A - w), Math.max(1, B - w)) / N
  }
  const bayArc = (w: number) => perimeter(Math.max(1, A - w), Math.max(1, B - w)) / N
  const axis = (k: number) => k % (N / 4) === 0
  const MAIN = 0 // the south bay
  const gateOf = (k: number) => (axis(k) ? (k === MAIN ? 1 : 0.5) : 0)
  /** How much wider an arch is than the others: the axial gates wider, their neighbours narrower so a pier stays between. */
  const widen = (k: number) => gateOf(k) - 0.9 * (gateOf((k + 1) % N) + gateOf((k + N - 1) % N))
  /** Offset from bay kc's centre line along the ring, in blocks (for cells of the next bays too). */
  const uFrom = (x: number, z: number, kc: number) => {
    let ds = sOf(x, z) * N - kc
    ds -= N * Math.round(ds / N)
    const w = wv[z * W + x]!
    return ds * perimeter(Math.max(1, A - w), Math.max(1, B - w)) / N
  }
  const inward = (x: number, z: number): Facing => { const w = wv[z * W + x]!; return cardinal(-(x - cx) / ((A - w) ** 2), -(z - cz) / ((B - w) ** 2)) }
  const outward = (x: number, z: number): Facing => { const w = wv[z * W + x]!; return cardinal((x - cx) / ((A - w) ** 2), (z - cz) / ((B - w) ** 2)) }
  /** The direction of increasing s (round the ring south, west, north, east) at a column. */
  const along = (x: number, z: number, dir: number): Facing => {
    const w = wv[z * W + x]!
    const a = A - w
    const b = B - w
    const th = Math.atan2((z - cz) / b, (x - cx) / a)
    return cardinal(-a * Math.sin(th) * dir, b * Math.cos(th) * dir)
  }
  const ringMid = (x: number, z: number, t: number) => Math.abs(wv[z * W + x]! - (bounds[t]! + bounds[t + 1]!) / 2) < 0.5
  const nextTo = (x: number, z: number, t: number) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([ax, az]) => { const nx = x + ax!; const nz = z + az!; return nx >= 0 && nz >= 0 && nx < W && nz < D && ring[nz * W + nx] === t })

  /** An arch: open below the springing at full width, then a round head. */
  const archOpen = (row: number, u: number, half: number, topRow: number) => {
    if (row < 0 || row > topRow || half <= 0) return false
    const spring = topRow - Math.ceil(half) + 1
    if (row <= spring) return Math.abs(u) <= half
    const h2 = half * half - (row - spring + 0.25) ** 2
    return h2 > 0 && Math.abs(u) <= Math.sqrt(h2)
  }
  const voussoir = (row: number, u: number, half: number, topRow: number) => {
    if (archOpen(row, u, half, topRow)) return false
    const spring = topRow - Math.ceil(half) + 1
    if (row < spring) return false
    return archOpen(row - 1, u, half, topRow) || archOpen(row, u + 1, half, topRow) || archOpen(row, u - 1, half, topRow) || archOpen(row - 1, u + 1, half, topRow) || archOpen(row - 1, u - 1, half, topRow)
  }

  const pierOuter = Math.max(1.2, 1.5 * (A / 45))
  const colHalf = 0.6 * Math.max(1, A / 45)
  const pierInner = 1.2
  const arcTop = Hs - 3 // highest open row of an arch
  const shafts = ['sandstone', 'cut_sandstone', 'calcite']
  const capitals = ['cut_sandstone', 'chiseled_sandstone', 'chiseled_quartz_block']
  const pillar = 'quartz_pillar[axis=y]'
  const stairs = (block: string, facing: Facing, half: 'bottom' | 'top' = 'bottom') => `${block}[facing=${facing},half=${half}]`
  const slabBottom = 'smooth_sandstone_slab[type=bottom]'
  // cavea profile: walk level (relative) and kind of each row from the podium out
  const rowH: number[] = []
  const rowSeat: boolean[] = []
  rowH.push(P, P); rowSeat.push(false, false)
  for (let h = P + 1; h < Hs; h++) { rowH.push(h); rowSeat.push(true) }
  rowH.push(Hs, Hs, Hs); rowSeat.push(false, false, false)
  for (let h = Hs + 1; h < 2 * Hs; h++) { rowH.push(h); rowSeat.push(true) }
  rowH.push(2 * Hs); rowSeat.push(false)
  const midWalk = rowH.indexOf(Hs) + 1
  const rowOf = (x: number, z: number) => clamp(Math.ceil(bounds[PODIUM]! - wv[z * W + x]!) - 1, 0, cav - 1)
  const S = o.lightSpacing
  const am = (v: number, m: number) => ((Math.round(Math.abs(v)) % m) + m) % m

  // -------- 1. the rings, column by column
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const t = ring[z * W + x]!
      if (t < 0) continue
      const w = wv[z * W + x]!
      const k = bayOf(x, z)
      const u = uOf(x, z)
      const isAxis = axis(k)
      const gate = widen(k)
      for (let y = Math.max(0, gl - F + 1); y <= gl; y++) g.set(x, y, z, FOOTING)
      if (t === STEP) { put(x, -1, z, stairs('stone_brick_stairs', inward(x, z))); continue }
      if (t === STYLO) {
        // the stylobate, with a light set in it before every other arch
        put(x, -1, z, k % 2 === 0 && Math.abs(u) < 0.5 ? LIGHT : 'smooth_stone')
        const half = (bayArc(0) - pierOuter) / 2
        // an engaged half-column on the middle of each pier (the rest of the pier is the flat wall behind);
        // on the ground floor the gates are wider, the main one framed in quartz
        const columnAt = (h: number) => Math.abs(u) > h && Math.abs(u) > bayArc(0) / 2 - colHalf
        const column = columnAt(half)
        const quartz = Math.abs(u) > half + gate && (k === MAIN || (k === 1 && u < 0) || (k === N - 1 && u > 0))
        for (let st = 0; st < 3; st++) {
          const b = st * Hs
          if (quartz && st === 0 ? true : columnAt(st === 0 ? half + gate : half)) {
            const shaft = quartz && st === 0 ? pillar : shafts[st]!
            put(x, b, z, st === 0 ? (quartz ? 'chiseled_quartz_block' : 'stone_bricks') : 'smooth_sandstone')
            for (let i = 1; i <= Hs - 3; i++) put(x, b + i, z, shaft)
            put(x, b + Hs - 2, z, quartz && st === 0 ? 'chiseled_quartz_block' : capitals[st]!)
          } else if (st > 0) {
            put(x, b, z, slabBottom)
          }
          put(x, b + Hs - 1, z, 'cut_sandstone')
        }
        // attic: pilasters, a plinth between them, corbels and masts, the cornice and a parapet
        const a0 = 3 * Hs
        put(x, a0, z, column ? 'smooth_sandstone' : slabBottom)
        if (column) {
          for (let i = 1; i <= o.attic - 3; i++) put(x, a0 + i, z, 'smooth_sandstone')
          put(x, a0 + o.attic - 2, z, 'calcite')
        }
        put(x, top - 1, z, 'cut_sandstone')
        put(x, top, z, 'sandstone_wall')
        if (o.velarium && k % 2 === 1 && Math.abs(u) < 0.5) {
          put(x, a0 + 1, z, stairs('smooth_sandstone_stairs', inward(x, z), 'top'))
          for (let r = a0 + 2; r <= mastTop; r++) put(x, r, z, 'spruce_fence')
        }
        continue
      }
      if (t === OUTER) {
        put(x, -1, z, 'stone_bricks')
        const outerLayer = w < bounds[OUTER]! + rw.outer / 2 || rw.outer === 1
        for (let st = 0; st < 3; st++) {
          const b = st * Hs
          const half = (bayArc(w) - pierOuter) / 2 + (st === 0 ? gate : 0)
          const topRow = st === 0 && k === MAIN ? Hs - 2 : arcTop
          for (let i = 0; i < Hs; i++) {
            let key: string
            if (archOpen(i, u, half, topRow)) key = st > 0 && i === 0 && outerLayer ? 'sandstone_wall' : 'air'
            else if (voussoir(i, u, half, topRow)) key = Math.abs(u) < 0.5 && archOpen(i - 1, u, half, topRow) ? 'chiseled_sandstone' : 'cut_sandstone'
            else key = 'smooth_sandstone'
            put(x, b + i, z, key)
          }
        }
        const a0 = 3 * Hs
        const win = Math.max(1, Math.round(W / 95))
        // the sill under a window is an upside-down stair (flush outside): the window is not a ledge
        const inWindow = k % 2 === 0 && Math.abs(u) < win / 2
        for (let i = 0; i < o.attic; i++) {
          const window = inWindow && i >= 2 && i < 3 + win
          put(x, a0 + i, z, window ? 'air' : inWindow && i === 1 ? stairs('smooth_sandstone_stairs', outward(x, z), 'top') : 'smooth_sandstone')
        }
        continue
      }
      if (t === AMB1) {
        put(x, -1, z, ringMid(x, z, AMB1) && Math.abs(u) < 0.5 && k % 2 === 0 ? LIGHT : 'stone_bricks')
        for (let st = 0; st < 3; st++) {
          const b = st * Hs
          for (let i = 0; i < Hs - 1; i++) put(x, b + i, z, 'air')
          if (nextTo(x, z, OUTER) || nextTo(x, z, INNER)) put(x, b + Hs - 2, z, 'terracotta')
          put(x, b + Hs - 1, z, ringMid(x, z, AMB1) && Math.abs(u) < 0.5 && k % 2 === 0 ? LIGHT : 'stone_bricks')
        }
        for (let i = 0; i < o.attic - 1; i++) put(x, 3 * Hs + i, z, 'air')
        put(x, top - 1, z, ringMid(x, z, AMB1) && Math.abs(u) < 0.5 && k % 2 === 0 ? LIGHT : 'smooth_sandstone')
        continue
      }
      if (t === INNER) {
        put(x, -1, z, 'stone_bricks')
        for (let st = 0; st < 3; st++) {
          const b = st * Hs
          const half = (bayArc(w) - pierInner) / 2 + (st === 0 ? gate : 0)
          for (let i = 0; i < Hs; i++) {
            let key = 'stone_bricks'
            if (archOpen(i, u, half, arcTop)) key = 'air'
            else if (voussoir(i, u, half, arcTop)) key = 'terracotta'
            put(x, b + i, z, key)
          }
        }
        for (let i = 0; i < o.attic; i++) put(x, 3 * Hs + i, z, k % 2 === 1 && Math.abs(u) <= 0.8 && i < 3 ? 'air' : i === o.attic - 1 ? 'smooth_sandstone' : 'sandstone')
        put(x, top, z, 'sandstone_wall')
        continue
      }
      if (t === AMB2) {
        const lit = Math.abs(u) < 0.5 && k % 2 === 1 && w < bounds[AMB2]! + 1
        put(x, -1, z, lit ? LIGHT : 'stone_bricks')
        for (let st = 0; st < 3; st++) {
          const b = st * Hs
          for (let i = 0; i < Hs - 1; i++) put(x, b + i, z, 'air')
          put(x, b + Hs - 1, z, lit ? LIGHT : st === 2 ? 'smooth_sandstone' : 'stone_bricks')
        }
        continue
      }
      if (t === BACK) {
        put(x, -1, z, 'stone_bricks')
        for (let r = 0; r < 2 * Hs; r++) put(x, r, z, 'stone_bricks')
        // doorways into the substructure from the ground floor, every other bay
        if (k % 2 === 0 && !isAxis && Math.abs(u) <= 0.8) for (let r = 0; r < 3; r++) put(x, r, z, 'air')
        // the colonnade round the top walkway, a lintel under the terrace and its parapet
        const halfC = (bayArc(w) - 1) / 2
        for (let r = 2 * Hs; r < 3 * Hs - 1; r++) put(x, r, z, Math.abs(u) > halfC ? pillar : 'air')
        put(x, 3 * Hs - 1, z, 'cut_sandstone')
        put(x, 3 * Hs, z, 'sandstone_wall')
        continue
      }
      if (t === CAVEA) {
        put(x, -1, z, 'stone_bricks')
        const row = rowOf(x, z)
        const h = rowH[row]!
        for (let r = 0; r <= h - 3; r++) put(x, r, z, 'air')
        put(x, h - 2, z, 'sandstone')
        const lit = !rowSeat[row] && (row === 1 || row === midWalk || row === cav - 1) && Math.abs(u) < 0.5 && k % 2 === 0
        if (rowSeat[row]) put(x, h - 1, z, stairs(h <= Hs ? 'smooth_quartz_stairs' : 'sandstone_stairs', outward(x, z)))
        else put(x, h - 1, z, lit ? LIGHT : 'cut_sandstone')
        put(x, h, z, 'air')
        put(x, h + 1, z, 'air')
        continue
      }
      if (t === PODIUM) {
        put(x, -1, z, 'stone_bricks')
        for (let r = 0; r < P - 1; r++) put(x, r, z, 'calcite')
        put(x, P - 1, z, 'polished_granite')
        put(x, P, z, 'granite_wall')
        continue
      }
      // the arena: sand with a light grid, clear above
      put(x, -1, z, am(x - cx, S) === 0 && am(z - cz, S) === 0 ? LIGHT : 'sand')
      for (let r = 0; r < 4; r++) put(x, r, z, 'air')
    }
  }

  // -------- 2. vomitoria and the axial passages through the substructure
  const gh = P - 1 // passage height under the podium walkway
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const t = ring[z * W + x]!
      if (t !== CAVEA && t !== BACK) continue
      const row = t === CAVEA ? rowOf(x, z) : cav
      const k0 = Math.round(sOf(x, z) * N)
      for (const kc of [k0 - 1, k0, k0 + 1].map(k => ((k % N) + N) % N)) {
        if (axis(kc) || kc % 2) continue
        const u = Math.abs(uFrom(x, z, kc))
        if (kc % 4 === 2 && u <= 1 && t === CAVEA && row >= 2 && row <= P + 1) {
          // lower vomitorium: from the substructure floor up onto the podium walkway
          const walk = P + 2 - row
          for (let r = 0; r < walk - 1; r++) put(x, r, z, 'stone_bricks')
          put(x, walk - 1, z, stairs('stone_brick_stairs', inward(x, z)))
          for (let r = walk; r <= walk + 2; r++) put(x, r, z, 'air')
        }
        if (kc % 4 === 0) {
          // middle vomitorium: from the second storey's inner ambulatory onto the middle walkway
          if (t === BACK && u <= 1) for (let r = Hs; r < Hs + 3; r++) put(x, r, z, 'air')
          if (t === CAVEA && rowH[row]! > Hs) {
            if (u <= 1) {
              put(x, Hs - 1, z, 'stone_bricks')
              for (let r = Hs; r < Hs + 3; r++) put(x, r, z, 'air')
            } else if (u <= 2) {
              for (let r = Hs - 1; r < Hs + 3; r++) if (getR(x, r, z) === 'air') put(x, r, z, 'stone_bricks')
            }
          }
        }
      }
    }
  }
  // the axial passages: straight through the substructure to the arena, walled, under a ceiling;
  // where the hollow under the seats is above it, the ceiling and the wall tops are slabs (flush
  // below): not a floor up there that nobody can get to
  const cap = (x: number, z: number) => getR(x, gh + 1, z) === 'air' && getR(x, gh + 2, z) === 'air' ? 'stone_brick_slab[type=bottom]' : 'stone_bricks'
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const t = ring[z * W + x]!
      if (t !== BACK && t !== CAVEA && t !== PODIUM) continue
      const dx = Math.abs(x - cx)
      const dz = Math.abs(z - cz)
      const ns = dx <= dz * (A / B)
      const off = ns ? dx : dz
      const half = ns && z > cz ? 2 : 1
      if (off <= half) {
        for (let r = 0; r < gh; r++) put(x, r, z, 'air')
        if (t === CAVEA && getR(x, gh, z) === 'air') put(x, gh, z, cap(x, z))
      } else if (off === half + 1 && t === CAVEA) {
        for (let r = 0; r <= gh; r++) if (getR(x, r, z) === 'air') put(x, r, z, r === gh ? cap(x, z) : 'stone_bricks')
      }
    }
  }

  // -------- 3. stairs between the storeys, in the ambulatories (pairs mirrored west to east)
  const flight = (t: number, sc: number, dir: number, base: number, rise: number, keep?: (x: number, z: number) => boolean) => {
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        if (ring[z * W + x] !== t || keep?.(x, z)) continue
        let ds = sOf(x, z) - sc
        ds -= Math.round(ds)
        const w = wv[z * W + x]!
        const a = dir * ds * perimeter(A - w, B - w) + rise / 2
        if (a < 0 || a >= rise) continue
        const j = Math.floor(a) + 1
        for (let r = base; r < base + j - 1; r++) put(x, r, z, 'stone_bricks')
        put(x, base + j - 1, z, stairs('stone_brick_stairs', along(x, z, dir)))
        for (let r = base + j; r <= base + j + 2; r++) put(x, r, z, 'air')
      }
    }
  }
  for (const [sc, dir] of [[0.125, 1], [0.875, -1]] as const) flight(AMB2, sc, dir, 0, Hs)
  for (const [sc, dir] of [[0.375, 1], [0.625, -1]] as const) flight(AMB2, sc, dir, Hs, Hs)
  for (const [sc, dir] of [[0.0625, 1], [0.9375, -1]] as const) flight(AMB2, sc, dir, 2 * Hs, Hs)
  // up to the roof: where the outer wall is one block thick its top does not join round the
  // stairwell (its cells meet only at corners), so the flight keeps a ledge along it
  const ledge = rw.outer === 1 ? (x: number, z: number) => nextTo(x, z, OUTER) : undefined
  for (const [sc, dir] of [[0.4375, 1], [0.5625, -1]] as const) flight(AMB1, sc, dir, 3 * Hs, o.attic, ledge)

  // -------- 4. the hypogeum: corridors under the arena, trapdoor lines in the floor, a stair down
  let hypoTarget: XYZ | undefined
  if (o.hypogeum) {
    const inside = (x: number, z: number) => ring[z * W + x] === ARENA && wv[z * W + x]! >= bounds[ARENA]! + 1
    const fl = gl - 4
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        if (ring[z * W + x] !== ARENA) continue
        for (let y = 0; y <= gl - F; y++) g.set(x, y, z, FOOTING)
        if (!inside(x, z)) { for (let y = fl; y <= gl; y++) g.set(x, y, z, 'stone_bricks'); continue }
        const dz = Math.abs(z - cz)
        const dx = Math.abs(x - cx)
        const wallRow = dz % 4 === 3 && dx % 8 >= 2
        g.set(x, fl, z, 'stone_bricks')
        for (let y = fl + 1; y < gl; y++) g.set(x, y, z, wallRow ? 'stone_bricks' : 'air')
        g.set(x, gl, z, 'stone_bricks')
        const trap = !wallRow && (dz === 0 || (dz % 4 === 1 && dz >= 5))
        if (trap && inside(x + 1, z) && inside(x - 1, z)) { g.set(x, gl + 1, z, 'spruce_trapdoor[facing=north,half=top,open=false]'); g.set(x, gl, z, 'air') }
      }
    }
    // the stair down at the east end of the central corridor
    let xe = Math.round(cx)
    while (inside(xe + 1, Math.round(cz))) xe++
    for (let j = 0; j <= 4; j++) {
      const x = xe - j
      const walk = gl + 1 - j
      for (let dz = -1; dz <= 1; dz++) {
        const z = Math.round(cz) + dz
        for (let y = fl + 1; y < walk - 1; y++) g.set(x, y, z, 'stone_bricks')
        g.set(x, walk - 1, z, stairs('stone_brick_stairs', 'east'))
        for (let y = walk; y <= R0 + 1; y++) g.set(x, y, z, 'air')
      }
      for (const dz of [-2, 2]) g.set(x, R0, Math.round(cz) + dz, 'granite_wall')
    }
    for (let dz = -2; dz <= 2; dz++) g.set(xe - 5, R0, Math.round(cz) + dz, 'granite_wall')
    hypoTarget = { x: Math.round(cx), y: fl + 1, z: Math.round(cz) }
  }

  // -------- 5. ruined: the east side of the outer ring broken down to stubs, the inner arcade to the second storey
  if (o.ruined) {
    const c = 0.75
    const spanO = 0.11
    const spanI = 0.07
    const jitter = (k: number) => (((k * 7919) % 5) + 5) % 5 - 2
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const t = ring[z * W + x]!
        if (t < STYLO || t > INNER) continue
        const ds = Math.abs(sOf(x, z) - c)
        let cut: number
        if (t === INNER) {
          if (ds >= spanI) continue
          cut = Math.round(2 * Hs + (top - 2 * Hs) * smooth(ds / spanI)) + jitter(bayOf(x, z)) + ((x + z) % 2)
        } else {
          if (ds >= spanO) continue
          cut = Math.round(1 + (top + 4) * smooth(ds / spanO)) + jitter(bayOf(x, z)) + ((x * 3 + z) % 2)
          if (t === STYLO) cut -= 1
        }
        cut = Math.max(0, cut)
        for (let r = cut; R0 + r < H; r++) g.cells[g.idx(x, R0 + r, z)] = UNSET
      }
    }
    // what the cut left hanging (an arch head over an opening whose piers went lower) falls too
    const held = heldCells({ width: W, depth: D, height: H, cells: g.cells, palette: g.palette, groundLayer: gl }, gridView(g, gl, COLOSSEUM_MATERIALS))
    for (let i = 0; i < g.cells.length; i++) if (g.cells[i]! >= 2 && !held[i]) g.cells[i] = UNSET
  }
  // -------- 6. light every surface a mob could spawn on and every cell a visitor can walk to
  const xc = Math.round(cx)
  const firstZ = (pred: (z: number) => boolean) => { for (let z = 0; z < D; z++) if (pred(z)) return z; return 0 }
  const start = { x: xc, y: R0, z: D - 1 - firstZ(z => ring[(D - 1 - z) * W + xc] === STEP) }
  const reachable: XYZ[] = []
  for (const i of walkable(gridView(g, gl, COLOSSEUM_MATERIALS), start)) {
    const x = i % W
    const rest = (i - x) / W
    const z = rest % D
    if (ring[z * W + x]! >= 0) reachable.push({ x, y: (rest - z) / D, z })
  }
  const extraLights = lightUp(g, gl, COLOSSEUM_MATERIALS, LIGHT_HOSTS, () => LIGHT, reachable)

  // targets: the arena centre, the top walkway and the roof walk on the north axis
  const zTop = firstZ(z => ring[z * W + xc] === CAVEA && rowOf(xc, z) === cav - 1)
  const zRoof = firstZ(z => ring[z * W + xc] === AMB1)
  const arenaW = 2 * Math.floor(A - bounds[ARENA]!) + 1
  const arenaD = 2 * Math.floor(B - bounds[ARENA]!) + 1
  return {
    options: o,
    width: W,
    depth: D,
    height: H,
    cells: g.cells,
    palette: g.palette,
    groundLayer: gl,
    bays: N,
    arena: [arenaW, arenaD],
    roof: top,
    start,
    targets: {
      arena: { x: xc, y: R0, z: Math.round(cz) },
      top: { x: xc, y: R0 + 2 * Hs, z: zTop },
      roof: { x: xc, y: R0 + top, z: zRoof },
      ...(hypoTarget ? { hypogeum: hypoTarget } : {})
    },
    extraLights
  }
}

// ------------------------------------------------------------------ validation

export interface ColosseumCheck {
  ok: boolean
  problems: string[]
  /** Design blocks with nothing holding them to the ground (through other blocks). */
  floating: number
  /** Sand with nothing under it. */
  looseSand: number
  /** Spawnable surfaces without block light. */
  darkSurfaces: number
  /** Standing cells reachable from the main gate, and how many of them are dark. */
  walkable: number
  darkWalkable: number
  /** Which targets can be walked to from the main gate. */
  reach: { arena: boolean, top: boolean, roof: boolean, hypogeum?: boolean }
  /** Areas you can stand on (6 cells or more) that cannot be walked to from the main gate. */
  unreachable: number
}

/**
 * Checks a design: it fits the site, every block is held (6-neighbour) to the ground or the
 * footing, sand rests on a block, every surface a mob could spawn on and every cell you can walk
 * to is lit, and the arena, the top walkway, the roof (and the hypogeum when there is one) can be
 * walked to from the steps of the main gate, and so can every place you can stand. Pure.
 */
export function validateColosseum (d: ColosseumDesign, site?: { width: number, depth: number }): ColosseumCheck {
  const v = viewOf(d, COLOSSEUM_MATERIALS)
  const problems: string[] = []
  if (site && (d.width > site.width || d.depth > site.depth)) problems.push(`footprint ${d.width}x${d.depth} does not fit the site ${site.width}x${site.depth}`)
  const falling = [...new Set(d.palette.slice(2).map(nameOf).filter(nm => GRAVITY.test(nm) && nm !== 'sand'))]
  if (falling.length) problems.push(`blocks that fall: ${falling.join(', ')}`)
  let looseSand = 0
  for (let y = 0; y < d.height; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        if (nameOf(v.at(x, y, z)) !== 'sand') continue
        const below = v.at(x, y - 1, z)
        if (y === 0 || (below === '' && y - 1 <= d.groundLayer)) continue
        if (below === '' || below === 'air' || COLOSSEUM_MATERIALS.passes(below)) looseSand++
      }
    }
  }
  if (looseSand) problems.push(`${looseSand} sand blocks have nothing under them`)
  const floating = floatingBlocks(d, v)
  if (floating) problems.push(`${floating} blocks float`)
  const { darkSurfaces, walk, darkWalkable } = lightAndWalk(d, v, d.start)
  if (darkSurfaces) problems.push(`${darkSurfaces} surfaces a mob could spawn on are dark`)
  if (darkWalkable) problems.push(`${darkWalkable} cells you can walk to are dark`)
  const has = (p: XYZ) => walk.has((p.y * d.depth + p.z) * d.width + p.x)
  const reach: ColosseumCheck['reach'] = { arena: has(d.targets.arena), top: has(d.targets.top), roof: has(d.targets.roof) }
  if (d.targets.hypogeum) reach.hypogeum = has(d.targets.hypogeum)
  for (const [k, ok] of Object.entries(reach)) if (!ok) problems.push(`the ${k === 'top' ? 'top walkway' : k} cannot be walked to from the main gate`)
  const areas = unreachableAreas(v, walk)
  const unreachable = unreachableProblem(areas)
  if (unreachable) problems.push(unreachable)
  return { ok: !problems.length, problems, floating, looseSand, darkSurfaces, walkable: walk.size, darkWalkable, reach, unreachable: areas.length }
}

// ------------------------------------------------------------------ counts and blueprint

/** Blocks by name (footing counted under "footing", not in the total), and totals. Pure. */
export function colosseumCounts (d: ColosseumDesign): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  return blockCounts(d, FOOTING)
}

/** The design as a Blueprint for the builder (main gate facing south as drawn, site "here"). Pure. */
export function colosseumBlueprint (d: ColosseumDesign, name = 'colosseum'): Blueprint {
  const extras = [d.options.hypogeum && 'hypogeum', d.options.ruined && 'ruined east side'].filter(Boolean).join(', ')
  return voxelBlueprint(d, {
    name,
    description: `Colosseum ${d.width}x${d.depth}, ${d.height} high: three arcaded storeys and an attic, vaulted ambulatories, stepped cavea, ${d.arena[0]}x${d.arena[1]} sand arena${extras ? `, ${extras}` : ''}`,
    meta: { tags: ['monument', 'arena', 'amphitheatre', 'roman', 'decoration'], style: 'roman', source: 'designed (colosseumPlan)' },
    footing: { role: FOOTING, default: 'stone_bricks', accept: FOOTING_ACCEPT }
  })
}

// ------------------------------------------------------------------ previews

const GLYPH: Record<string, string> = {
  smooth_sandstone: 'S', cut_sandstone: 'C', chiseled_sandstone: 'X', sandstone: 's', smooth_sandstone_stairs: '^', sandstone_stairs: '^',
  smooth_quartz_stairs: 'v', stone_brick_stairs: '^', smooth_sandstone_slab: '_', stone_brick_slab: '_', sandstone_wall: '|', granite_wall: '|', spruce_fence: '!',
  stone_bricks: '#', smooth_stone: '=', polished_granite: 'g', terracotta: 't', calcite: 'c', quartz_pillar: 'I', chiseled_quartz_block: 'Q',
  sand: '.', ochre_froglight: '*', spruce_trapdoor: '+', [FOOTING]: ','
}
const glyph = (key: string) => GLYPH[nameOf(key)] ?? '?'

/** Top view: the highest block of each column, north at the top. `step` 2 halves it. Pure. */
export function colosseumTopView (d: ColosseumDesign, step = 1): string {
  return topView(d, glyph, step)
}

/** Front elevation from the south: the southernmost block of each x and height, top row first. Pure. */
export function colosseumFrontView (d: ColosseumDesign, step = 1): string {
  return frontView(d, glyph, step)
}

/** The legend for the previews. */
export const COLOSSEUM_LEGEND = 'S smooth sandstone, C cut sandstone, X chiseled sandstone, s sandstone, ^ stairs, v quartz seats, _ slab, | wall, ! mast, # stone bricks, = smooth stone, g granite, t terracotta, c calcite, I quartz pillar, Q chiseled quartz, . sand, * light, + trapdoor, , footing'
