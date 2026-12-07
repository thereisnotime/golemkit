// Cathedral of Brasília: a parametric Catedral Metropolitana after Oscar Niemeyer, as pure data.
// A hyperboloid crown of 16 identical curved white ribs rising from a ring about 60 across,
// pinched to a narrow waist near the top where a ring roof with a glass oculus closes the nave,
// then flaring out into the open crown with the rib tips pointing up and out; stained glass in
// broad blue, white and green bands between the ribs (Marianne Peretti's glass) or clear glass;
// the nave floor sunk below the plaza, entered from the south through a dark ramp and a tunnel
// under the reflecting pool; the pool round the crown with a walkway border; four bronze
// evangelists on the plaza by the ramp; the free-standing bell tower (a tall slender slab with
// four bells in an opening at the top) and the low white dome of the baptistery to the east; white
// plaza paving. Rib steps are capped with stairs (slabs at the tips) so the curves read smooth and
// nothing spawns on them; light blocks hidden in the plaza and the nave floor light the rest.
// Every block can go in bottom-up: each one has a block under it or beside it in its own layer.
//
// Nothing here touches the game. `designBrasilia` paints a voxel grid (src/skills/voxelPlan.ts),
// `validateBrasilia` checks it (held, bottom-up, nothing falls, lit, the nave and the baptistery
// reachable from the plaza, no place to stand that cannot be walked to, stairs with head room, the
// pool water enclosed, fits the site),
// `brasiliaBlueprint` turns it into a Blueprint the big-build section loop executes, and
// `brasiliaTopView` / `brasiliaFrontView` print it. The generated design is registered as
// `brasilia_cathedral` in brasiliaCathedral.ts. Unit tests: test/brasilia-cathedral.test.ts.
import type { Blueprint } from './blueprint.ts'
import {
  Grid, nameOf, viewOf, gridView, lightUp, walkable, hangingCells, hangingBlocks, floatingBlocks, lightAndWalk, stairsWithoutHeadRoom,
  blockCounts, voxelBlueprint, topView, frontView, open, unreachableAreas, unreachableProblem,
  type VoxelDesign, type Materials, type View
} from './voxelPlan.ts'

// ------------------------------------------------------------------ options

export type BrasiliaGlass = 'peretti' | 'clear'
export const BRASILIA_GLASS: readonly BrasiliaGlass[] = ['peretti', 'clear']

export interface BrasiliaOptions {
  /** Every size and height (0.6 to 1.5): 1 is a crown 60 across and about 40 high. */
  scale: number
  /** The reflecting pool round the crown (else paving with a low rail). */
  pool: boolean
  /** The free-standing bell tower. */
  bellTower: boolean
  /** The four evangelists by the entrance ramp. */
  statues: boolean
  /** Glass between the ribs: Peretti's blue, white and green bands, or clear. */
  glass: BrasiliaGlass
}

export const BRASILIA_DEFAULTS: BrasiliaOptions = { scale: 1, pool: true, bellTower: true, statues: true, glass: 'peretti' }

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** The options with defaults; scale clamped to 0.6..1.5, unknown glass falls back to Peretti's. Pure. */
export function brasiliaOptions (raw: Partial<BrasiliaOptions> = {}): BrasiliaOptions {
  const d = BRASILIA_DEFAULTS
  return {
    scale: clamp(Number(raw.scale ?? d.scale) || d.scale, 0.6, 1.5),
    pool: raw.pool === undefined ? d.pool : !!raw.pool,
    bellTower: raw.bellTower === undefined ? d.bellTower : !!raw.bellTower,
    statues: raw.statues === undefined ? d.statues : !!raw.statues,
    glass: BRASILIA_GLASS.includes(raw.glass as BrasiliaGlass) ? raw.glass as BrasiliaGlass : d.glass
  }
}

// ------------------------------------------------------------------ materials

const PERETTI = ['blue_stained_glass', 'light_blue_stained_glass', 'white_stained_glass', 'light_blue_stained_glass', 'cyan_stained_glass', 'lime_stained_glass', 'white_stained_glass', 'light_blue_stained_glass']

/** Every block the cathedral uses. */
export const BRASILIA_BLOCKS = [
  'white_concrete', 'quartz_block', 'smooth_quartz', 'smooth_quartz_stairs', 'smooth_quartz_slab', 'calcite', 'diorite_wall',
  'blue_stained_glass', 'light_blue_stained_glass', 'white_stained_glass', 'cyan_stained_glass', 'lime_stained_glass', 'glass',
  'water', 'polished_deepslate', 'polished_deepslate_stairs', 'polished_blackstone_wall',
  'waxed_exposed_cut_copper', 'waxed_exposed_copper', 'waxed_weathered_copper', 'waxed_exposed_cut_copper_stairs',
  'bell', 'sea_lantern'
] as const

/** The footing role: smooth stone where the ground dips, any natural ground already there counts. */
export const FOOTING = 'footing'
const FOOTING_ACCEPT = '^(smooth_stone|stone_bricks|dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|moss_block|stone|granite|diorite|andesite|deepslate|tuff|calcite|gravel|sand|red_sand|sandstone|red_sandstone|clay|terracotta|cobblestone|mossy_cobblestone|dirt_path|farmland|snow_block)$'

const LIGHT = 'sea_lantern'
/** Block light every walkable cell and surface gets (sea lanterns give 15: one within about 5 blocks). */
const BRIGHT = 10
const LIGHTS = new Set([LIGHT])
const RIB = 'white_concrete'
const RING = 'quartz_block'
const PAVING = 'calcite'
const BORDER = 'smooth_quartz'
const DARK = 'polished_deepslate'
/** Blocks a light may replace when a surface needs light (full, opaque, part of the look). */
const LIGHT_HOSTS = new Set([PAVING, BORDER, RING, DARK, RIB])
const GRAVITY = /(^|_)sand$|gravel|concrete_powder|^snow$|anvil|scaffolding|dragon_egg|pointed_dripstone|suspicious/
const THIN = /_wall$|_fence$|_trapdoor$|glass|^iron_bars$/

/** What the cathedral's blocks do: glass, water, bells, stairs and slabs let light through, nothing spawns on them (top halves aside). */
export const BRASILIA_MATERIALS: Materials = {
  lights: LIGHTS,
  passes: k => { const n = nameOf(k); return THIN.test(n) || n === 'water' || n === 'bell' || /_stairs$/.test(n) || (/_slab$/.test(n) && !k.includes('type=double')) },
  noSpawn: k => {
    const n = nameOf(k)
    if (THIN.test(n) || n === 'water' || n === 'bell') return true
    if (/_stairs$/.test(n)) return !k.includes('half=top')
    if (/_slab$/.test(n)) return k.includes('type=bottom')
    return false
  },
  noStand: k => /_wall$|_fence$|^water$|^bell$/.test(nameOf(k))
}

// ------------------------------------------------------------------ the design

type XYZ = { x: number, y: number, z: number }
type Facing = 'north' | 'south' | 'east' | 'west'
const cardinal = (dx: number, dz: number): Facing => (Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north'))

export interface BrasiliaDesign extends VoxelDesign {
  options: BrasiliaOptions
  /** Crown centre (local x, z), rib foot radius, waist radius and height, tip height (above the plaza). */
  crown: { x: number, z: number, foot: number, waist: number, waistHeight: number, top: number }
  /** Where a visitor starts (on the plaza south of the ramp) and the places they must reach. */
  start: XYZ
  targets: { nave: XYZ, baptistery: XYZ }
  /** Light blocks added to light surfaces the base layout left dark. */
  extraLights: number
}

const RIBS = 16

/** Paints the cathedral. Pure and deterministic: the same options give the same building. */
export function designBrasilia (raw: Partial<BrasiliaOptions> = {}): BrasiliaDesign {
  const o = brasiliaOptions(raw)
  const s = o.scale
  // -------- the crown's profile: radius of the rib surface by height above the plaza
  const rb = Math.round(29 * s) // foot radius
  const rw = Math.max(3, Math.round(6 * s)) // waist radius
  const hw = Math.round(27 * s) // waist height (the ring roof)
  const top = Math.round(36 * s) // rib tips
  const rt = Math.round(13 * s) // tip radius
  const r = (h: number) => (h <= hw
    ? rw + (rb - rw) * Math.pow(Math.max(0, 1 - h / hw), 1.5)
    : rw + (rt - rw) * Math.pow(Math.min(1, (h - hw) / (top - hw)), 1.6))
  /** The surface across one layer: wide enough that the layers overlap (closed glass, bottom-up). */
  const surfIn = (h: number) => Math.min(r(h - 0.5), r(h + 0.5)) - 0.75
  const surfOut = (h: number) => Math.max(r(h - 0.5), r(h + 0.5)) + 0.75
  const k = Math.max(0.9, s)
  /** Rib half width along the ring (blocks): thin at the foot, widest below the waist, tapering to the tips. */
  const ribHalf = (h: number) => (h <= hw ? 0.8 + 1.0 * Math.sin((Math.PI / 2) * h / hw) : 1.8 - 1.0 * (h - hw) / (top - hw)) * k
  /** How far a rib stands out of the glass (deepest under the ring roof, the boomerang). */
  const ribOut = (h: number) => (h <= hw ? 1 + 1.2 * Math.exp(-(((h - 0.75 * hw) / (0.3 * hw)) ** 2)) : 0.25) * Math.max(1, s)
  const ringIn = surfIn(1)
  const ringOut = surfOut(1) + ribOut(1) + 0.6
  const poolW = Math.max(2, Math.round(3 * s))
  const poolOut = ringOut + poolW
  const borderOut = poolOut + 2
  const R = Math.ceil(borderOut)
  const margin = 3
  // -------- the site
  const cx = R + margin
  const cz = R + margin
  const zOpen = cz + R + 1 // first cell of the open ramp cut
  const bR = Math.max(4, Math.round(7 * s))
  const bH = Math.max(4, Math.round(5 * s))
  const bx = cx + R + 3 + bR
  const bz = cz - Math.round(12 * s)
  const tx = bx
  const tz = cz + Math.round(16 * s)
  const Th = Math.max(14, Math.round(26 * s))
  const W = bx + bR + margin + 1
  const D = zOpen + 11
  const gl = 5 // plaza surface layer; the nave floor is layer 1, its walk level 4 under the plaza's
  const H = gl + top + 3
  const g = new Grid(W, H, D)
  const set = (x: number, y: number, z: number, key: string) => g.set(x, y, z, key)
  const am = (v: number, m: number) => ((Math.round(Math.abs(v)) % m) + m) % m

  const glassAt = (x: number, y: number, z: number) => {
    if (o.glass === 'clear') return 'glass'
    const th = Math.atan2(z - cz, x - cx)
    const h = y - gl
    const swirl = th / (2 * Math.PI) * 2 + h / hw * 1.25 + 0.18 * Math.sin(3 * th + h * 0.3)
    return PERETTI[((Math.floor(swirl * 4) % PERETTI.length) + PERETTI.length) % PERETTI.length]!
  }
  /** Distance along the ring from the nearest rib's centre line (ribs sit off the axes, gaps on them). */
  const fromRib = (dx: number, dz: number, rho: number) => {
    const t = Math.atan2(dz, dx) / (2 * Math.PI / RIBS) - 0.5
    return Math.abs(t - Math.round(t)) * (2 * Math.PI / RIBS) * rho
  }

  // -------- 1. the plaza, the crown's foundation ring, the sunken nave, the pool and its border
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx
      const dz = z - cz
      const rho = Math.hypot(dx, dz)
      set(x, gl - 2, z, FOOTING)
      set(x, gl - 1, z, FOOTING)
      set(x, gl, z, am(dx, 5) === 0 && am(dz, 5) === 0 ? LIGHT : PAVING)
      if (rho < ringIn) {
        // the nave: a floor four under the plaza with a light grid, clear up to the plaza
        set(x, 0, z, FOOTING)
        set(x, 1, z, am(dx, 4) === 2 && am(dz, 4) === 2 ? LIGHT : BORDER)
        for (let y = 2; y <= gl; y++) set(x, y, z, 'air')
      } else if (rho < ringOut) {
        set(x, 0, z, FOOTING)
        for (let y = 1; y <= gl; y++) set(x, y, z, RING)
      } else if (rho < poolOut) {
        if (o.pool) {
          // the reflecting pool, two deep (one over the tunnel)
          const overTunnel = Math.abs(dx) <= 3 && dz > 0
          set(x, gl - 3, z, FOOTING)
          set(x, gl - 2, z, overTunnel ? DARK : RIB)
          set(x, gl - 1, z, overTunnel ? DARK : 'water')
          set(x, gl, z, 'water')
        } else {
          set(x, gl, z, PAVING)
          if (rho < ringOut + 1.2) set(x, gl + 1, z, 'diorite_wall')
        }
      } else if (rho < borderOut) {
        set(x, gl, z, BORDER)
      }
    }
  }
  // the altar in the middle of the nave
  for (let dx = -1; dx <= 1; dx++) set(cx + dx, 2, cz - 2, RING)

  // -------- 2. the crown: glass between the ribs up to the ring roof, the ribs flaring above it
  const oculus = rw - 2.5
  for (let h = 1; h <= top; h++) {
    const y = gl + h
    const sIn = surfIn(h)
    const sOut = surfOut(h)
    const half = ribHalf(h)
    const out = ribOut(h)
    const span = Math.ceil(Math.max(sOut + out, rt + 2))
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        const x = cx + dx
        const z = cz + dz
        const rho = Math.hypot(dx, dz)
        const rib = fromRib(dx, dz, rho) <= half
        if (h < hw) {
          if (rho < sIn) set(x, y, z, 'air')
          else if (rib && rho <= sOut + out) set(x, y, z, RIB)
          else if (rho <= sOut) set(x, y, z, glassAt(x, y, z))
        } else if (h === hw) {
          // the ring roof: a white ring with a glass oculus, the ribs running through it
          if (rib && rho >= sIn - 0.25 && rho <= sOut + out) set(x, y, z, RIB)
          else if (rho < oculus) set(x, y, z, o.glass === 'clear' ? 'glass' : 'light_blue_stained_glass')
          else if (rho <= sOut) set(x, y, z, RING)
        } else {
          if (rho < sIn - 0.25) set(x, y, z, 'air')
          else if (rib && rho <= sOut + out) set(x, y, z, RIB)
        }
      }
    }
  }

  // -------- 3. the entrance: a dark ramp down from the plaza and a tunnel under the pool into the
  // nave, 5 wide, steps two deep (a gentle walk down), a white portal with lights at its head so it
  // reads from the plaza (the real one is a plain dark cut, easy to miss from above)
  const half = 2 // clear half width (5 wide); the side walls at half + 1
  const steps = gl - 1 // from the nave floor (layer 1) up to the plaza's surface
  const rampEnd = zOpen + 2 * steps // the last step, flush with the plaza
  const zTunnel = cz + Math.floor(ringIn) - 1
  for (let z = zTunnel; z <= rampEnd; z++) {
    for (let dx = -half - 1; dx <= half + 1; dx++) {
      const x = cx + dx
      const rho = Math.hypot(dx, z - cz)
      if (rho < ringIn) continue // inside the nave already
      const edge = Math.abs(dx) === half + 1
      if (z < zOpen) {
        // the tunnel: floor, two clear, a ceiling (the ring, the pool floor or the plaza's underside)
        if (edge) { for (let y = 1; y <= gl - 1; y++) if (g.get(x, y, z) !== RING) set(x, y, z, DARK); continue }
        set(x, 1, z, DARK)
        set(x, 2, z, 'air')
        set(x, 3, z, 'air')
        if (g.get(x, 4, z) !== RING && g.get(x, 4, z) !== 'water') set(x, 4, z, DARK)
        continue
      }
      // the open cut: a landing, then the steps up to the plaza going south, two cells each, walls and a parapet
      const j = z - zOpen // 0 landing, then 1..2*steps
      if (edge) {
        for (let y = 1; y <= gl; y++) set(x, y, z, DARK)
        set(x, gl + 1, z, 'polished_blackstone_wall')
        continue
      }
      const k = Math.ceil(j / 2) // which step
      const stepY = 1 + k
      const front = j % 2 === 1 // the first cell of a step is the stair, the second its tread
      for (let y = 1; y < stepY; y++) set(x, y, z, DARK)
      set(x, stepY, z, j === 0 ? DARK : front ? 'polished_deepslate_stairs[facing=south,half=bottom]' : DARK)
      for (let y = stepY + 1; y <= gl + 2; y++) set(x, y, z, 'air')
    }
  }
  for (let dx = -half - 1; dx <= half + 1; dx++) set(cx + dx, gl + 1, zOpen - 1, 'polished_blackstone_wall')
  // the portal at the head of the ramp: white posts with lights on top, a lintel with a light in its
  // middle, capped with slabs (its top is not a ledge to stand on)
  const zp = rampEnd + 1
  for (const sx of [-1, 1]) {
    const x = cx + sx * (half + 1)
    for (let y = gl + 1; y <= gl + 4; y++) set(x, y, zp, y === gl + 4 ? LIGHT : 'smooth_quartz')
    set(x, gl + 5, zp, 'smooth_quartz')
  }
  for (let dx = -half; dx <= half; dx++) {
    set(cx + dx, gl + 5, zp, dx === 0 ? LIGHT : 'smooth_quartz')
    for (let y = gl + 1; y <= gl + 4; y++) set(cx + dx, y, zp, 'air')
  }
  for (let dx = -half - 1; dx <= half + 1; dx++) set(cx + dx, gl + 6, zp, 'smooth_quartz_slab[type=bottom]')

  // -------- 4. the evangelists: four bronze figures on the plaza by the ramp
  if (o.statues) {
    const zs = zOpen + 2
    for (const [dx, side] of [[-7, -1], [-4, 1], [4, -1], [7, 1]] as const) {
      const x = cx + dx
      set(x, gl + 1, zs, 'waxed_exposed_cut_copper')
      set(x, gl + 2, zs, 'waxed_exposed_cut_copper')
      set(x, gl + 3, zs, 'waxed_exposed_copper')
      set(x, gl + 4, zs, 'waxed_weathered_copper')
      // an arm held out (a book, a staff): an upside-down stair beside the body
      set(x + side, gl + 3, zs, `waxed_exposed_cut_copper_stairs[facing=${side > 0 ? 'west' : 'east'},half=top]`)
    }
  }

  // -------- 5. the bell tower: a tall slender slab with four bells in an opening at the top
  if (o.bellTower) {
    for (let x = tx - 3; x <= tx + 2; x++) {
      for (let z = tz; z <= tz + 1; z++) {
        for (let h = 1; h <= Th; h++) {
          const opening = h >= Th - 4 && h <= Th - 3 && x >= tx - 2 && x <= tx + 1
          set(x, gl + h, z, opening ? 'air' : RIB)
        }
        set(x, gl + Th + 1, z, 'smooth_quartz_slab[type=bottom]')
        set(x, gl, z, BORDER)
      }
    }
    for (let x = tx - 2; x <= tx + 1; x++) {
      set(x, gl + Th - 4, tz, 'bell[attachment=floor,facing=north]')
      set(x, gl + Th - 4, tz + 1, 'smooth_quartz_slab[type=bottom]')
    }
  }

  // -------- 6. the baptistery: a low white dome with a door facing the crown
  for (let dz = -bR; dz <= bR; dz++) {
    for (let dx = -bR; dx <= bR; dx++) {
      const rho = Math.hypot(dx, dz)
      for (let h = 1; h <= bH; h++) {
        const hh = h - 0.5
        if ((rho / bR) ** 2 + (hh / bH) ** 2 > 1) continue
        const inside = (rho / (bR - 1.5)) ** 2 + (hh / (bH - 1.5)) ** 2 < 1
        const door = dx < 0 && Math.abs(dz) <= 1 && h <= 2
        set(bx + dx, gl + h, bz + dz, inside || door ? 'air' : RIB)
      }
    }
  }
  set(bx, gl, bz, LIGHT)

  // -------- 7. every block bottom-up: a rib or glass block with nothing under or beside it gets one under it
  const view = () => gridView(g, gl, BRASILIA_MATERIALS)
  const des = (): VoxelDesign => ({ width: W, depth: D, height: H, cells: g.cells, palette: g.palette, groundLayer: gl })
  for (let pass = 0; pass < 8; pass++) {
    const hanging = hangingCells(des(), view())
    let fixed = 0
    for (let i = 0; i < hanging.length; i++) {
      if (!hanging[i]) continue
      const x = i % W
      const rest = (i - x) / W
      const z = rest % D
      const y = (rest - z) / D
      const key = g.get(x, y, z)
      if (y - 1 <= gl || !(key === RIB || key === RING || THIN.test(key))) continue
      const below = g.get(x, y - 1, z)
      if (below !== 'air' && below !== '') continue
      set(x, y - 1, z, key)
      fixed++
    }
    if (!fixed) break
  }

  // -------- 8. caps: stairs on the rib and dome steps (rising the way the surface goes), slabs where flat
  {
    const v = view()
    const caps: [number, number, number, string][] = []
    for (let y = gl; y < H - 1; y++) {
      for (let z = 0; z < D; z++) {
        for (let x = 0; x < W; x++) {
          const key = g.get(x, y, z)
          if (key !== RIB && key !== RING) continue
          if (!open(v, x, y + 1, z) || !open(v, x, y + 2, z)) continue
          const h = y - gl
          const inCrown = Math.hypot(x - cx, z - cz) < ringOut + 1
          const inDome = Math.hypot(x - bx, z - bz) <= bR + 0.5
          let up: Facing | null = null
          if (key === RIB && inCrown && h > 0 && h < top) up = h < hw ? cardinal(cx - x, cz - z) : h > hw ? cardinal(x - cx, z - cz) : null
          if (key === RIB && inDome) up = cardinal(bx - x, bz - z)
          if (up && open(v, x, y + 3, z)) caps.push([x, y + 1, z, `smooth_quartz_stairs[facing=${up},half=bottom]`])
          else caps.push([x, y + 1, z, 'smooth_quartz_slab[type=bottom]'])
        }
      }
    }
    for (const [x, y, z, key] of caps) set(x, y, z, key)
  }

  // -------- 9. light every surface a mob could spawn on and every cell a visitor can walk to
  const start = { x: cx, y: gl + 1, z: D - 2 }
  const reachable: XYZ[] = []
  for (const i of walkable(view(), start)) {
    const x = i % W
    const rest = (i - x) / W
    const z = rest % D
    reachable.push({ x, y: (rest - z) / D, z })
  }
  // bright, not just safe: every walkable cell and surface at block light 10 or more (owner: "really dark")
  const extraLights = lightUp(g, gl, BRASILIA_MATERIALS, LIGHT_HOSTS, () => LIGHT, reachable, BRIGHT)

  return {
    options: o,
    width: W,
    depth: D,
    height: H,
    cells: g.cells,
    palette: g.palette,
    groundLayer: gl,
    crown: { x: cx, z: cz, foot: rb, waist: rw, waistHeight: hw, top },
    start,
    targets: { nave: { x: cx, y: 2, z: cz + 3 }, baptistery: { x: bx, y: gl + 1, z: bz } },
    extraLights
  }
}

// ------------------------------------------------------------------ validation

export interface BrasiliaCheck {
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
  /** Water with air (or nothing) beside or under it: it would flow out. */
  leakingWater: number
  /** Which targets can be walked to from the plaza. */
  reach: { nave: boolean, baptistery: boolean }
  /** Areas you can stand on (6 cells or more) that cannot be walked to from the plaza. */
  unreachable: number
}

/** Water cells with a side or the bottom open (air, unset above ground, the grid's edge). Pure. */
export function leakingWater (d: VoxelDesign, v: View): number {
  let n = 0
  for (let y = 0; y < d.height; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        if (v.at(x, y, z) !== 'water') continue
        const leak = ([[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]] as const).some(([dx, dy, dz]) => {
          const nx = x + dx
          const ny = y + dy
          const nz = z + dz
          if (nx < 0 || ny < 0 || nz < 0 || nx >= d.width || nz >= d.depth) return true
          const k = v.at(nx, ny, nz)
          if (k === '') return ny > d.groundLayer
          return k === 'air'
        })
        if (leak) n++
      }
    }
  }
  return n
}

/**
 * Checks a design: it fits the site, no blocks that fall, every block is held (6-neighbour) to the
 * ground and can go in bottom-up, every surface a mob could spawn on and every cell you can walk
 * to is lit, the nave and the baptistery can be walked to from the plaza, every place you can
 * stand can be walked to, stairs have head room, and the pool water is enclosed. Pure.
 */
export function validateBrasilia (d: BrasiliaDesign, site?: { width: number, depth: number }): BrasiliaCheck {
  const v = viewOf(d, BRASILIA_MATERIALS)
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
  const leaking = leakingWater(d, v)
  if (leaking) problems.push(`${leaking} water blocks would flow out of the pool`)
  const has = (p: XYZ) => walk.has((p.y * d.depth + p.z) * d.width + p.x)
  const reach = { nave: has(d.targets.nave), baptistery: has(d.targets.baptistery) }
  for (const [k, ok] of Object.entries(reach)) if (!ok) problems.push(`the ${k} cannot be walked to from the plaza`)
  const areas = unreachableAreas(v, walk)
  const unreachable = unreachableProblem(areas)
  if (unreachable) problems.push(unreachable)
  return { ok: !problems.length, problems, floating, hanging, darkSurfaces, walkable: walk.size, darkWalkable, blockedStairs, leakingWater: leaking, reach, unreachable: areas.length }
}

// ------------------------------------------------------------------ counts and blueprint

/** Blocks by name (footing counted under "footing", not in the total), and totals. Pure. */
export function brasiliaCounts (d: BrasiliaDesign): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  return blockCounts(d, FOOTING)
}

/** The design as a Blueprint for the builder (entrance ramp facing south as drawn, site "here"). Pure. */
export function brasiliaBlueprint (d: BrasiliaDesign, name = 'brasilia_cathedral'): Blueprint {
  const o = d.options
  const extras = [o.pool && 'reflecting pool', o.bellTower && 'bell tower', o.statues && 'four evangelists', o.glass === 'clear' ? 'clear glass' : 'Peretti stained glass'].filter(Boolean).join(', ')
  return voxelBlueprint(d, {
    name,
    description: `Cathedral of Brasília ${d.width}x${d.depth}, ${d.height} high: a hyperboloid crown of 16 curved ribs ${2 * d.crown.foot + 1} across, ring roof at the waist, sunken nave entered by a ramp and tunnel, baptistery, ${extras}`,
    meta: { tags: ['monument', 'cathedral', 'church', 'modernist', 'niemeyer', 'decoration'], style: 'modernist', source: 'designed (brasiliaCathedralPlan)' },
    footing: { role: FOOTING, default: 'smooth_stone', accept: FOOTING_ACCEPT }
  })
}

// ------------------------------------------------------------------ previews

const GLYPH: Record<string, string> = {
  white_concrete: '#', quartz_block: 'Q', smooth_quartz: '=', smooth_quartz_stairs: '^', smooth_quartz_slab: '_', calcite: '.', diorite_wall: '|',
  blue_stained_glass: 'b', light_blue_stained_glass: 'l', white_stained_glass: 'w', cyan_stained_glass: 'c', lime_stained_glass: 'g', glass: 'o',
  water: '~', polished_deepslate: 'D', polished_deepslate_stairs: 'v', polished_blackstone_wall: '|',
  waxed_exposed_cut_copper: 'B', waxed_exposed_copper: 'B', waxed_weathered_copper: 'B', waxed_exposed_cut_copper_stairs: 'B',
  bell: 'A', sea_lantern: '*', [FOOTING]: ','
}
const glyph = (key: string) => GLYPH[nameOf(key)] ?? '?'

/** Top view: the highest block of each column, north at the top. `step` 2 halves it. Pure. */
export function brasiliaTopView (d: BrasiliaDesign, step = 1): string {
  return topView(d, glyph, step)
}

/** Front elevation from the south: the southernmost block of each x and height, top row first. Pure. */
export function brasiliaFrontView (d: BrasiliaDesign, step = 1): string {
  return frontView(d, glyph, step)
}

/** The legend for the previews. */
export const BRASILIA_LEGEND = '# white concrete, Q quartz, = smooth quartz, ^ stairs, _ slab, . calcite paving, | wall, b l w c g stained glass (blue, light blue, white, cyan, lime), o clear glass, ~ water, D deepslate, v ramp stairs, B bronze, A bell, * light, , footing'
