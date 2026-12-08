// Ice palace: a parametric, symmetric fairy-tale ice castle as pure data. An octagonal terrace
// with a grand staircase and a gatehouse, translucent curtain walls (blue glass between ice
// pilasters, snow trim, crenellations, a wall walk), four corner towers and two gate towers with
// conical spires, a frozen courtyard with ice spikes and a snow path, and a central keep: a
// podium with a wide staircase up to an arched entrance, three tapering octagonal tiers with
// arched windows, cornices and parapets, slender solid turrets, a balcony over the entrance, a
// pointed crown and a tall central spire. Light blocks hidden in floors, roofs and spires light
// every surface a mob could spawn on. Every place to stand can be walked to from the outer
// staircase: spiral steps in the corner towers (or flights against the wall in small palaces) up to
// the wall walk, which runs all round through the towers and passages in the gate towers; doors
// from the hall and the second tier out onto the podium and the first roof terrace, two flights up
// the hall into the second tier and wall stairs up it to the second roof terrace and the third
// tier; the crown's roof slopes up to the spire.
//
// Nothing here touches the game. `designIcePalace` paints a voxel grid, `validatePalace` checks
// it (supported, buildable bottom-up, lit, every place to stand reachable, melt-safe, fits the
// site), `palaceBlueprint` turns it into a Blueprint the normal builder executes, and
// `palaceTopView` / `palaceFrontView` print it. The
// grid, light, spawn, walking and support checks are shared with the colosseum (voxelPlan.ts).
// Unit tests: test/ice-palace.test.ts.
import type { Blueprint } from './blueprint.ts'
import {
  Grid, UNSET, AIR, nameOf, viewOf, gridView, transparent, lightLevels, lightUp, walkable, floatingBlocks, hangingBlocks, lightAndWalk, stairsWithoutHeadRoom, unreachableAreas, unreachableProblem, blockCounts, voxelBlueprint, topView, frontView,
  type VoxelDesign, type Materials, type View
} from './voxelPlan.ts'

// ------------------------------------------------------------------ options

export interface PalaceOptions {
  /** Footprint side (odd), west-east and north-south. */
  size: number
  /** Layers at and under ground level that fill dips (natural ground already there counts). */
  footing: number
  /** Terrace height above the ground (steps of the outer staircase). */
  terrace: number
  /** Keep podium height above the courtyard (steps of the keep staircase). */
  podium: number
  /** Curtain wall height above the courtyard. */
  wallHeight: number
  /** Corner tower radius and height above the courtyard. */
  towerRadius: number
  towerHeight: number
  /** Corner tower spire height. */
  towerSpire: number
  /** Keep: first tier's octagon radius and the three tiers' total height. */
  keepRadius: number
  keepHeight: number
  /** Central spire above the crown. */
  spireHeight: number
  /** Grid spacing of the light blocks in floors and roofs. */
  lightSpacing: number
  /** Ice spikes on each side of the courtyard path. */
  spikes: number
  /** Plain ice in tower windows where no light can melt it (the rest becomes glass). */
  useIce: boolean
}

export const PALACE_DEFAULTS: PalaceOptions = {
  size: 61,
  footing: 3,
  terrace: 2,
  podium: 4,
  wallHeight: 8,
  towerRadius: 3,
  towerHeight: 24,
  towerSpire: 14,
  keepRadius: 11,
  keepHeight: 44,
  spireHeight: 18,
  lightSpacing: 6,
  spikes: 3,
  useIce: true
}

const odd = (n: number) => (n % 2 ? n : n + 1)

/**
 * The options with defaults; `scale` (0.35 to 1.5) shrinks or grows every size and height from
 * the defaults first, then explicit values win. Pure.
 */
export function palaceOptions (raw: Partial<PalaceOptions> & { scale?: number } = {}): PalaceOptions {
  const s = Math.min(1.5, Math.max(0.35, Number(raw.scale ?? 1) || 1))
  const d = PALACE_DEFAULTS
  const sc = (v: number, min: number) => Math.max(min, Math.round(v * s))
  const base: PalaceOptions = {
    size: odd(sc(d.size, 25)),
    footing: d.footing,
    terrace: sc(d.terrace, 1),
    podium: sc(d.podium, 2),
    wallHeight: sc(d.wallHeight, 6),
    towerRadius: sc(d.towerRadius, 2),
    towerHeight: sc(d.towerHeight, 12),
    towerSpire: sc(d.towerSpire, 6),
    keepRadius: sc(d.keepRadius, 6),
    keepHeight: sc(d.keepHeight, 24),
    spireHeight: sc(d.spireHeight, 8),
    lightSpacing: d.lightSpacing,
    spikes: Math.max(1, Math.round(d.spikes * s)),
    useIce: d.useIce
  }
  const out = { ...base }
  for (const k of Object.keys(base) as (keyof PalaceOptions)[]) {
    const v = raw[k]
    if (v === undefined) continue
    if (k === 'useIce') out.useIce = !!v
    else if (typeof v === 'number' && Number.isFinite(v)) (out as unknown as Record<string, number>)[k] = Math.round(v)
  }
  out.size = odd(Math.min(121, Math.max(25, out.size)))
  out.footing = Math.min(6, Math.max(1, out.footing))
  out.terrace = Math.min(6, Math.max(1, out.terrace))
  out.podium = Math.min(8, Math.max(1, out.podium))
  out.keepRadius = Math.min(Math.floor(out.size / 4), Math.max(6, out.keepRadius))
  out.keepHeight = Math.max(18, out.keepHeight)
  out.lightSpacing = Math.min(10, Math.max(3, out.lightSpacing))
  return out
}

// ------------------------------------------------------------------ materials

/** Every block the palace uses (no gravity blocks, no snow layers). */
export const PALACE_BLOCKS = [
  'packed_ice', 'blue_ice', 'snow_block', 'quartz_block', 'quartz_pillar', 'calcite', 'polished_diorite',
  'light_blue_stained_glass', 'white_stained_glass', 'ice', 'sea_lantern', 'pearlescent_froglight',
  'quartz_stairs', 'diorite_wall'
] as const

/** The footing role: snow where the ground dips, any natural ground already there counts. */
export const FOOTING = 'footing'
const FOOTING_ACCEPT = '^(snow_block|packed_ice|blue_ice|ice|dirt|coarse_dirt|grass_block|podzol|mycelium|rooted_dirt|mud|moss_block|stone|granite|diorite|andesite|deepslate|tuff|calcite|gravel|sand|red_sand|sandstone|clay|terracotta|cobblestone|mossy_cobblestone|dirt_path|farmland)$'

const LIGHTS = new Set(['sea_lantern', 'pearlescent_froglight'])
/** Light passes (glass, ice, stairs, walls) and mobs don't spawn on top. */
const SEE_THROUGH = new Set(['light_blue_stained_glass', 'white_stained_glass', 'ice', 'quartz_stairs', 'diorite_wall'])
/** Blocks a light may replace when a surface needs light (full, opaque, part of the look). */
const LIGHT_HOSTS = new Set(['packed_ice', 'blue_ice', 'snow_block', 'quartz_block', 'calcite', 'polished_diorite'])
const GRAVITY = /sand$|gravel|concrete_powder|^snow$|anvil|scaffolding|dragon_egg|pointed_dripstone|suspicious/

/** What the palace's blocks do for light, spawning and standing. */
export const PALACE_MATERIALS: Materials = {
  lights: LIGHTS,
  passes: k => SEE_THROUGH.has(nameOf(k)),
  noSpawn: k => SEE_THROUGH.has(nameOf(k)),
  noStand: k => nameOf(k) === 'diorite_wall'
}

// ------------------------------------------------------------------ the grid

export { UNSET, AIR }

export interface PalaceDesign extends VoxelDesign {
  options: PalaceOptions
  /** Where the palace starts and where the keep hall is (local), for reachability. */
  start: { x: number, y: number, z: number }
  hall: { x: number, y: number, z: number }
  /** The top step of each corner tower's spiral (local, feet), for reachability. */
  towerTops: { x: number, y: number, z: number }[]
  /** Light blocks added to light surfaces the base layout left dark. */
  extraLights: number
  /** Plain ice turned into glass because a light would melt it. */
  iceToGlass: number
  /** The cells of the spires' cones: their steps are ornament, no place to stand. */
  spires: number[]
  /** One standing cell (local, feet) in each place a visitor must be able to walk to: the wall walk, the towers' floors, the keep's floors and terraces, the balcony. */
  places: { name: string, x: number, y: number, z: number }[]
}

// ------------------------------------------------------------------ shapes

/** Octagon of "radius" r (half width) with corners cut by ch, around a centre (dx, dz relative). */
const octagon = (r: number, ch: number) => (dx: number, dz: number) =>
  Math.abs(dx) <= r && Math.abs(dz) <= r && Math.abs(dx) + Math.abs(dz) <= 2 * r - ch
const disk = (r: number) => (dx: number, dz: number) => dx * dx + dz * dz <= (r + 0.5) * (r + 0.5)
type Shape = (dx: number, dz: number) => boolean
/** In the shape with a 4-neighbour outside it. */
const onShell = (s: Shape, dx: number, dz: number) => s(dx, dz) && (!s(dx + 1, dz) || !s(dx - 1, dz) || !s(dx, dz + 1) || !s(dx, dz - 1))
/**
 * The cells just inside a shape's shell as a loop of 4-neighbours, by angle (a diagonal gap gets
 * the inner cell between); `m` -1 mirrors the order west to east. Null when there is no such loop.
 */
function ringOf (shape: Shape, r: number, m = 1): { dx: number, dz: number }[] | null {
  const inside = (dx: number, dz: number) => shape(dx, dz) && !onShell(shape, dx, dz)
  const N4 = [[m, 0], [-m, 0], [0, 1], [0, -1]] as const
  const rim: { dx: number, dz: number }[] = []
  for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if (inside(dx, dz) && N4.some(([a, b]) => onShell(shape, dx + a, dz + b))) rim.push({ dx, dz })
  if (rim.length < 8) return null
  rim.sort((a, b) => Math.atan2(a.dz, a.dx * m) - Math.atan2(b.dz, b.dx * m))
  const ring: { dx: number, dz: number }[] = []
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i]!
    const b = rim[(i + 1) % rim.length]!
    ring.push(a)
    const d = Math.abs(a.dx - b.dx) + Math.abs(a.dz - b.dz)
    if (d === 1) continue
    if (d !== 2 || a.dx === b.dx || a.dz === b.dz) return null
    const mid = [{ dx: a.dx, dz: b.dz }, { dx: b.dx, dz: a.dz }].find(q => inside(q.dx, q.dz) && !rim.some(c => c.dx === q.dx && c.dz === q.dz))
    if (!mid) return null
    ring.push(mid)
  }
  return ring
}

const STAIRS_N = 'quartz_stairs[facing=north,half=bottom]'
/** A bottom quartz stair climbed toward (dx, dz), one step along x or z. */
const stairTo = (dx: number, dz: number): string => `quartz_stairs[facing=${Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north')},half=bottom]`
const PILLAR = 'quartz_pillar[axis=y]'

// ------------------------------------------------------------------ the design

/** Paints the palace. Pure and deterministic: the same options give the same palace. */
export function designIcePalace (raw: Partial<PalaceOptions> & { scale?: number } = {}): PalaceDesign {
  const o = palaceOptions(raw)
  const W = o.size
  const D = o.size
  const cx = (W - 1) / 2
  const F = o.footing
  const groundLayer = F - 1
  const FL = F + o.terrace - 1 // courtyard floor
  const W0 = FL + 1 // courtyard walk level
  const zs = D - 1 - (o.terrace + 1) // platform's south edge (the outer staircase and a landing in front)
  const czp = zs / 2
  const Rx = cx
  const Rz = zs / 2
  const chP = Math.round(0.35 * Math.min(Rx, Rz))
  const platform = (x: number, z: number) => x >= 0 && x < W && z >= 0 && z <= zs &&
    Math.abs(x - cx) <= Rx && Math.abs(z - czp) <= Rz && Math.abs(x - cx) + Math.abs(z - czp) <= Rx + Rz - chP

  // keep geometry (needed for the height)
  const r1 = o.keepRadius
  const r2 = Math.max(4, Math.round(r1 * 0.72))
  const r3 = Math.max(3, Math.round(r1 * 0.45))
  const h1 = Math.max(8, Math.round(o.keepHeight * 0.36))
  const h2 = Math.max(7, Math.round(o.keepHeight * 0.32))
  const h3 = Math.max(6, o.keepHeight - h1 - h2)
  const PW = W0 + o.podium // keep hall walk level
  const B2 = PW + h1
  const B3 = B2 + h2
  const crownY = B3 + h3
  const H = Math.max(crownY + o.spireHeight + 3, W0 + o.towerHeight + o.towerSpire + 3)
  const g = new Grid(W, H, D)
  const czk = Math.round(zs * 0.42)
  const S = o.lightSpacing
  const am = (v: number, m: number) => ((Math.round(Math.abs(v)) % m) + m) % m

  // edge distance on the platform (4-neighbour steps from outside)
  const dist = new Int16Array(W * D).fill(-1)
  const queue: number[] = []
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      if (!platform(x, z)) continue
      if (!platform(x + 1, z) || !platform(x - 1, z) || !platform(x, z + 1) || !platform(x, z - 1)) { dist[z * W + x] = 0; queue.push(z * W + x) }
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i]!
    const x = p % W
    const z = (p - x) / W
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx
      const nz = z + dz
      if (!platform(nx, nz) || dist[nz * W + nx] !== -1) continue
      dist[nz * W + nx] = dist[p]! + 1
      queue.push(nz * W + nx)
    }
  }
  const edge = (x: number, z: number) => (platform(x, z) ? dist[z * W + x]! : -1)
  // position along the wall, for pilasters and merlons (symmetric about the centre lines)
  const along = (x: number, z: number) => (Math.abs(x - cx) / Rx < Math.abs(z - czp) / Rz ? Math.round(Math.abs(x - cx)) : Math.round(Math.abs(z - czp)))

  // keep regions
  const chK = (r: number) => Math.round(r * 0.6)
  const rp = r1 + 3
  const podiumShape = octagon(rp, chK(rp))
  const t1 = octagon(r1, chK(r1))
  const t2 = octagon(r2, chK(r2))
  const t3 = octagon(r3, chK(r3))
  const inKeepArea = (x: number, z: number) => podiumShape(x - cx, z - czk)
  const stairHalf = Math.max(3, Math.round(o.size * 0.11)) // outer staircase half width
  const keepStairHalf = Math.max(2, Math.round(r1 * 0.45))
  const keepStairSouth = czk + rp + o.podium // the lowest keep step
  const pathHalf = Math.max(1, Math.round(o.size / 30))

  // 1. footing under the platform, the outer staircase and its landing; terrace
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const front = z > zs && Math.abs(x - cx) <= stairHalf + 1
      if (!platform(x, z) && !front) continue
      for (let y = 0; y < F; y++) g.set(x, y, z, FOOTING)
      if (!platform(x, z)) continue
      const e = edge(x, z)
      for (let y = F; y <= FL; y++) g.set(x, y, z, e === 0 ? (y === FL ? 'quartz_block' : 'snow_block') : 'snow_block')
      if (e >= 2) {
        // the frozen courtyard: blue ice in a packed-ice lattice, a snow path to the keep
        const dx = Math.abs(x - cx)
        let floor = (am(x - cx, 4) === 0 || am(z - czp, 4) === 0) ? 'packed_ice' : 'blue_ice'
        if (z > keepStairSouth && dx <= pathHalf + 1) floor = dx <= pathHalf ? 'snow_block' : 'quartz_block'
        if (am(x - cx, S) === 0 && am(z - zs, S) === 0) floor = (am(x - cx, 2 * S) === 0) ? 'sea_lantern' : 'pearlescent_froglight'
        g.set(x, FL, z, floor)
        for (let y = W0; y < W0 + o.wallHeight; y++) g.set(x, y, z, 'air')
      }
    }
  }
  // the landing in front of the staircase: clear
  for (let x = Math.round(cx - stairHalf - 1); x <= Math.round(cx + stairHalf + 1); x++) {
    for (let z = zs + 1; z < D; z++) for (let y = F; y < F + o.terrace + 3; y++) if (g.get(x, y, z) === '') g.set(x, y, z, 'air')
  }
  // outer staircase: climbing north onto the terrace, quartz cheeks with lights at the foot
  for (let k = 0; k < o.terrace; k++) {
    const z = zs + o.terrace - k
    for (let x = Math.round(cx - stairHalf); x <= Math.round(cx + stairHalf); x++) {
      for (let y = F; y < F + k; y++) g.set(x, y, z, 'quartz_block')
      g.set(x, F + k, z, STAIRS_N)
    }
    for (const sx of [-1, 1]) {
      const x = Math.round(cx + sx * (stairHalf + 1))
      for (let y = F; y <= F + k; y++) g.set(x, y, z, 'quartz_block')
      g.set(x, F + k + 1, z, k === 0 ? 'sea_lantern' : 'calcite')
    }
  }

  // 2. curtain wall: two shells, glass between ice pilasters, snow trim, wall walk, merlons
  const wh = o.wallHeight
  // on a diagonal stretch the inner ring is a staircase of cells touching only at corners: a walk
  // you can't walk along. The cell inside each step (inner ring on both axes) joins it up.
  const joins = (x: number, z: number) => edge(x, z) === 2 &&
    (edge(x + 1, z) === 1 || edge(x - 1, z) === 1) && (edge(x, z + 1) === 1 || edge(x, z - 1) === 1)
  for (let z = 0; z <= zs; z++) {
    for (let x = 0; x < W; x++) {
      const e0 = edge(x, z)
      const e = joins(x, z) ? 1 : e0
      if (e !== 0 && e !== 1) continue
      const s = along(x, z)
      const pil = s % 4 === 0
      for (let i = 0; i < wh; i++) {
        const y = W0 + i
        let b: string
        if (i < 2) b = 'packed_ice'
        else if (i < wh - 2) b = e === 0 ? (pil ? 'blue_ice' : 'light_blue_stained_glass') : (pil ? 'packed_ice' : 'white_stained_glass')
        else if (i === wh - 2) b = 'snow_block'
        else b = e === 0 ? 'quartz_block' : (s % S === 0 ? 'sea_lantern' : 'packed_ice')
        g.set(x, y, z, b)
      }
      if (e === 0) g.set(x, W0 + wh, z, s % 2 === 0 ? 'calcite' : 'air')
      else { g.set(x, W0 + wh, z, 'air'); g.set(x, W0 + wh + 1, z, 'air') }
    }
  }
  // gatehouse: a pointed arch through the south wall, framed in quartz
  const archRows = (half: number, high: number) => (row: number) => (row < high - 2 ? half : row === high - 2 ? half - 1 : row === high - 1 ? 0 : -1)
  const gateHalf = Math.max(1, Math.round(stairHalf * 0.3))
  const gate = archRows(gateHalf, Math.min(wh - 2, gateHalf * 2 + 2))
  for (let z = zs - 1; z <= zs; z++) {
    for (let x = Math.round(cx - gateHalf - 1); x <= Math.round(cx + gateHalf + 1); x++) {
      const dx = Math.abs(x - cx)
      for (let row = 0; row < wh - 1; row++) {
        const half = gate(row)
        if (dx <= half) g.set(x, W0 + row, z, 'air')
        else if (dx === half + 1 || (half < 0 && dx === 0 && gate(row - 1) >= 0)) g.set(x, W0 + row, z, row < wh - 3 && half === gateHalf ? PILLAR : 'calcite')
      }
    }
  }

  // 3. towers: cylinders with bands and slit windows, a frill, a solid cone with lights, a finial
  /** The cells of the spires' cones (ornament: their steps are no place to stand). */
  const spires = new Set<number>()
  const cone = (tx: number, tz: number, y0: number, r0: number, height: number, lights: boolean) => {
    for (let i = 0; i < height; i++) {
      const rc = r0 * (1 - i / height)
      const r = Math.max(0, Math.floor(rc))
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dz * dz > (rc + 0.3) * (rc + 0.3)) continue
          const shell = (dx + 1) * (dx + 1) + dz * dz > (rc + 0.3) ** 2 || (dx - 1) ** 2 + dz * dz > (rc + 0.3) ** 2 || dx * dx + (dz + 1) ** 2 > (rc + 0.3) ** 2 || dx * dx + (dz - 1) ** 2 > (rc + 0.3) ** 2
          const card = (dx === 0 || dz === 0) && Math.abs(dx) + Math.abs(dz) === r
          g.set(Math.round(tx + dx), y0 + i, Math.round(tz + dz), lights && card && r > 0 && i % 4 === 2 ? 'sea_lantern' : shell ? 'blue_ice' : 'packed_ice')
          if (g.in(Math.round(tx + dx), y0 + i, Math.round(tz + dz))) spires.add(g.idx(Math.round(tx + dx), y0 + i, Math.round(tz + dz)))
        }
      }
    }
    g.set(Math.round(tx), y0 + height, Math.round(tz), PILLAR)
    g.set(Math.round(tx), y0 + height + 1, Math.round(tz), PILLAR)
    spires.add(g.idx(Math.round(tx), y0 + height, Math.round(tz)))
    spires.add(g.idx(Math.round(tx), y0 + height + 1, Math.round(tz)))
  }
  /** Solid cylinder (gate towers, turrets) or hollow with a floor (corner towers). */
  const tower = (tx: number, tz: number, y0: number, r: number, height: number, spire: number, hollowFrom: number | null, slits: string) => {
    const shape = disk(r)
    for (let i = 0; i < height; i++) {
      const y = y0 + i
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (!shape(dx, dz)) continue
          const x = Math.round(tx + dx)
          const z = Math.round(tz + dz)
          const shell = onShell(shape, dx, dz)
          if (!shell) {
            if (hollowFrom === null || y < hollowFrom - 1) g.set(x, y, z, 'snow_block')
            else if (y === hollowFrom - 1) g.set(x, y, z, dx === 0 && dz === 0 ? 'sea_lantern' : 'packed_ice')
            else if (i === height - 1) g.set(x, y, z, 'snow_block')
            else g.set(x, y, z, 'air')
            continue
          }
          const card = dx === 0 || dz === 0
          let b = i % 6 === 5 ? 'snow_block' : 'packed_ice'
          if (card && i % 7 >= 2 && i % 7 <= 4 && i < height - 2) b = slits
          g.set(x, y, z, b)
        }
      }
    }
    // frill
    const frill = disk(r + 1)
    for (let dz = -r - 1; dz <= r + 1; dz++) {
      for (let dx = -r - 1; dx <= r + 1; dx++) {
        if (frill(dx, dz) && !shape(dx, dz)) g.set(Math.round(tx + dx), y0 + height - 1, Math.round(tz + dz), 'snow_block')
      }
    }
    cone(tx, tz, y0 + height, r + 1, spire, true)
  }
  /**
   * Spiral steps round the inside wall of a hollow tower: quartz stairs on a block (each touches the one before,
   * so it builds bottom-up), timed so the step at `walkY` is beside a doorway on the inner wall
   * line (`lineDoors`), or the nearest timing that leaves every doorway onto the walk (`walkDoors`)
   * a cell to stand in at walk level, a door at the foot onto open standing ground outside, up to a
   * lookout under the top floor. Returns where the top step is (local, feet), or null when the
   * tower is too small for it.
   */
  const towerTops: { x: number, y: number, z: number }[] = []
  const places: { name: string, x: number, y: number, z: number }[] = []
  const towerStairs = (tx: number, tz: number, y0: number, r: number, height: number, walkY: number, lineDoors: { x: number, z: number }[], walkDoors: { x: number, z: number }[], mirror: boolean): { x: number, y: number, z: number } | null => {
    const shape = disk(r)
    const m = mirror ? -1 : 1 // the west towers wind the other way (the palace is symmetric west to east)
    const N4 = [[m, 0], [-m, 0], [0, 1], [0, -1]] as const
    const ring = ringOf(shape, r, m)
    if (!ring) return null
    const L = ring.length
    const top = height - 3 // the last step's feet over y0 (head room under the top floor)
    const iw = walkY - y0
    const jw = ring.findIndex(c => lineDoors.some(w => Math.abs(w.x - (tx + c.dx)) + Math.abs(w.z - (tz + c.dz)) === 1))
    const timed = jw < 0 ? 0 : (((jw - iw) % L) + L) % L
    // a ring cell next to a doorway is somewhere to go from the walk if a player can stand in it at
    // walk level or drop onto a step up to three below, with nothing in the way (the steps' blocks,
    // and the floor at the walk, left out where a step climbs through it)
    const usable = (st: number, j: number) => {
      const blocks = new Set<number>()
      for (let i = 1; i <= top; i++) if ((st + i) % L === j) { blocks.add(i - 1); blocks.add(i - 2) }
      let floor = true
      for (let i = 1; i <= top; i++) if ((st + i) % L === j && iw - 1 >= i && iw - 1 <= i + 2) floor = false
      if (floor) blocks.add(iw - 1)
      for (let f = iw; f >= iw - 3 && f >= 1; f--) {
        if (!blocks.has(f - 1)) continue
        let clear = true
        for (let y = f; y <= iw + 1; y++) if (blocks.has(y)) clear = false
        if (clear) return true
      }
      return false
    }
    // every side the walk comes in from (north, south, west, east) keeps a doorway with somewhere to stand behind it
    const side = (w: { x: number, z: number }) => (Math.abs(w.x - tx) >= Math.abs(w.z - tz) ? (w.x > tx ? 'E' : 'W') : (w.z > tz ? 'S' : 'N'))
    const served = (st: number) => [...new Set(walkDoors.map(side))].every(sd => walkDoors.some(w => side(w) === sd && ring.some((c, j) => Math.abs(w.x - (tx + c.dx)) + Math.abs(w.z - (tz + c.dz)) === 1 && usable(st, j))))
    let start = timed
    for (let k = 0; k < L; k++) {
      const st = (((timed + (k % 2 ? (k + 1) / 2 : -k / 2)) % L) + L) % L
      if (served(st)) { start = st; break }
    }
    for (let i = 1; i <= top; i++) {
      const c = ring[(start + i) % L]!
      const n = ring[(start + i + 1) % L]!
      const b = ring[(start + i - 1 + L) % L]!
      if (y0 + i - 2 >= y0) g.set(tx + c.dx, y0 + i - 2, tz + c.dz, 'packed_ice')
      // a stair facing the way you walk onto it (from the step before), so you always step onto its
      // low half, round the corners too; the first faces the next step, the top one is a full block
      g.set(tx + c.dx, y0 + i - 1, tz + c.dz, i === top ? 'packed_ice' : i === 1 ? stairTo(n.dx - c.dx, n.dz - c.dz) : stairTo(c.dx - b.dx, c.dz - b.dz))
    }
    // a floor at the wall walk, so every doorway onto the walk leads in: everywhere but over the
    // steps that climb through it (a step's feet, head and the cell over the head stay open)
    const rel = walkY - 1 - y0
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (!shape(dx, dz) || onShell(shape, dx, dz)) continue
        const j = ring.findIndex(c => c.dx === dx && c.dz === dz)
        let clash = false
        for (let i = 1; i <= top && j >= 0; i++) if ((start + i) % L === j && rel >= i && rel <= i + 2) clash = true
        if (!clash && g.get(tx + dx, walkY - 1, tz + dz) === 'air') g.set(tx + dx, walkY - 1, tz + dz, 'packed_ice')
      }
    }
    // the door at the foot: through the wall beside a rim cell clear at the foot (no step, or one above head height)
    const clearAtFoot = (j: number) => { const i = (((j - start) % L) + L) % L; return i === 0 || i >= 4 }
    const outsideOpen = (x: number, z: number) => edge(x, z) > 1 && [y0, y0 + 1].every(y => ['', 'air'].includes(g.get(x, y, z))) && !['', 'air'].includes(g.get(x, y0 - 1, z))
    door: for (let j = 0; j < L; j++) {
      if (!clearAtFoot(j)) continue
      const c = ring[j]!
      for (const [a, b] of N4) {
        if (!onShell(shape, c.dx + a, c.dz + b)) continue
        const wx = tx + c.dx + a
        const wz = tz + c.dz + b
        if (!outsideOpen(wx + a, wz + b)) continue
        g.set(wx, y0, wz, 'air')
        g.set(wx, y0 + 1, wz, 'air')
        break door
      }
    }
    const last = ring[(start + top) % L]!
    const foot = ring[start]!
    places.push({ name: `tower ${tx},${tz} foot`, x: tx + foot.dx, y: y0, z: tz + foot.dz })
    return { x: tx + last.dx, y: y0 + top, z: tz + last.dz }
  }
  const slit = o.useIce ? 'ice' : 'light_blue_stained_glass'
  /** A passage for the wall walk through a solid tower standing on the wall, along the inner wall line. */
  const passage = (tx: number, tz: number, r: number) => {
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const x = Math.round(tx + dx)
        const z = Math.round(tz + dz)
        if (!disk(r)(dx, dz) || edge(x, z) !== 1) continue
        g.set(x, walkY, z, 'air')
        g.set(x, walkY + 1, z, 'air')
      }
    }
  }
  // corner towers at the middle of the cut corners, on the wall: hollow from the courtyard up, a
  // door from the courtyard, a spiral of steps round the inside wall past a doorway onto the wall
  // walk (the way up to it) to a lookout under the spire
  const tr = o.towerRadius
  const tdx = Math.round(Rx - chP / 2 - 1)
  const tdz = Math.round(Rz - chP / 2 - 1)
  const walkY = W0 + wh // feet on the wall walk
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    const tx = cx + sx * tdx
    const tz = czp + sz * tdz
    const roomy = tr >= 3 // a spiral needs a ring of steps round an open middle
    tower(tx, tz, W0, tr, o.towerHeight, o.towerSpire, roomy ? W0 : walkY, slit)
    // a footing where the tower stands out past the terrace (so it builds from the ground up)
    for (let dz = -tr - 1; dz <= tr + 1; dz++) {
      for (let dx = -tr - 1; dx <= tr + 1; dx++) {
        const x = Math.round(tx + dx)
        const z = Math.round(tz + dz)
        if (!disk(tr)(dx, dz) || platform(x, z)) continue
        for (let y = 0; y < W0; y++) g.set(x, y, z, y < F ? FOOTING : y === FL ? 'quartz_block' : 'snow_block')
      }
    }
    // doorways onto the wall walk; the spiral is timed by the ones on the inner wall line
    const walkDoors: { x: number, z: number }[] = []
    const lineDoors: { x: number, z: number }[] = []
    for (let dz = -tr; dz <= tr; dz++) {
      for (let dx = -tr; dx <= tr; dx++) {
        const x = Math.round(tx + dx)
        const z = Math.round(tz + dz)
        if (!onShell(disk(tr), dx, dz)) continue
        if (edge(x, z) === 1) lineDoors.push({ x, z })
        // on the inner wall line, or where the wall walk runs against the shell from outside (a
        // merlon in front of such a doorway becomes a gap, so the doorway opens onto the walk)
        const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
        const intoRoom = N4.some(([a, b]) => disk(tr)(dx + a, dz + b) && !onShell(disk(tr), dx + a, dz + b))
        const onto = N4.filter(([a, b]) => !disk(tr)(dx + a, dz + b) && (edge(x + a, z + b) === 0 || edge(x + a, z + b) === 1))
        // not a lone corner of the shell (touching the rest only diagonally): the wall over it would hang
        const lone = !N4.some(([a, b]) => onShell(disk(tr), dx + a, dz + b))
        if (lone || (edge(x, z) !== 1 && !(intoRoom && onto.length))) continue
        for (const [a, b] of onto) if (g.get(x + a, walkY, z + b) === 'calcite') g.set(x + a, walkY, z + b, 'air')
        g.set(x, walkY, z, 'air')
        g.set(x, walkY + 1, z, 'air')
        walkDoors.push({ x, z })
      }
    }
    const top = roomy ? towerStairs(Math.round(tx), Math.round(tz), W0, tr, o.towerHeight, walkY, lineDoors, walkDoors, sx < 0) : null
    if (top) { towerTops.push(top); places.push({ name: `tower ${Math.round(tx)},${Math.round(tz)} lookout`, ...top }) }
    places.push({ name: `tower ${Math.round(tx)},${Math.round(tz)} at the wall walk`, x: Math.round(tx), y: walkY, z: Math.round(tz) })
  }
  // gate towers either side of the gate, solid
  const gr = Math.max(2, tr - 1)
  const gateTowerH = wh + Math.max(4, Math.round(wh * 0.75))
  for (const sx of [-1, 1]) {
    const gx = cx + sx * (gateHalf + gr + 2)
    const gz = zs - gr
    tower(gx, gz, W0, gr, gateTowerH, Math.max(5, Math.round(o.towerSpire * 0.65)), null, slit)
    passage(gx, gz, gr)
  }

  // towers too small for a spiral: two flights against the wall climb from the courtyard onto the
  // wall walk, mirrored west and east: along the north wall outward from the middle, else up the
  // west and east walls northward (the first place with room for them)
  if (tr < 3) {
    const room = (x: number, z: number, wx: number, wz: number) => edge(x, z) === 2 && edge(x + wx, z + wz) === 1 && !inKeepArea(x, z) && g.get(x, W0, z) === 'air' && g.get(x, walkY - 1, z) === 'air'
    const open = (x: number, z: number) => edge(x, z) >= 2 && !inKeepArea(x, z) && g.get(x, W0, z) === 'air'
    /** Steps k = 0..wh-1 at cell(k) (sx -1 west, 1 east), the wall on the (wx, wz) side, the way on at foot(sx). */
    const fit = (cell: (k: number, sx: number) => [number, number], wall: (sx: number) => [number, number], foot: (sx: number) => [number, number], facing: (sx: number) => string): boolean => {
      for (const sx of [-1, 1]) {
        if (!Array.from({ length: wh }, (_, k) => cell(k, sx)).every(([x, z]) => room(x, z, ...wall(sx)))) return false
        if (!open(...foot(sx))) return false
      }
      for (const sx of [-1, 1]) {
        for (let k = 0; k < wh; k++) {
          const [x, z] = cell(k, sx)
          for (let y = W0; y < W0 + k; y++) g.set(x, y, z, 'quartz_block')
          g.set(x, W0 + k, z, `quartz_stairs[facing=${facing(sx)},half=bottom]`)
        }
      }
      return true
    }
    let z0 = 0
    while (z0 < D && edge(cx, z0) !== 2) z0++
    let done = false
    for (let a = 1; a + wh <= Rx && !done; a++) done = fit((k, sx) => [cx + sx * (a + k), z0], () => [0, -1], sx => [cx + sx * (a - 1), z0], sx => (sx < 0 ? 'west' : 'east'))
    let x0 = 0
    while (x0 < W && edge(x0, Math.round(czp)) !== 2) x0++
    for (let zb = zs - 2; zb - wh >= 0 && !done; zb--) done = fit((k, sx) => [sx < 0 ? x0 : W - 1 - x0, zb - k], sx => [sx, 0], sx => [sx < 0 ? x0 : W - 1 - x0, zb + 1], () => 'north')
  }
  // the wall walk all round, and the passages through the gate towers
  const walkAt = (x: number, zFrom: number, dz: number) => { let z = zFrom; while (z >= 0 && z < D && edge(x, z) !== 1) z += dz; return z }
  places.push({ name: 'wall walk north', x: cx, y: walkY, z: walkAt(cx, 0, 1) })
  places.push({ name: 'wall walk over the gate', x: cx, y: walkY, z: zs - 1 })
  for (const sx of [-1, 1]) {
    places.push({ name: `wall walk ${sx < 0 ? 'west' : 'east'}`, x: sx < 0 ? 1 : W - 2, y: walkY, z: Math.round(czp) })
    places.push({ name: `gate tower ${sx < 0 ? 'west' : 'east'} passage`, x: cx + sx * (gateHalf + gr + 2), y: walkY, z: zs - 1 })
    places.push({ name: `wall walk south ${sx < 0 ? 'west' : 'east'}`, x: Math.round(cx + sx * (gateHalf + 2 * gr + 2 + (tdx - gateHalf - 2 * gr - 2 - tr) / 2)), y: walkY, z: zs - 1 })
  }

  // 4. courtyard ice spikes either side of the path
  const spikeZ0 = keepStairSouth + 3
  const spikeZ1 = zs - 3 - gr * 2
  for (let i = 0; i < o.spikes; i++) {
    const z = Math.round(o.spikes === 1 ? (spikeZ0 + spikeZ1) / 2 : spikeZ0 + (i * (spikeZ1 - spikeZ0)) / Math.max(1, o.spikes - 1))
    const off = pathHalf + 4 + (i % 2) * 3
    const hs = 5 + ((i * 3) % 4) + Math.round(o.size / 30)
    for (const sx of [-1, 1]) {
      const x = Math.round(cx + sx * off)
      if (edge(x, z) < 3) continue
      for (let j = 0; j < hs; j++) {
        const b = j >= hs - 2 ? 'blue_ice' : 'packed_ice'
        g.set(x, W0 + j, z, b)
        if (j < hs / 3) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) g.set(x + dx, W0 + j, z + dz, 'packed_ice')
      }
    }
  }

  // 5. keep: podium, staircase up to the entrance, three tiers, turrets, balcony, crown, spire
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx
      const dz = z - czk
      if (!podiumShape(dx, dz)) continue
      const shell = onShell(podiumShape, dx, dz)
      for (let y = W0; y < PW - 1; y++) g.set(x, y, z, shell && y === W0 ? 'quartz_block' : 'snow_block')
      let top = shell ? 'quartz_block' : 'snow_block'
      if (t1(dx, dz) && !onShell(t1, dx, dz)) top = (am(dx, 4) === 0 && am(dz, 4) === 0) ? 'quartz_block' : 'packed_ice'
      if (am(dx, S) === 0 && am(dz, S) === 0) top = 'sea_lantern'
      g.set(x, PW - 1, z, top)
      for (let y = PW; y < PW + 2; y++) if (!t1(dx, dz)) g.set(x, y, z, 'air')
    }
  }
  for (let k = 0; k < o.podium; k++) {
    const z = keepStairSouth - k
    for (let x = Math.round(cx - keepStairHalf); x <= Math.round(cx + keepStairHalf); x++) {
      for (let y = W0; y < W0 + k; y++) g.set(x, y, z, 'quartz_block')
      g.set(x, W0 + k, z, STAIRS_N)
      g.set(x, W0 + k + 1, z, 'air')
      g.set(x, W0 + k + 2, z, 'air')
    }
    for (const sx of [-1, 1]) {
      const x = Math.round(cx + sx * (keepStairHalf + 1))
      for (let y = W0; y <= W0 + k; y++) g.set(x, y, z, 'quartz_block')
      g.set(x, W0 + k + 1, z, k === 0 || k === o.podium - 1 ? 'sea_lantern' : 'calcite')
    }
  }

  /** One tier: walls with plinth, ice body, blue-ice chamfers, arched windows, cornice, roof with lights, parapet. */
  const tier = (shape: Shape, r: number, y0: number, h: number, door: 'entrance' | 'door' | null, windowRows: number[][], sides = false) => {
    const ch = chK(r)
    const straight = r - ch // straight faces span |s| <= straight
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const dx = x - cx
        const dz = z - czk
        if (!shape(dx, dz)) continue
        const shell = onShell(shape, dx, dz)
        for (let i = 0; i < h - 1; i++) {
          const y = y0 + i
          if (!shell) { g.set(x, y, z, 'air'); continue }
          let b = i === 0 ? 'quartz_block' : (Math.abs(dx) < r && Math.abs(dz) < r) ? 'blue_ice' : 'packed_ice'
          // windows on the straight faces: an arch 3 wide, framed
          const face = Math.abs(dx) === r ? Math.abs(dz) : Math.abs(dz) === r ? Math.abs(dx) : -1
          if (face >= 0 && face <= straight) {
            for (const [lo, hi] of windowRows) {
              const row = i - lo
              const high = hi - lo + 1
              if (row < 0 || row > high) continue
              const half = row < high - 1 ? 1 : row === high - 1 ? 0 : -1
              if (face <= half) b = Math.abs(dx) === r ? 'white_stained_glass' : 'light_blue_stained_glass'
              else if (face === half + 1 && row < high - 1) b = PILLAR
              else if (face === half + 1 || (half < 0 && face === 0)) b = 'calcite'
            }
          } else if (Math.abs(Math.abs(dx) - Math.abs(dz)) <= 0 && windowRows.length) {
            // a narrow window in the middle of each cut corner
            const [lo, hi] = windowRows[0]!
            if (i >= lo + 1 && i <= hi - 1) b = 'white_stained_glass'
          }
          g.set(x, y, z, b)
        }
        // the roof (the next tier's floor) with a light grid
        let roof = 'packed_ice'
        if (am(dx, S) === 0 && am(dz, S) === 0) roof = 'sea_lantern'
        g.set(x, y0 + h - 1, z, roof)
      }
    }
    // cornice ring one out, a roof edge on it, a parapet of merlons
    const out = octagon(r + 1, ch + 1)
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const dx = x - cx
        const dz = z - czk
        if (!out(dx, dz) || shape(dx, dz)) continue
        g.set(x, y0 + h - 2, z, 'snow_block')
        g.set(x, y0 + h - 1, z, 'quartz_block')
        const s = Math.abs(dx) >= Math.abs(dz) ? Math.abs(dz) : Math.abs(dx)
        g.set(x, y0 + h, z, s % 2 === 0 ? 'calcite' : 'air')
      }
    }
    // the way in on the south face, and with `sides` a door out onto the terrace on each other face
    const ways: ['S' | 'N' | 'W' | 'E', 'entrance' | 'door'][] = []
    if (door) ways.push(['S', door])
    if (sides) for (const f of ['N', 'W', 'E'] as const) ways.push([f, 'door'])
    for (const [face, kind] of ways) {
      const wide = kind === 'entrance' && straight >= 3 // the grand arch needs a face wide enough to frame it
      const half = wide ? 2 : 1
      const high = wide ? 7 : 5
      const rows = archRows(half, high)
      for (let u = -half - 1; u <= half + 1; u++) {
        const du = Math.abs(u)
        const x = face === 'S' || face === 'N' ? Math.round(cx + u) : Math.round(cx + (face === 'W' ? -r : r))
        const z = face === 'S' || face === 'N' ? Math.round(czk + (face === 'N' ? -r : r)) : Math.round(czk + u)
        for (let row = 0; row <= high; row++) {
          const hw = rows(row)
          if (du <= hw) g.set(x, y0 + row, z, 'air')
          else if (du === hw + 1 || (hw < 0 && du === 0)) g.set(x, y0 + row, z, row < high - 2 ? PILLAR : 'calcite')
        }
      }
    }
  }
  const rowsFor = (h: number): number[][] => {
    const tall = Math.max(4, Math.min(8, h - 6))
    const rows = [[2, 2 + tall - 1]]
    if (h >= 14) rows.push([tall + 5, tall + 6])
    return rows
  }
  // the ways up inside the keep, planned before painting (a tier without one gets no door and no
  // floor to stand on). Two straight flights up the hall come out inside the second tier: the
  // first fit, beside the entrance (not in it) where there is room
  const roomAt = (r: number, dx: number) => Math.min(r - 1, 2 * r - chK(r) - 1 - Math.abs(dx)) // |dz| inside a tier at dx
  let flightX = 0
  let flightTop = 0
  for (const fx of [3, 4, 2, 5]) {
    const top = -roomAt(r2, fx)
    if (top < 0 && top + h1 - 1 <= roomAt(r1, fx)) { flightX = fx; flightTop = top; break }
  }
  // the second tier's corner turrets stand on its shell or outside, never inside it
  const t2Off = Math.max(Math.round(r2 - chK(r2) / 2), Math.ceil((2 * r2 - chK(r2) + 1) / 2))
  const t2Turret = (dx: number, dz: number) => [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([a, b]) => Math.abs(dx - a! * t2Off) + Math.abs(dz - b! * t2Off) <= 1)
  /**
   * Mirrored flights of quartz stairs on blocks round the inside wall of a tier, from beside its south door
   * west and east, `steps` up (the last one level with the roof). The last four steps and the head
   * room over them stay clear of `above` (what stands on the roof); null when the half loop is too
   * short or something is in the way.
   */
  const planWallStairs = (shape: Shape, r: number, steps: number, above: Shape, avoid: Shape): { dx: number, dz: number }[] | null => {
    const ring = ringOf(shape, r)
    if (!ring) return null
    const j0 = ring.findIndex(c => c.dx === 0 && c.dz > 0)
    if (j0 < 0) return null
    const cells = Array.from({ length: steps }, (_, k) => ring[(j0 + k + 1) % ring.length]!)
    if (cells.some(c => c.dx >= 0 || avoid(c.dx, c.dz) || avoid(-c.dx, c.dz))) return null
    if (cells.slice(-4).some(c => above(c.dx, c.dz))) return null
    return cells
  }
  const flightCells = (dx: number, dz: number) => flightX > 0 && Math.abs(dx) >= flightX - 1 && Math.abs(dx) <= flightX && dz >= flightTop && dz <= flightTop + (Math.abs(dx) === flightX ? 3 : 0)
  const t2Stairs = flightX ? planWallStairs(t2, r2, h2, t3, (dx, dz) => flightCells(dx, dz) || t2Turret(dx, dz)) : null

  tier(t1, r1, PW, h1, 'entrance', rowsFor(h1), true)
  tier(t2, r2, B2, h2, 'door', rowsFor(h2), true)
  tier(t3, r3, B3, h3, t2Stairs ? 'door' : null, rowsFor(h3))
  // the space on each roof terrace stays clear
  for (const [inner, outer, y] of [[t2, t1, B2], [t3, t2, B3]] as const) {
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const dx = x - cx
        const dz = z - czk
        if (outer(dx, dz) && !inner(dx, dz) && !onShell(outer, dx, dz)) { g.set(x, y, z, 'air'); g.set(x, y + 1, z, 'air') }
      }
    }
  }

  // interior stairs: the two flights up the hall into the second tier, then wall stairs up the
  // second tier to its roof (the terrace round the third); head room (feet, head and the cell over the head, so a
  // player can climb on) is carved at the very end, after the turrets and the rest that could land
  // on a step. A roof nobody can climb to is no terrace: a sloped skirt and a railing, the tier
  // under it solid (the crown's roof is always such a skirt round the spire)
  const flightSteps: { x: number, y: number, z: number }[] = []
  const wallSteps: { x: number, y: number, z: number, last: boolean }[] = []
  if (flightX) {
    for (const sx of [-1, 1]) {
      const x = Math.round(cx + sx * flightX)
      for (let k = 0; k < h1; k++) {
        const z = czk + flightTop + (h1 - 1 - k)
        for (let y = PW; y < PW + k; y++) g.set(x, y, z, (k - (y - PW)) === 1 && k % 4 === 0 ? 'sea_lantern' : 'quartz_block')
        g.set(x, PW + k, z, STAIRS_N)
        flightSteps.push({ x, y: PW + k, z })
      }
    }
  }
  if (t2Stairs) {
    const cells = t2Stairs
    const y0 = B2
    cells.forEach((c, k) => {
      const i = k + 1
      const n = cells[k + 1]
      const b = cells[k - 1]
      for (const sx of [1, -1]) {
        const x = Math.round(cx + sx * c.dx)
        const z = Math.round(czk + c.dz)
        if (y0 + i - 2 >= y0) g.set(x, y0 + i - 2, z, 'quartz_block')
        // a stair facing the way you walk onto it (from the step before; the first faces the next), the top one a full block
        g.set(x, y0 + i - 1, z, !n ? 'quartz_block' : b ? stairTo(sx * (c.dx - b.dx), c.dz - b.dz) : stairTo(sx * (n.dx - c.dx), n.dz - c.dz))
        wallSteps.push({ x, y: y0 + i, z, last: i === cells.length })
      }
    })
  }
  const facingIn = (dx: number, dz: number) => (Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 'west' : 'east') : (dz > 0 ? 'north' : 'south'))
  if (!t2Stairs) {
    const cornice = octagon(r2 + 1, chK(r2) + 1)
    for (let z = 0; z < D; z++) {
      for (let x = 0; x < W; x++) {
        const dx = x - cx
        const dz = z - czk
        if (t2(dx, dz) && !t3(dx, dz)) g.set(x, B3, z, `quartz_stairs[facing=${facingIn(dx, dz)},half=bottom]`)
        else if (cornice(dx, dz) && !t2(dx, dz)) g.set(x, B3, z, 'diorite_wall')
        if (t3(dx, dz) && !onShell(t3, dx, dz)) for (let y = B3; y < B3 + h3 - 1; y++) g.set(x, y, z, 'snow_block')
      }
    }
  }

  // slender solid turrets: four round the podium rising past the second tier, four on the second tier's corners
  const turretOff = Math.round(r1 - chK(r1) / 2 + 1.5)
  // (not where the keep crowds the walls: in a small palace they would stand on the wall walk and in the corner towers)
  const turretRoom = [[-1, -1], [1, -1], [-1, 1], [1, 1]].every(([sx, sz]) => {
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) if (edge(Math.round(cx + sx! * turretOff + dx), Math.round(czk + sz! * turretOff + dz)) <= 1) return false
    return true
  })
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    if (turretRoom) tower(cx + sx * turretOff, czk + sz * turretOff, PW, 2, B3 - PW, Math.max(6, Math.round(o.spireHeight * 0.6)), null, slit)
  }
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    const tx = cx + sx * t2Off
    const tz = czk + sz * t2Off
    for (let y = B2; y < crownY; y++) {
      for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) g.set(Math.round(tx + dx), y, Math.round(tz + dz), (y - B2) % 5 === 4 ? 'snow_block' : 'packed_ice')
    }
    cone(tx, tz, crownY, 1.6, Math.max(5, Math.round(o.spireHeight * 0.45)), false)
  }

  // the balcony over the entrance, on the first roof, with a diorite railing
  const balZ0 = Math.round(czk + r1 + 1)
  const balHalf = Math.max(2, Math.round(r1 * 0.35))
  const balDepth = Math.max(2, Math.round(r1 * 0.3))
  for (let z = balZ0; z <= balZ0 + balDepth; z++) {
    for (let x = Math.round(cx - balHalf); x <= Math.round(cx + balHalf); x++) {
      const edgeCell = z === balZ0 + balDepth || Math.abs(x - cx) === balHalf
      g.set(x, B2 - 2, z, 'snow_block')
      g.set(x, B2 - 1, z, edgeCell ? 'quartz_block' : (x === Math.round(cx) && z === balZ0 + 1 ? 'sea_lantern' : 'packed_ice'))
      g.set(x, B2, z, edgeCell && z > balZ0 ? 'diorite_wall' : 'air')
      g.set(x, B2 + 1, z, 'air')
    }
  }

  // the crown: prongs round the top of the third tier, and the central spire
  const crownShape = octagon(r3 + 1, chK(r3) + 1)
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx
      const dz = z - czk
      if (!onShell(crownShape, dx, dz)) continue
      const s = Math.abs(dx) >= Math.abs(dz) ? Math.abs(dz) : Math.abs(dx)
      const prong = s % 2 === 0
      g.set(x, crownY, z, 'calcite')
      if (prong) { g.set(x, crownY + 1, z, 'blue_ice'); g.set(x, crownY + 2, z, 'blue_ice'); g.set(x, crownY + 3, z, 'quartz_block') }
    }
  }
  cone(cx, czk, crownY, Math.max(2, r3 - 1), o.spireHeight, true)
  // the roof round the spire slopes up to it (nobody climbs up here)
  for (let z = 0; z < D; z++) {
    for (let x = 0; x < W; x++) {
      const dx = x - cx
      const dz = z - czk
      if (t3(dx, dz) && g.get(x, crownY, z) === '') g.set(x, crownY, z, `quartz_stairs[facing=${facingIn(dx, dz)},half=bottom]`)
    }
  }

  // head room over every step of the interior flights and the wall stairs
  for (const p of flightSteps) for (let y = p.y + 1; y <= p.y + 3; y++) g.set(p.x, y, p.z, 'air')
  for (const p of wallSteps) for (let y = p.y; y <= p.y + (p.last ? 1 : 2); y++) g.set(p.x, y, p.z, 'air')

  // 6. light every surface a mob could spawn on; then keep plain ice away from light
  // the keep's floors, terraces and the balcony
  places.push({ name: 'keep hall', x: cx, y: PW, z: czk })
  places.push({ name: 'second tier', x: cx, y: B2, z: czk })
  places.push({ name: 'balcony', x: cx, y: B2, z: balZ0 + 1 })
  if (t2Stairs) places.push({ name: 'third tier', x: cx, y: B3, z: czk })
  for (const [name, ux, uz] of [['north', 0, -1], ['south', 0, 1], ['west', -1, 0], ['east', 1, 0]] as const) {
    places.push({ name: `podium ${name}`, x: cx + ux * (r1 + 2), y: PW, z: czk + uz * (r1 + 2) })
    places.push({ name: `first roof terrace ${name}`, x: cx + ux * Math.round((r1 + r2) / 2), y: B2, z: czk + uz * Math.round((r1 + r2) / 2) })
    if (t2Stairs) places.push({ name: `second roof terrace ${name}`, x: cx + ux * r2, y: B3, z: czk + uz * r2 })
  }

  const walk = walkable(gridView(g, groundLayer, PALACE_MATERIALS), { x: Math.round(cx), y: F, z: D - 1 })
  const reachable = [...walk].map(i => { const x = i % W; const rest = (i - x) / W; const z = rest % D; return { x, y: (rest - z) / D, z } })
  const extraLights = lightUp(g, groundLayer, PALACE_MATERIALS, LIGHT_HOSTS, (x, _y, z) => ((x + z) % 2 ? 'pearlescent_froglight' : 'sea_lantern'), reachable)
  const iceToGlass = meltSafe(g, groundLayer)

  return {
    options: o,
    width: W,
    depth: D,
    height: H,
    cells: g.cells,
    palette: g.palette,
    groundLayer,
    start: { x: Math.round(cx), y: F, z: D - 1 },
    hall: { x: Math.round(cx), y: PW, z: czk },
    towerTops,
    spires: [...spires],
    places,
    extraLights,
    iceToGlass
  }
}

// ------------------------------------------------------------------ melting

/** Plain ice where block light is 11 or more melts (vanilla: > 11 minus ice's light block of 1): those become light blue glass. Returns how many. */
function meltSafe (g: Grid, groundLayer: number): number {
  const v = gridView(g, groundLayer, PALACE_MATERIALS)
  const light = lightLevels(v)
  let n = 0
  for (let y = 0; y < g.h; y++) {
    for (let z = 0; z < g.d; z++) {
      for (let x = 0; x < g.w; x++) {
        if (g.get(x, y, z) !== 'ice') continue
        if (meltLight(v, light, x, y, z) >= 11) { g.set(x, y, z, 'light_blue_stained_glass'); n++ }
      }
    }
  }
  return n
}

/** The light an ice block sees: the brightest neighbour that light reaches (an ice cell's own value counts too). */
function meltLight (v: View, light: Uint8Array, x: number, y: number, z: number): number {
  let best = 0
  for (const [dx, dy, dz] of [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
    const nx = x + dx
    const ny = y + dy
    const nz = z + dz
    if (nx < 0 || ny < 0 || nz < 0 || nx >= v.w || ny >= v.h || nz >= v.d) continue
    const k = v.at(nx, ny, nz)
    if (LIGHTS.has(nameOf(k))) best = Math.max(best, 15)
    else if (dx === 0 && dy === 0 && dz === 0 || transparent(v, nx, ny, nz)) best = Math.max(best, light[(ny * v.d + nz) * v.w + nx]! - (dx || dy || dz ? 1 : 0))
  }
  return best
}

// ------------------------------------------------------------------ validation

export interface PalaceCheck {
  ok: boolean
  problems: string[]
  /** Design blocks with nothing holding them to the ground (through other blocks). */
  floating: number
  /** Spawnable surfaces without block light. */
  darkSurfaces: number
  /** Standing cells reachable from the staircase, and how many of them are dark. */
  walkable: number
  darkWalkable: number
  entranceReachable: boolean
  /** Plain ice in light 11+ (would melt into water). */
  meltingIce: number
  gravityBlocks: string[]
  /** Stairs you walk up with no head room over them (live: the keep flights ended in the turrets). */
  blockedStairs: number
  /** Corner tower tops (and so their doors, steps and the wall walk) that can't be walked to. */
  towersUnreachable: number
  /** Groups of floor cells you can stand on but not walk to (see `unreachableAreas`), and the named places (`d.places`) you can't walk to. */
  unreachable: number
  placesUnreachable: string[]
  /** Blocks with nothing under or beside them to build on bottom-up. */
  hanging: number
}

/**
 * Checks a design: it fits the site, every block is held (6-neighbour) to the ground or the
 * footing, every surface a mob could spawn on and every cell you can walk to is lit, the keep
 * hall can be walked to from the foot of the staircase, no plain ice sits where it would melt,
 * no blocks that fall. Pure.
 */
export function validatePalace (d: PalaceDesign, site?: { width: number, depth: number }): PalaceCheck {
  const v = viewOf(d, PALACE_MATERIALS)
  const problems: string[] = []
  if (site && (d.width > site.width || d.depth > site.depth)) problems.push(`footprint ${d.width}x${d.depth} does not fit the site ${site.width}x${site.depth}`)
  const gravityBlocks = [...new Set(d.palette.slice(2).map(nameOf).filter(n => GRAVITY.test(n)))]
  if (gravityBlocks.length) problems.push(`blocks that fall: ${gravityBlocks.join(', ')}`)
  const floating = floatingBlocks(d, v)
  if (floating) problems.push(`${floating} blocks float`)
  const { light, darkSurfaces, walk, darkWalkable } = lightAndWalk(d, v, d.start)
  if (darkSurfaces) problems.push(`${darkSurfaces} surfaces a mob could spawn on are dark`)
  if (darkWalkable) problems.push(`${darkWalkable} cells you can walk to are dark`)
  const entranceReachable = walk.has((d.hall.y * d.depth + d.hall.z) * d.width + d.hall.x)
  if (!entranceReachable) problems.push('the keep hall cannot be walked to from the staircase')
  const towersUnreachable = (d.towerTops ?? []).filter(t => !walk.has((t.y * d.depth + t.z) * d.width + t.x)).length
  if (towersUnreachable) problems.push(`${towersUnreachable} corner tower tops cannot be walked to (door, steps, wall walk)`)
  const blockedStairs = stairsWithoutHeadRoom(d, v)
  if (blockedStairs) problems.push(`${blockedStairs} stairs have no head room to walk up`)
  const spireSet = new Set(d.spires ?? [])
  const areas = unreachableAreas(v, walk, { ornament: i => spireSet.has(i) })
  if (areas.length) problems.push(unreachableProblem(areas))
  const placesUnreachable = (d.places ?? []).filter(p => !walk.has((p.y * d.depth + p.z) * d.width + p.x)).map(p => p.name)
  if (placesUnreachable.length) problems.push(`cannot be walked to: ${placesUnreachable.join(', ')}`)
  const hanging = hangingBlocks(d, v)
  if (hanging) problems.push(`${hanging} blocks have nothing under or beside them to build on`)
  let meltingIce = 0
  for (let y = 0; y < d.height; y++) for (let z = 0; z < d.depth; z++) for (let x = 0; x < d.width; x++) if (v.at(x, y, z) === 'ice' && meltLight(v, light, x, y, z) >= 11) meltingIce++
  if (meltingIce) problems.push(`${meltingIce} ice blocks would melt`)
  return { ok: !problems.length, problems, floating, darkSurfaces, walkable: walk.size, darkWalkable, entranceReachable, meltingIce, gravityBlocks, blockedStairs, towersUnreachable, unreachable: areas.length, placesUnreachable, hanging }
}

// ------------------------------------------------------------------ counts and blueprint

/** Blocks by name (footing counted under "footing"), and totals. Pure. */
export function palaceCounts (d: PalaceDesign): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  return blockCounts(d, FOOTING)
}

/**
 * The design as a Blueprint for the builder (entrance facing south as drawn, site "here": it goes
 * exactly where it is told). Roles are the block names; the footing role takes natural ground
 * already there. Air cells must be clear. Pure.
 */
export function palaceBlueprint (d: PalaceDesign, name = 'ice_palace'): Blueprint {
  return voxelBlueprint(d, {
    name,
    description: `Ice palace ${d.width}x${d.depth}, ${d.height} high: terrace, translucent walls, towers with spires, frozen courtyard, tiered keep with a crown and spire`,
    meta: { tags: ['castle', 'palace', 'ice', 'decoration'], source: 'designed (icePalacePlan)' },
    footing: { role: FOOTING, default: 'snow_block', accept: FOOTING_ACCEPT }
  })
}

/** Blocks a survival bot would have to bring: everything but the footing that natural ground already fills. Pure. */
export function survivalBlocks (d: PalaceDesign): number {
  const c = palaceCounts(d)
  return c.total
}

// ------------------------------------------------------------------ previews

const GLYPH: Record<string, string> = {
  packed_ice: '#', blue_ice: 'B', snow_block: 's', quartz_block: 'q', quartz_pillar: 'I', calcite: 'c', polished_diorite: 'd',
  light_blue_stained_glass: 'g', white_stained_glass: 'w', ice: 'i', sea_lantern: '*', pearlescent_froglight: '*',
  quartz_stairs: '^', diorite_wall: '|', [FOOTING]: ','
}
const glyph = (key: string) => GLYPH[nameOf(key)] ?? '?'

/** Top view: the highest block of each column, north at the top. `step` 2 halves it. Pure. */
export function palaceTopView (d: PalaceDesign, step = 1): string {
  return topView(d, glyph, step)
}

/** Front elevation from the south: the southernmost block of each x and height, top row first. Pure. */
export function palaceFrontView (d: PalaceDesign, step = 1): string {
  return frontView(d, glyph, step)
}

/** The legend for the previews. */
export const PREVIEW_LEGEND = '# packed ice, B blue ice, s snow, q quartz, I quartz pillar, c calcite, g light blue glass, w white glass, i ice, * light, ^ stairs, | railing, , footing'
