// Cologne Cathedral: a parametric Kölner Dom as pure data, our own design (no schematic copied).
// At scale 1 a metre is a block: 144 long, the transept 86 across, the nave and its four aisles
// 45 across, the nave vault 43 high under a steep roof with its ridge at 61, the twin west towers
// 157 high: square stages with corner buttresses and open belfry windows, an open-work octagon,
// open-work spires with crockets and a finial on top. Three west portals (one in the middle, one
// in each tower), a great west window and a rose in the gable; a three-aisled transept with a
// portal, a great window and a rose at each end; the choir in the east closed by an apse with an
// ambulatory and a chevet of seven radiating chapels; flying buttresses with pinnacles along the
// nave and the choir and round the apse; a slim crossing spire (the flèche) with a gold star.
// Dark weathered sandstone (deepslate bricks, some cracked, blackstone string courses), lighter
// tuff tracery and mullions, a dark tile roof, stained glass in every window. Inside: a floor
// with hidden lights, the arcades between the nave and the aisles, a row of piers between the
// inner and the outer aisles, a pointed vault, the crossing piers and the golden shrine of the
// Three Kings in the choir. The west front is the design's front: it faces south as drawn, like
// the other designs, so `facing` turns the towers towards the viewer.
//
// Every block can go in bottom-up (each one has a block under it or beside it in its own layer):
// roofs, vaults and flyers are painted as height fields whose columns overlap their neighbours.
// Exposed tops nobody can walk to are capped with stairs or slabs (roofs read as slopes, nothing
// spawns and no ledge is a place to be); light blocks hidden in the floors light the rest.
//
// Nothing here touches the game. `designCologne` paints a voxel grid (src/skills/voxelPlan.ts),
// `validateCologne` checks it (fits, nothing falls, held, bottom-up, lit, the nave, the choir and
// the tower halls reachable from the plaza, no place to stand that cannot be walked to, stairs with
// head room), `cologneBlueprint` turns it into a Blueprint the big-build section loop executes, and
// `cologneTopView` / `cologneFrontView` print it. The generated design is registered as
// `cologne_cathedral` in cologneCathedral.ts. Unit tests: test/cologne-cathedral.test.ts.
import type { Blueprint } from './blueprint.ts'
import {
  Grid, nameOf, viewOf, gridView, lightUp, walkable, hangingBlocks, floatingBlocks, lightAndWalk, stairsWithoutHeadRoom,
  blockCounts, voxelBlueprint, topView, frontView, open, unreachableAreas, unreachableProblem, NOT_FLOOR,
  type VoxelDesign, type Materials
} from './voxelPlan.ts'

// ------------------------------------------------------------------ options

export interface CologneOptions {
  /** Every size and height (0.5 to 1): 1 is the real cathedral, a metre a block (144 long, towers 157 high). */
  scale: number
  /** The open-work spires on the towers and the crossing spire (else the towers end at the octagon). */
  spires: boolean
  /** Flying buttresses with pinnacles along the nave, the choir and round the apse. */
  buttresses: boolean
  /** The inside: floor with lights, piers between the aisles, crossing piers, the shrine (else left as the ground is). */
  interior: boolean
}

export const COLOGNE_DEFAULTS: CologneOptions = { scale: 0.6, spires: true, buttresses: true, interior: true }
export const COLOGNE_MIN_SCALE = 0.5
export const COLOGNE_MAX_SCALE = 1

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The options with defaults; scale clamped to 0.5..1. Pure. */
export function cologneOptions (raw: Partial<CologneOptions> = {}): CologneOptions {
  const d = COLOGNE_DEFAULTS
  const flag = (v: unknown, dflt: boolean) => (v === undefined ? dflt : !!v)
  return {
    scale: clamp(Number(raw.scale ?? d.scale) || d.scale, COLOGNE_MIN_SCALE, COLOGNE_MAX_SCALE),
    spires: flag(raw.spires, d.spires),
    buttresses: flag(raw.buttresses, d.buttresses),
    interior: flag(raw.interior, d.interior)
  }
}

// ------------------------------------------------------------------ materials

const WALL = 'deepslate_bricks'
const CRACKED = 'cracked_deepslate_bricks'
const BAND = 'polished_blackstone_bricks'
const TRACERY = 'polished_tuff'
const ROSE = 'chiseled_tuff'
const PINNACLE = 'deepslate_brick_wall'
const FINIAL = 'tuff_brick_wall'
const ROOF = 'deepslate_tiles'
const FLOOR = 'polished_andesite'
const PAVING = 'stone_bricks'
const SHRINE_BASE = 'polished_blackstone'
const GOLD = 'gold_block'
const LIGHT = 'shroomlight'
/** Stained glass, Cologne's deep blues and reds first. */
const GLASS = ['blue_stained_glass', 'red_stained_glass', 'yellow_stained_glass', 'purple_stained_glass', 'light_blue_stained_glass', 'red_stained_glass', 'blue_stained_glass', 'orange_stained_glass', 'magenta_stained_glass']

/** Every block the cathedral uses. */
export const COLOGNE_BLOCKS = [
  WALL, CRACKED, BAND, TRACERY, ROSE, PINNACLE, FINIAL, ROOF, FLOOR, PAVING, SHRINE_BASE, GOLD, LIGHT,
  'deepslate_brick_stairs', 'deepslate_brick_slab', 'deepslate_tile_stairs', 'deepslate_tile_slab', 'polished_tuff_slab',
  'blue_stained_glass', 'red_stained_glass', 'yellow_stained_glass', 'purple_stained_glass', 'light_blue_stained_glass',
  'orange_stained_glass', 'magenta_stained_glass'
] as const

/** The footing role: smooth stone where the ground dips, any natural ground already there counts. */
export const FOOTING = 'footing'
const FOOTING_ACCEPT = '^(smooth_stone|stone_bricks|dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|moss_block|stone|granite|diorite|andesite|deepslate|tuff|calcite|gravel|sand|red_sand|sandstone|red_sandstone|clay|terracotta|cobblestone|mossy_cobblestone|dirt_path|farmland|snow_block)$'

/** Block light every walkable cell gets (one hidden light within about 5 blocks). */
const BRIGHT = 10
const LIGHTS = new Set([LIGHT])
/** Blocks a light may replace when a surface needs light (full, opaque floors first). */
const LIGHT_HOSTS = new Set([FLOOR, PAVING, WALL, CRACKED, BAND])
const GRAVITY = /(^|_)sand$|gravel|concrete_powder|^snow$|anvil|scaffolding|dragon_egg|pointed_dripstone|suspicious/
const THIN = /_wall$|_fence$|_trapdoor$|glass|^iron_bars$/

/** What the cathedral's blocks do: glass, walls, stairs and slabs let light through, nothing spawns on them (top halves aside). */
export const COLOGNE_MATERIALS: Materials = {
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

type XYZ = { x: number, y: number, z: number }
type Facing = 'north' | 'south' | 'east' | 'west'
const cardinal = (dx: number, dz: number): Facing => (Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north'))
const frac = (v: number) => v - Math.floor(v)
/** Rounds half away from zero, so mirrored positions round to mirrored cells. */
const rnd = (v: number) => Math.sign(v) * Math.round(Math.abs(v))
/** Octagon norm: a regular octagon with its flat sides on the axes. */
const oct = (ax: number, az: number) => Math.max(ax, az, (ax + az) * Math.SQRT1_2)

export interface CologneDesign extends VoxelDesign {
  options: CologneOptions
  /** The plan in grid cells: the nave axis column, the west front's row (the towers' faces), the crossing and the apse centre rows. */
  plan: { axisX: number, frontZ: number, crossingZ: number, apseZ: number, length: number, transept: number, aisles: number }
  /** Heights above the floor layer: the vault's crown, the roof ridge, the towers' tops, the crossing spire's top. */
  heights: { vault: number, ridge: number, towers: number, crossing: number }
  /** Where a visitor starts (on the plaza before the west front) and the places they must reach. */
  start: XYZ
  targets: { nave: XYZ, choir: XYZ, northTower: XYZ, southTower: XYZ }
  /** Light blocks added to light cells the floor grids left dark. */
  extraLights: number
}

/** Paints the cathedral. Pure and deterministic: the same options give the same building. */
export function designCologne (raw: Partial<CologneOptions> = {}): CologneDesign {
  const o = cologneOptions(raw)
  const s = o.scale
  const S = (v: number, min = 1) => Math.max(min, Math.round(v * s))
  // -------- the plan (x across from the axis, u from the west front towards the apse)
  const t = s >= 0.75 ? 2 : 1 // wall thickness
  const hwO = S(9.5) // the high vessel's outer half width
  const hwI = hwO - t // its inner half width
  const AW = S(22) // the aisles' outer half width (nave and choir)
  const row = Math.round((hwO + AW) / 2) // the piers between the inner and the outer aisle
  const TX = S(43) // the transept's half width
  const TA = S(15) // the transept's half depth (with its aisles)
  const TI = hwO - t + 1 // the towers' inner face
  const TW = S(31) // the towers' outer face
  const TD = S(23) // the towers' depth
  const uc = S(68) // the crossing
  const uA = S(119) // the apse centre
  const R15 = 15 * s + 0.5 // the ambulatory
  const rcf = 19.5 * s // the chapels' centres
  const crf = 5 * s + 0.3 // the chapels' size
  const L = uA + Math.floor(rcf + crf) + 1
  const b = 7.5 * s // a bay
  const pierHalf = Math.max(0.5, 0.9 * s) / b // half a pier, as a fraction of a bay
  // -------- heights above the floor
  const AE = S(20) // aisle walls
  const AR = S(27) // aisle roofs at the high wall
  const VS = S(33) // vault springing
  const VA = S(43) // vault crown
  const HE = S(45) // the high walls' eaves
  const RG = S(61) // the main roof's ridge
  const S1 = S(50) // the towers' first setback
  const SQ = S(95) // the top of the square stages
  const OC = S(113) // the top of the octagons
  const TT = S(157) // the towers' tops
  const FIN = S(5, 2) // the finials
  const FL = S(109) // the crossing spire
  const AS = S(12) // arcade springing
  const AH = S(5) // arcade rise
  // -------- the site
  const M = 4
  const Mf = Math.max(6, S(8))
  const Mb = 4
  const cx = TX + M
  const W = 2 * cx + 1
  const zF = Mb + L - 1
  const D = zF + 1 + Mf
  const gl = 1 // the floor and the plaza; layer 0 is the footing
  const top = o.spires ? TT : OC + S(6)
  const H = gl + top + 3
  const g = new Grid(W, H, D)
  const P = (x: number, h: number, u: number, key: string) => g.set(cx + x, gl + h, zF - u, key)
  const G = (x: number, h: number, u: number) => g.get(cx + x, gl + h, zF - u)
  const xs: number[] = []
  for (let x = -cx; x <= cx; x++) xs.push(x)
  const us: number[] = []
  for (let u = -Mf; u <= L - 1 + Mb; u++) us.push(u)
  const am = (v: number, m: number) => ((Math.round(Math.abs(v)) % m) + m) % m

  // -------- footprints
  const chapel = (x: number, u: number) => {
    if (u <= uA) return -1
    for (let k = 0; k <= 6; k++) {
      const th = k * Math.PI / 6
      const ax = Math.abs(x - rcf * Math.cos(th))
      const az = Math.abs(u - uA - rcf * Math.sin(th))
      if (oct(ax, az) <= crf) return k
    }
    return -1
  }
  const inTowerXY = (x: number, u: number) => u >= 0 && u <= TD - 1 && Math.abs(x) >= TI && Math.abs(x) <= TW
  const inBody = (x: number, u: number) => {
    if (u < 0 || u > L - 1) return false
    const ax = Math.abs(x)
    if (u <= TD - 1 && ax <= TW) return true
    if (u <= uA && ax <= AW) return true
    if (Math.abs(u - uc) <= TA && ax <= TX) return true
    return u > uA && (Math.hypot(x, u - uA) <= R15 || chapel(x, u) >= 0)
  }
  /** Distance to the high vessel's spines (the nave and choir axis, the apse centre, the transept axis). */
  const spineD = (x: number, u: number) => {
    let d = u <= uA ? Math.abs(x) : Math.hypot(x, u - uA)
    if (Math.abs(x) <= TX) d = Math.min(d, Math.abs(u - uc))
    return d
  }
  const inHigh = (x: number, u: number) => u >= 0 && inBody(x, u) && spineD(x, u) <= hwO + 0.5
  // step distances to the outside of the body and of the high vessel (4-neighbour)
  const idx2 = (x: number, u: number) => (u + Mf) * W + (x + cx)
  const N2 = W * us.length
  const dist = (inside: (x: number, u: number) => boolean) => {
    const d = new Int16Array(N2).fill(-1)
    const q: number[] = []
    for (const u of us) for (const x of xs) if (!inside(x, u)) { d[idx2(x, u)] = 0; q.push(idx2(x, u)) }
    for (let i = 0; i < q.length; i++) {
      const k = q[i]!
      const x = (k % W) - cx
      const u = Math.floor(k / W) - Mf
      for (const [dx, du] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx
        const nu = u + du
        if (nx < -cx || nx > cx || nu < -Mf || nu > L - 1 + Mb) continue
        const j = idx2(nx, nu)
        if (d[j]! >= 0) continue
        d[j] = d[k]! + 1
        q.push(j)
      }
    }
    return d
  }
  const dB = dist(inBody)
  const dH = dist(inHigh)
  const din = (x: number, u: number) => dB[idx2(x, u)]!
  const dh = (x: number, u: number) => dH[idx2(x, u)]!
  /** Does the wall at a cell run along u (its outside is across x)? */
  const alongU = (x: number, u: number, inside: (x: number, u: number) => boolean) => {
    for (let k = 1; k <= t + 1; k++) {
      if (!inside(x + k, u) || !inside(x - k, u)) return true
      if (!inside(x, u + k) || !inside(x, u - k)) return false
    }
    return true
  }
  /** Where a wall cell sits in its bay (0 and 1 at the piers, 0.5 mid-bay), and which bay. */
  const phase = (x: number, u: number, inside: (x: number, u: number) => boolean): { p: number, bay: number } => {
    if (u > uA && Math.abs(u - uc) > TA) {
      const a = Math.atan2(u - uA, Math.abs(x)) / (Math.PI / 6) + 0.5
      return { p: frac(a), bay: Math.floor(a) }
    }
    if (alongU(x, u, inside)) {
      const v = Math.abs(u - uc) <= TA && Math.abs(x) > AW ? (u - uc) / b + 0.5 : (u - TD) / b
      return { p: frac(v), bay: Math.floor(v) }
    }
    const v = (Math.abs(x) - hwO) / b
    return { p: frac(v), bay: Math.floor(v) + 40 }
  }
  const sMain = (x: number, u: number) => Math.round(RG - (RG - HE) * Math.min(1, spineD(x, u) / hwO))
  const aisleRise = Math.max(1, AW - hwO - 1)
  const sAisle = (x: number, u: number) => Math.round(AE + (AR - AE) * Math.min(1, (din(x, u) - 1) / aisleRise))
  /** The roof surface over a column of the body (not the towers). */
  const roofTop = (x: number, u: number) => (inHigh(x, u) ? sMain(x, u) : sAisle(x, u))
  const vaultAt = (x: number, u: number) => Math.round(VS + (VA - VS) * (1 - Math.pow(Math.min(1, spineD(x, u) / (hwI + 0.5)), 1.6)))
  const glassOf = (bay: number, h: number, x: number) => GLASS[(Math.abs(bay) * 5 + Math.floor(h / 4) * 3 + Math.floor(Math.abs(x) / 3)) % GLASS.length]!
  const stone = (x: number, h: number, u: number) => {
    if (h === AE - 1 || h === HE - 1) return BAND
    const hsh = (Math.abs(x) * 73856093) ^ (h * 19349663) ^ (u * 83492791)
    return (hsh >>> 0) % 11 === 0 ? CRACKED : WALL
  }

  // -------- 1. footing, plaza and floor
  for (const u of us) {
    for (const x of xs) {
      P(x, -1, u, FOOTING)
      const body = inBody(x, u)
      if (body && !o.interior && din(x, u) > t && !inTowerXY(x, u)) continue
      const lit = am(x, 5) === 0 && am(u - 2, 5) === 0
      P(x, 0, u, lit ? LIGHT : body ? FLOOR : PAVING)
    }
  }

  // -------- 2. the body: walls with windows and portals, arcades, piers, vaults, roofs
  // roof shells: each column from the lowest neighbouring top (so the layers overlap) up to its own
  const roofLo = (x: number, u: number) => {
    const sTop = roofTop(x, u)
    let lo = sTop - 1
    for (const [dx, du] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx
      const nu = u + du
      if (!inBody(nx, nu) || inTowerXY(nx, nu)) continue
      if (inHigh(nx, nu) !== inHigh(x, u)) continue
      lo = Math.min(lo, roofTop(nx, nu))
    }
    return Math.max(1, lo)
  }
  const vaultHi = (x: number, u: number) => {
    const c = vaultAt(x, u)
    let hi = c + 1
    for (const [dx, du] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx
      const nu = u + du
      if (inHigh(nx, nu) && dh(nx, nu) > t && !inTowerXY(nx, nu)) hi = Math.max(hi, vaultAt(nx, nu))
    }
    return hi
  }
  for (const u of us) {
    for (const x of xs) {
      if (!inBody(x, u) || inTowerXY(x, u)) continue
      const high = inHigh(x, u)
      const sTop = roofTop(x, u)
      const outer = din(x, u) <= t
      const arcade = high && !outer && dh(x, u) <= t
      if (outer) {
        // an outside wall up to the roof (a gable at the ends of the high vessel), windows and portals cut in
        for (let h = 1; h <= sTop; h++) P(x, h, u, stone(x, h, u))
        const { p, bay } = phase(x, u, inBody)
        const along = alongU(x, u, inBody)
        const ax = Math.abs(x)
        const westFront = u < t && ax < TI
        const transeptEnd = along && ax > AW && Math.abs(u - uc) <= hwO
        if (westFront || transeptEnd) {
          // the middle west portal and the transept portals, a great window above, a rose in the gable
          const c = westFront ? ax : Math.abs(u - uc)
          const pw = S(3)
          const ph = S(14)
          for (let h = 1; h <= ph; h++) if (c <= pw - Math.max(0, Math.ceil((h - (ph - pw)) * 0.8))) P(x, h, u, 'air')
          for (let h = ph + 2; h <= S(40); h++) {
            const wv = S(5) - Math.max(0, Math.ceil((h - (S(40) - S(4))) * 1.0))
            if (c <= wv) P(x, h, u, c === 0 || c === Math.round(wv / 2) ? TRACERY : glassOf(c, h, 0))
          }
          const rr = S(3.5)
          const rc = S(51)
          if (rc + rr < sTop) {
            for (let h = rc - rr; h <= rc + rr; h++) {
              const r = Math.hypot(c, h - rc)
              if (r <= rr - 0.5) P(x, h, u, r < 1 ? ROSE : am(Math.atan2(h - rc, c) * 8 / Math.PI, 2) === 0 && r > 1.5 ? TRACERY : glassOf(Math.round(r), h, c))
              else if (r <= rr + 0.5) P(x, h, u, TRACERY)
            }
          }
          continue
        }
        // tall pointed windows mid-bay in the aisle and chapel walls
        if (p > 0.25 && p < 0.75) {
          const wTop = AE - 2 - Math.round(Math.abs(p - 0.5) / 0.25 * S(2.5))
          const mull = b * 0.5 >= 3.5 && Math.abs(p - 0.5) * b < 0.5
          for (let h = S(4); h <= wTop; h++) P(x, h, u, mull ? TRACERY : glassOf(bay, h, x))
        }
        continue
      }
      if (arcade) {
        // the high wall over the arcade: open arches between piers, a solid triforium, the clerestory windows
        for (let h = 1; h <= sTop; h++) P(x, h, u, stone(x, h, u))
        const { p, bay } = phase(x, u, inHigh)
        const off = Math.abs(p - 0.5)
        // a solid pier where two arcades meet (the crossing's corners) and where the apse begins
        let nearX = false
        let nearU = false
        for (let k = 1; k <= t + 1; k++) {
          if (!inHigh(x + k, u) || !inHigh(x - k, u)) nearX = true
          if (!inHigh(x, u + k) || !inHigh(x, u - k)) nearU = true
        }
        // the crossing's four corners, where the transept's arcades meet the nave's and the choir's
        const reentrant = Math.abs(Math.abs(x) - hwO) <= t + 1 && Math.abs(Math.abs(u - uc) - hwO) <= t + 1
        const joint = (nearX && nearU) || reentrant || Math.abs(u - uA) <= 1
        if (off < 0.5 - pierHalf && !joint) {
          const archTop = AS + Math.round(AH * Math.sqrt(Math.max(0, 1 - off / (0.5 - pierHalf))))
          if (o.interior) for (let h = 1; h <= archTop; h++) P(x, h, u, 'air')
        }
        if (off < 0.3) {
          const wTop = HE - 2 - Math.round(off / 0.3 * S(3))
          const mull = b * 0.6 >= 3.5 && off * b < 0.5
          for (let h = AR + 2; h <= wTop; h++) P(x, h, u, mull ? TRACERY : glassOf(bay + 7, h, x))
        }
        continue
      }
      // inside: air up to the vault (or the aisle roof), the vault, the roof shell
      const lo = roofLo(x, u)
      if (high) {
        const c = vaultAt(x, u)
        if (o.interior) for (let h = 1; h < c; h++) P(x, h, u, 'air')
        for (let h = c; h <= vaultHi(x, u); h++) P(x, h, u, WALL)
      } else if (o.interior) {
        for (let h = 1; h < lo; h++) P(x, h, u, 'air')
      }
      for (let h = lo; h <= sTop; h++) P(x, h, u, ROOF)
    }
  }

  // -------- 3. inside: piers between the aisles, the crossing piers, the shrine of the Three Kings
  if (o.interior) {
    for (const u of us) {
      if (u < TD || u > uA || Math.abs(u - uc) <= TA) continue
      const p = frac((u - TD) / b)
      if (Math.min(p, 1 - p) >= pierHalf) continue
      for (const sx of [-1, 1]) {
        for (let k = 0; k < t; k++) {
          const x = sx * (row + k)
          for (let h = 1; h < roofLo(x, u); h++) P(x, h, u, WALL)
        }
      }
    }
    for (const sx of [-1, 1]) {
      for (const su of [-1, 1]) {
        for (let k = 0; k < t + 1; k++) {
          for (let j = 0; j < t + 1; j++) {
            const x = sx * (hwI - k)
            const u = uc + su * (hwI - j)
            for (let h = 1; h < vaultAt(x, u); h++) P(x, h, u, WALL)
          }
        }
      }
    }
    // the shrine: a golden house on a dark base, east of the choir's middle
    const us0 = uA - S(4)
    for (let du = -1; du <= 1; du++) {
      for (let x = -1; x <= 1; x++) P(x, 1, us0 + du, SHRINE_BASE)
      P(0, 2, us0 + du, GOLD)
      if (s >= 0.75) P(0, 3, us0 + du, GOLD)
    }
  }

  // -------- 4. the west towers
  const towerTops: number[] = []
  for (const sx of [-1, 1]) {
    const xc = sx * (TI + TW) / 2
    const ucT = (TD - 1) / 2
    const hx = (TW - TI) / 2
    const hz = (TD - 1) / 2
    const half = Math.min(hx, hz)
    const i2 = 1
    const ro = Math.max(3, Math.round(0.75 * half))
    const cw = S(3, 2)
    const bpT = S(2.5)
    const xMin = Math.floor(xc - hx - bpT - 1)
    const xMax = Math.ceil(xc + hx + bpT + 1)
    const spTop = TT - FIN
    for (let u = -bpT - 1; u <= TD; u++) {
      for (let x = xMin; x <= xMax; x++) {
        const ax = Math.abs(x - xc)
        const az = Math.abs(u - ucT)
        const front = u < ucT
        const outerSide = Math.sign(x - xc) === sx
        // corner buttresses: forward at the front, outward at the outer side, stepping in as they rise
        for (let h = 1; h <= SQ + S(2); h++) {
          const pj = Math.max(0, Math.round(bpT * (1 - h / (SQ + 1))))
          const extX = outerSide ? pj : 0
          const extZ = front ? pj : 0
          if (!(extX || extZ)) continue
          if (ax > hx - cw && az > hz - cw && ax <= hx + extX && az <= hz + extZ && (ax > hx || az > hz)) P(x, h, u, stone(x, h, u))
        }
        if (ax > hx || az > hz) continue
        // the square stages: a shell with a setback, hollow inside, a platform on top
        for (let h = 1; h <= SQ; h++) {
          const i = h > S1 ? i2 : 0
          // the first layer of the setback also keeps the ring below (a corbel the inset ring is laid against)
          const outerC = ax <= hx - (h === S1 + 1 ? 0 : i) && az <= hz - (h === S1 + 1 ? 0 : i)
          const innerC = ax <= hx - i - t && az <= hz - i - t
          if (h === SQ && outerC) { P(x, h, u, WALL); continue }
          if (outerC && !innerC) P(x, h, u, stone(x, h, u))
          else if (innerC) P(x, h, u, 'air')
        }
        // parapet round the platform
        if ((ax > hx - i2 - 1 || az > hz - i2 - 1) && ax <= hx - i2 && az <= hz - i2) P(x, SQ + 1, u, PINNACLE)
      }
    }
    // openings in the square stages
    for (let u = 0; u <= TD - 1; u++) {
      for (let x = Math.floor(xc - hx); x <= Math.ceil(xc + hx); x++) {
        const ax = Math.abs(x - xc)
        const az = Math.abs(u - ucT)
        if (ax > hx || az > hz) continue
        const frontFace = u <= t - 1
        const backFace = u >= TD - t
        const innerFace = Math.abs(x) <= TI + t - 1
        const outerFace = Math.abs(x) >= TW - t + 1
        // the side portal in the front, arches into the aisle behind and into the middle bay
        if (frontFace) {
          const pw = S(2.5)
          const ph = S(11)
          for (let h = 1; h <= ph; h++) if (ax <= pw - Math.max(0, Math.ceil((h - (ph - pw)) * 0.8))) P(x, h, u, 'air')
        }
        if (backFace && Math.abs(x) <= AW - t) {
          const pw = S(5)
          const ph = S(15)
          for (let h = 1; h <= ph; h++) if (ax <= pw - Math.max(0, Math.ceil((h - (ph - pw)) * 0.8))) P(x, h, u, 'air')
        }
        if (innerFace && !frontFace && !backFace) {
          const pw = S(4)
          const ph = S(14)
          for (let h = 1; h <= ph; h++) if (az <= pw - Math.max(0, Math.ceil((h - (ph - pw)) * 0.8))) P(x, h, u, 'air')
        }
        // a stained window over each side portal and on the outer side
        const faceAlong = frontFace ? ax : outerFace ? az : -1
        if (faceAlong >= 0 && !(frontFace && outerFace)) {
          const wv = S(3)
          for (let h = S(16); h <= S(42); h++) {
            const w = wv - Math.max(0, Math.ceil(h - (S(42) - wv)))
            if (faceAlong <= w) P(x, h, u, faceAlong < 0.6 ? TRACERY : glassOf(rnd(xc), h, faceAlong))
          }
        }
        // the belfry: two tall open windows on every face of the upper square stage
        const along = frontFace || backFace ? ax : innerFace || outerFace ? az : -1
        if (along >= 0) {
          const off = Math.max(1, S(5))
          const ww = Math.max(0.6, S(1.5) - 0.4)
          for (const c of [-off, off]) {
            const d = Math.abs((frontFace || backFace ? x - xc : u - ucT) - c)
            if (d > ww) continue
            const b0 = S1 + S(6)
            const b1 = SQ - S(6)
            for (let h = b0; h <= b1; h++) if (d <= ww - Math.max(0, h - (b1 - 1))) P(x, h, u, 'air')
          }
        }
      }
    }
    // the open-work octagon
    for (let h = SQ + 1; h <= OC; h++) {
      for (let u = Math.floor(ucT - ro - 1); u <= Math.ceil(ucT + ro + 1); u++) {
        for (let x = Math.floor(xc - ro - 1); x <= Math.ceil(xc + ro + 1); x++) {
          const ax = Math.abs(x - xc)
          const az = Math.abs(u - ucT)
          const n = oct(ax, az)
          if (n > ro) continue
          if (n <= ro - Math.max(t, 1.5)) { P(x, h, u, 'air'); continue }
          const ang = Math.atan2(az, ax) * 180 / Math.PI
          const toVertex = Math.abs(((ang + 22.5) % 45) - 22.5) // 0 mid-face, 22.5 at a vertex
          const corner = (22.5 - toVertex) * Math.PI / 180 * ro < 1.3
          const openH = h >= SQ + S(4) && h <= OC - S(4)
          const mid = toVertex * Math.PI / 180 * ro < 0.6
          if (!corner && openH) P(x, h, u, mid ? FINIAL : 'air')
          else P(x, h, u, stone(x, h, u))
        }
      }
    }
    // pinnacles on the octagon's corners and the square stage's corners
    for (let k = 0; k < 8; k++) {
      const a = (k * 45 + 22.5) * Math.PI / 180
      const r = ro / Math.cos(Math.PI / 8) - 0.5
      const x = rnd(xc + r * Math.cos(a))
      const u = Math.round(ucT + r * Math.sin(a))
      for (let h = OC + 1; h <= OC + S(5); h++) P(x, h, u, PINNACLE)
    }
    for (const [ex, ez] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const x = rnd(xc + ex * (hx - i2 - 0.5))
      const u = Math.round(ucT + ez * (hz - i2 - 0.5))
      for (let h = SQ + 1; h <= SQ + S(7); h++) P(x, h, u, PINNACLE)
    }
    if (o.spires) {
      // the open-work spire: an octagonal shell narrowing to the finial, tracery holes, crockets on the edges
      const rAt = (h: number) => (ro - 0.3) * (1 - (h - OC) / (spTop - OC + 1)) + 0.6
      for (let h = OC + 1; h <= spTop; h++) {
        const r = rAt(h)
        const th = Math.max(1.3, t * 0.8)
        for (let u = Math.floor(ucT - ro - 2); u <= Math.ceil(ucT + ro + 2); u++) {
          for (let x = Math.floor(xc - ro - 2); x <= Math.ceil(xc + ro + 2); x++) {
            const ax = Math.abs(x - xc)
            const az = Math.abs(u - ucT)
            const n = oct(ax, az)
            if (n > r) continue
            if (n <= r - th) { P(x, h, u, 'air'); continue }
            const ang = Math.atan2(az, ax) * 180 / Math.PI
            const toVertex = Math.abs(((ang + 22.5) % 45) - 22.5)
            const corner = (22.5 - toVertex) * Math.PI / 180 * r < 1.1
            const hole = !corner && r > 2.5 && am(h - OC, 4) >= 1 && am(h - OC, 4) <= 2 && am(Math.floor(toVertex * Math.PI / 180 * r), 3) === 0
            P(x, h, u, hole ? 'air' : stone(x, h, u))
          }
        }
        // crockets: a stair out from each edge every third layer
        if (am(h - OC, 3) === 2 && r > 1.5) {
          for (let k = 0; k < 8; k++) {
            const a = (k * 45 + 22.5) * Math.PI / 180
            const rr = r / Math.cos(Math.PI / 8) + 0.5
            const x = rnd(xc + rr * Math.cos(a))
            const u = Math.round(ucT + rr * Math.sin(a))
            // clear of the shell above it (head room: nothing stands on a crocket, but nothing sits on it either)
            const held = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).some(([a, c]) => { const k = G(x + a, h, u + c); return k !== '' && k !== 'air' })
            if (held && (G(x, h, u) === '' || G(x, h, u) === 'air') && oct(Math.abs(x - xc), Math.abs(u - ucT)) > rAt(h + 1) + 0.6) {
              const dx = xc - x
              const dz = -(ucT - u) // grid z runs against u
              P(x, h, u, `deepslate_brick_stairs[facing=${cardinal(dx, dz)},half=bottom]`)
            }
          }
        }
      }
      // the finial: a cross flower of tuff on a stem
      const fx = rnd(xc)
      const fu = Math.round(ucT)
      for (let h = spTop + 1; h <= TT; h++) P(fx, h, fu, FINIAL)
      for (const [dx, du] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) P(fx + dx, TT - 1, fu + du, FINIAL)
      towerTops.push(TT)
    } else {
      // unfinished, as the towers stood for centuries: the octagon with a parapet
      for (let u = Math.floor(ucT - ro - 1); u <= Math.ceil(ucT + ro + 1); u++) {
        for (let x = Math.floor(xc - ro - 1); x <= Math.ceil(xc + ro + 1); x++) {
          const n = oct(Math.abs(x - xc), Math.abs(u - ucT))
          if (n <= ro) P(x, OC + 1, u, n > ro - 1 ? PINNACLE : WALL)
        }
      }
      towerTops.push(OC + S(5))
    }
  }

  // -------- 5. flying buttresses with pinnacles
  if (o.buttresses) {
    const fyS = S(30) // where a flyer leaves its pier
    const fyE = S(40) // where it meets the high wall
    const pinH = S(6, 2)
    const bp = S(3)
    const fly = (pts: { x: number, u: number, f: number }[]) => {
      for (const q of pts) {
        for (let h = q.f - 1; h <= q.f; h++) if (G(q.x, h, q.u) === '' || G(q.x, h, q.u) === 'air' || G(q.x, h, q.u) === ROOF) P(q.x, h, q.u, WALL)
      }
    }
    // along the nave and the choir: piers at the aisle walls' bay lines
    for (const u of us) {
      if (u < TD || u > uA || Math.abs(u - uc) <= TA + 1) continue
      const p = frac((u - TD) / b)
      if (Math.min(p, 1 - p) >= pierHalf) continue
      for (const sx of [-1, 1]) {
        for (let k = 1; k <= bp; k++) {
          const x = sx * (AW + k)
          const ph = fyS + Math.round((bp - k) * 0.7) // the pier steps down outwards
          for (let h = 1; h <= ph; h++) P(x, h, u, stone(x, h, u))
          if (k === bp) for (let h = ph + 1; h <= ph + pinH; h++) P(x, h, u, PINNACLE)
        }
        for (let h = AE + 1; h <= fyS + Math.round((bp - 1) * 0.7); h++) P(sx * AW, h, u, stone(sx * AW, h, u))
        const pts: { x: number, u: number, f: number }[] = []
        for (let ax = AW - 1; ax > hwO; ax--) pts.push({ x: sx * ax, u, f: fyS + Math.round((AW - ax) * (fyE - fyS) / (AW - hwO)) })
        fly(pts)
        // the pier between the aisles rises through the aisle roof to carry the flyer, with a pinnacle
        const rf = fyS + Math.round((AW - row) * (fyE - fyS) / (AW - hwO))
        for (let h = sAisle(sx * row, u); h <= rf - 2; h++) P(sx * row, h, u, stone(sx * row, h, u))
        for (let h = rf + 1; h <= rf + pinH - 1; h++) P(sx * row, h, u, PINNACLE)
      }
    }
    // round the apse: radial piers between the chapels
    for (let k = 0; k < 6; k++) {
      const a = (k + 0.5) * Math.PI / 6
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const r0 = rcf + crf * 0.55
      const r1 = r0 + bp
      for (const u of us) {
        if (u <= uA) continue
        for (const x of xs) {
          const along = x * ca + (u - uA) * sa
          const perp = Math.abs(-x * sa + (u - uA) * ca)
          if (perp > 0.75 || along < hwO + 0.5 || along > r1) continue
          if (along >= r0) {
            const ph = fyS + Math.round((r1 - along) * 0.7)
            for (let h = 1; h <= ph; h++) P(x, h, u, stone(x, h, u))
            if (along >= r1 - 1) for (let h = ph + 1; h <= ph + pinH; h++) P(x, h, u, PINNACLE)
          } else {
            const f = fyS + Math.round((r0 - along) * (fyE - fyS) / (r0 - hwO))
            if (inBody(x, u) && !inHigh(x, u)) for (let h = Math.min(roofTop(x, u), f - 1); h <= f; h++) P(x, h, u, WALL)
            else for (let h = 1; h <= f; h++) if (!inBody(x, u) || h >= f - 1) P(x, h, u, h >= f - 1 ? WALL : stone(x, h, u))
          }
        }
      }
    }
  }
  // pinnacles on the high walls' bay lines and on the gables
  {
    const pinH = S(4, 2)
    for (const u of us) {
      for (const x of xs) {
        if (!inHigh(x, u) || inTowerXY(x, u) || dh(x, u) !== 1 || din(x, u) <= t) continue
        const { p } = phase(x, u, inHigh)
        if (Math.min(p, 1 - p) >= pierHalf * 0.75) continue
        const sTop = sMain(x, u)
        for (let h = sTop + 1; h <= sTop + pinH; h++) P(x, h, u, PINNACLE)
      }
    }
    for (const [x, u] of [[0, 0], [-TX, uc], [TX, uc]] as const) {
      for (let h = RG + 1; h <= RG + S(6, 2); h++) P(x, h, u, h === RG + S(6, 2) ? FINIAL : PINNACLE)
    }
  }

  // -------- 6. the crossing spire (flèche): an octagonal drum on the roof, a slim spire, a gold star
  if (o.spires) {
    const rf = Math.max(1.5, 3 * s)
    const drum = RG + S(5)
    for (let h = 1; h <= FL - 1; h++) {
      const r = h <= drum ? rf : (rf - 0.4) * (1 - (h - drum) / (FL - drum)) + 0.5
      for (let du = -Math.ceil(rf) - 1; du <= Math.ceil(rf) + 1; du++) {
        for (let x = -Math.ceil(rf) - 1; x <= Math.ceil(rf) + 1; x++) {
          const u = uc + du
          if (oct(Math.abs(x), Math.abs(du)) > r) continue
          if (h <= sMain(x, u)) continue
          P(x, h, u, h <= drum && am(h, 4) === 2 && oct(Math.abs(x), Math.abs(du)) > rf - 1 && (x === 0 || du === 0) ? TRACERY : ROOF)
        }
      }
    }
    P(0, FL, uc, GOLD)
  }

  // -------- 7. caps: tops nobody walks to get a stair (rising the way the surface goes) or a slab
  const view = () => gridView(g, gl, COLOGNE_MATERIALS)
  const start = { x: cx, y: gl + 1, z: zF + 3 }
  const walkSet = () => walkable(view(), start)
  {
    const v = view()
    const walk = walkSet()
    const caps: [number, number, number, string][] = []
    for (let y = gl; y < H - 2; y++) {
      for (let z = 0; z < D; z++) {
        for (let x = 0; x < W; x++) {
          const key = g.get(x, y, z)
          if (key === '' || key === 'air') continue
          const n = nameOf(key)
          if (NOT_FLOOR.test(n) || /_wall$|_fence$/.test(n) || n === FOOTING) continue
          if (!open(v, x, y + 1, z) || !open(v, x, y + 2, z)) continue
          if (walk.has(((y + 1) * D + z) * W + x)) continue
          const fam = /tile/.test(n) ? 'deepslate_tile' : /tuff|gold/.test(n) ? 'polished_tuff' : 'deepslate_brick'
          let up: Facing | null = null
          if (fam !== 'polished_tuff' && open(v, x, y + 3, z)) {
            // rise towards a neighbour that goes on up; none, or one on each side of an axis, is a ridge (a slab)
            const higher = (dx: number, dz: number) => { const k = g.get(x + dx, y + 1, z + dz); return !!k && k !== 'air' && !/_wall$|glass/.test(nameOf(k)) && !/_slab|_stairs/.test(k) }
            const ex = higher(1, 0)
            const wx = higher(-1, 0)
            const sz = higher(0, 1)
            const nz = higher(0, -1)
            const alongX = ex !== wx ? (ex ? 'east' : 'west') : null
            const alongZ = sz !== nz ? (sz ? 'south' : 'north') : null
            up = alongX && !alongZ ? alongX : alongZ && !alongX ? alongZ : null
          }
          caps.push([x, y + 1, z, up ? `${fam}_stairs[facing=${up},half=bottom]` : `${fam}_slab[type=bottom]`])
        }
      }
    }
    for (const [x, y, z, key] of caps) g.set(x, y, z, key)
  }

  // -------- 8. light every surface a mob could spawn on and every cell a visitor can walk to
  const reachable: XYZ[] = []
  for (const i of walkSet()) {
    const x = i % W
    const rest = (i - x) / W
    const z = rest % D
    reachable.push({ x, y: (rest - z) / D, z })
  }
  const extraLights = lightUp(g, gl, COLOGNE_MATERIALS, LIGHT_HOSTS, () => LIGHT, reachable, BRIGHT)

  const G0 = (x: number, u: number) => ({ x: cx + x, z: zF - u })
  const towerHall = (sx: number) => ({ ...G0(sx * Math.round((TI + TW) / 2), Math.round((TD - 1) / 2)), y: gl + 1 })
  return {
    options: o,
    width: W,
    depth: D,
    height: H,
    cells: g.cells,
    palette: g.palette,
    groundLayer: gl,
    plan: { axisX: cx, frontZ: zF, crossingZ: zF - uc, apseZ: zF - uA, length: L, transept: 2 * TX + 1, aisles: 2 * AW + 1 },
    heights: { vault: VA, ridge: RG, towers: Math.max(...towerTops), crossing: o.spires ? FL : RG },
    start,
    targets: {
      nave: { ...G0(0, Math.round((TD + uc - TA) / 2)), y: gl + 1 },
      choir: { ...G0(0, uA - S(8)), y: gl + 1 },
      northTower: towerHall(-1),
      southTower: towerHall(1)
    },
    extraLights
  }
}

// ------------------------------------------------------------------ validation

export interface CologneCheck {
  ok: boolean
  problems: string[]
  /** Design blocks with nothing holding them to the ground (through other blocks). */
  floating: number
  /** Blocks that can't be placed bottom-up (nothing under or beside them when their layer goes in). */
  hanging: number
  /** Spawnable surfaces without block light. */
  darkSurfaces: number
  /** Standing cells reachable from the plaza, and how many of them are dark. */
  walkable: number
  darkWalkable: number
  /** Stairs you walk up with no head room over them. */
  blockedStairs: number
  /** Which targets can be walked to from the plaza. */
  reach: { nave: boolean, choir: boolean, northTower: boolean, southTower: boolean }
  /** Areas you can stand on (6 cells or more) that cannot be walked to from the plaza. */
  unreachable: number
}

/**
 * Checks a design: it fits the site, no blocks that fall, every block is held (6-neighbour) to the
 * ground and can go in bottom-up, every surface a mob could spawn on and every cell you can walk
 * to is lit, the nave, the choir and both tower halls can be walked to from the plaza, every place
 * you can stand can be walked to, and stairs have head room. Pure.
 */
export function validateCologne (d: CologneDesign, site?: { width: number, depth: number }): CologneCheck {
  const v = viewOf(d, COLOGNE_MATERIALS)
  const problems: string[] = []
  if (site && (d.width > site.width || d.depth > site.depth)) problems.push(`footprint ${d.width}x${d.depth} does not fit the site ${site.width}x${site.depth}`)
  const falling = [...new Set(d.palette.slice(2).map(nameOf).filter(nm => GRAVITY.test(nm)))]
  if (falling.length) problems.push(`blocks that fall: ${falling.join(', ')}`)
  const floating = floatingBlocks(d, v)
  if (floating) problems.push(`${floating} blocks float`)
  const hanging = hangingBlocks(d, v)
  if (hanging) problems.push(`${hanging} blocks have nothing under or beside them to build on`)
  const { darkSurfaces, walk, darkWalkable } = lightAndWalk(d, v, d.start)
  if (darkSurfaces) problems.push(`${darkSurfaces} surfaces a mob could spawn on are dark`)
  if (darkWalkable) problems.push(`${darkWalkable} cells you can walk to are dark`)
  const blockedStairs = stairsWithoutHeadRoom(d, v)
  if (blockedStairs) problems.push(`${blockedStairs} stairs have no head room to walk up`)
  const has = (p: XYZ) => walk.has((p.y * d.depth + p.z) * d.width + p.x)
  const reach = { nave: has(d.targets.nave), choir: has(d.targets.choir), northTower: has(d.targets.northTower), southTower: has(d.targets.southTower) }
  if (d.options.interior) for (const [k, ok] of Object.entries(reach)) if (!ok) problems.push(`the ${k} cannot be walked to from the plaza`)
  const areas = unreachableAreas(v, walk)
  const unreachable = unreachableProblem(areas)
  if (unreachable) problems.push(unreachable)
  return { ok: !problems.length, problems, floating, hanging, darkSurfaces, walkable: walk.size, darkWalkable, blockedStairs, reach, unreachable: areas.length }
}

// ------------------------------------------------------------------ counts and blueprint

/** Blocks by name (footing counted under "footing", not in the total), and totals. Pure. */
export function cologneCounts (d: CologneDesign): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  return blockCounts(d, FOOTING)
}

/** The design as a Blueprint for the builder (west front facing south as drawn, site "here"). Pure. */
export function cologneBlueprint (d: CologneDesign, name = 'cologne_cathedral'): Blueprint {
  const o = d.options
  const extras = [o.spires ? 'open-work spires and a crossing spire' : 'the towers unfinished at the octagon', o.buttresses && 'flying buttresses', o.interior && 'nave, aisles, crossing piers and the shrine inside'].filter(Boolean).join(', ')
  return voxelBlueprint(d, {
    name,
    description: `Cologne Cathedral ${d.width}x${d.depth}, ${d.height} high: twin west towers ${d.heights.towers} high, a five-aisled nave vaulted at ${d.heights.vault}, a three-aisled transept, the choir with an apse and seven chapels, ${extras}`,
    meta: { tags: ['monument', 'cathedral', 'church', 'gothic', 'cologne', 'decoration'], style: 'gothic', source: 'designed (cologneCathedralPlan)' },
    footing: { role: FOOTING, default: 'smooth_stone', accept: FOOTING_ACCEPT }
  })
}

// ------------------------------------------------------------------ previews

const GLYPH: Record<string, string> = {
  [WALL]: '#', [CRACKED]: '#', [BAND]: '=', [TRACERY]: 't', [ROSE]: '@', [PINNACLE]: '|', [FINIAL]: '+', [ROOF]: 'R', [FLOOR]: '.', [PAVING]: ',',
  [SHRINE_BASE]: 'B', [GOLD]: 'G', [LIGHT]: '*', deepslate_brick_stairs: '^', deepslate_brick_slab: '_', deepslate_tile_stairs: '^', deepslate_tile_slab: '_', polished_tuff_slab: '_',
  [FOOTING]: ' '
}
const glyph = (key: string) => GLYPH[nameOf(key)] ?? (/stained_glass/.test(key) ? 'o' : '?')

/** Top view: the highest block of each column, north (the apse) at the top. `step` 2 halves it. Pure. */
export function cologneTopView (d: CologneDesign, step = 1): string {
  return topView(d, glyph, step)
}

/** Front elevation from the south (the west front): the southernmost block of each x and height, top row first. Pure. */
export function cologneFrontView (d: CologneDesign, step = 1): string {
  return frontView(d, glyph, step)
}

/** The legend for the previews. */
export const COLOGNE_LEGEND = '# deepslate bricks, = blackstone band, t tuff tracery, @ rose centre, | pinnacle, + finial, R roof tiles, ^ stairs, _ slab, o stained glass, . floor, , paving, B shrine base, G gold, * light'
