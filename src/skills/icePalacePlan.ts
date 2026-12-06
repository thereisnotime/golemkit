// Ice palace: a parametric, symmetric fairy-tale ice castle as pure data. An octagonal terrace
// with a grand staircase and a gatehouse, translucent curtain walls (blue glass between ice
// pilasters, snow trim, crenellations, a wall walk), four corner towers and two gate towers with
// conical spires, a frozen courtyard with ice spikes and a snow path, and a central keep: a
// podium with a wide staircase up to an arched entrance, three tapering octagonal tiers with
// arched windows, cornices and parapets, slender solid turrets, a balcony over the entrance, a
// pointed crown and a tall central spire. Light blocks hidden in floors, roofs and spires light
// every surface a mob could spawn on.
//
// Nothing here touches the game. `designIcePalace` paints a voxel grid, `validatePalace` checks
// it (supported, lit, reachable, melt-safe, fits the site), `palaceBlueprint` turns it into a
// Blueprint the normal builder executes, and `palaceTopView` / `palaceFrontView` print it.
// Unit tests: test/ice-palace.test.ts.
import type { Blueprint, Cell, Role } from './blueprint.ts'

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

const nameOf = (key: string) => key.replace(/\[.*$/, '')

// ------------------------------------------------------------------ the grid

/** Cell values: 0 = don't care (the world as it is), 1 = air (must be clear), 2+ = palette index. */
export const UNSET = 0
export const AIR = 1

export interface PalaceDesign {
  options: PalaceOptions
  width: number
  depth: number
  height: number
  /** Index = (y * depth + z) * width + x. */
  cells: Uint16Array
  /** Value -> block key ("quartz_stairs[facing=north,half=bottom]", "footing"); 0 and 1 are "" and "air". */
  palette: string[]
  /** Layer of the ground surface (the top footing layer). */
  groundLayer: number
  /** Where the palace starts and where the keep hall is (local), for reachability. */
  start: { x: number, y: number, z: number }
  hall: { x: number, y: number, z: number }
  /** Light blocks added to light surfaces the base layout left dark. */
  extraLights: number
  /** Plain ice turned into glass because a light would melt it. */
  iceToGlass: number
}

class Grid {
  readonly w: number
  readonly h: number
  readonly d: number
  readonly cells: Uint16Array
  readonly palette: string[] = ['', 'air']
  private readonly index = new Map<string, number>([['', 0], ['air', 1]])
  constructor (w: number, h: number, d: number) {
    this.w = w; this.h = h; this.d = d
    this.cells = new Uint16Array(w * h * d)
  }

  in (x: number, y: number, z: number): boolean {
    return x >= 0 && y >= 0 && z >= 0 && x < this.w && y < this.h && z < this.d
  }

  idx (x: number, y: number, z: number): number { return (y * this.d + z) * this.w + x }
  val (key: string): number {
    let v = this.index.get(key)
    if (v === undefined) { v = this.palette.length; this.palette.push(key); this.index.set(key, v) }
    return v
  }

  set (x: number, y: number, z: number, key: string): void {
    if (this.in(x, y, z)) this.cells[this.idx(x, y, z)] = this.val(key)
  }

  get (x: number, y: number, z: number): string {
    return this.in(x, y, z) ? this.palette[this.cells[this.idx(x, y, z)]!]! : ''
  }
}

// ------------------------------------------------------------------ shapes

/** Octagon of "radius" r (half width) with corners cut by ch, around a centre (dx, dz relative). */
const octagon = (r: number, ch: number) => (dx: number, dz: number) =>
  Math.abs(dx) <= r && Math.abs(dz) <= r && Math.abs(dx) + Math.abs(dz) <= 2 * r - ch
const disk = (r: number) => (dx: number, dz: number) => dx * dx + dz * dz <= (r + 0.5) * (r + 0.5)
type Shape = (dx: number, dz: number) => boolean
/** In the shape with a 4-neighbour outside it. */
const onShell = (s: Shape, dx: number, dz: number) => s(dx, dz) && (!s(dx + 1, dz) || !s(dx - 1, dz) || !s(dx, dz + 1) || !s(dx, dz - 1))

const STAIRS_N = 'quartz_stairs[facing=north,half=bottom]'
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
  for (let z = 0; z <= zs; z++) {
    for (let x = 0; x < W; x++) {
      const e = edge(x, z)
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
        }
      }
    }
    g.set(Math.round(tx), y0 + height, Math.round(tz), PILLAR)
    g.set(Math.round(tx), y0 + height + 1, Math.round(tz), PILLAR)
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
        if (onShell(frill, dx, dz) && !shape(dx, dz)) g.set(Math.round(tx + dx), y0 + height - 1, Math.round(tz + dz), 'snow_block')
      }
    }
    cone(tx, tz, y0 + height, r + 1, spire, true)
  }
  const slit = o.useIce ? 'ice' : 'light_blue_stained_glass'
  // corner towers at the middle of the cut corners, on the wall, entered from the wall walk
  const tr = o.towerRadius
  const tdx = Math.round(Rx - chP / 2 - 1)
  const tdz = Math.round(Rz - chP / 2 - 1)
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    const tx = cx + sx * tdx
    const tz = czp + sz * tdz
    tower(tx, tz, W0, tr, o.towerHeight, o.towerSpire, W0 + wh, slit)
    // doorways from the wall walk (the inner shell only)
    for (let dz = -tr; dz <= tr; dz++) {
      for (let dx = -tr; dx <= tr; dx++) {
        const x = Math.round(tx + dx)
        const z = Math.round(tz + dz)
        if (!onShell(disk(tr), dx, dz) || edge(x, z) !== 1) continue
        g.set(x, W0 + wh, z, 'air')
        g.set(x, W0 + wh + 1, z, 'air')
      }
    }
  }
  // gate towers either side of the gate, solid
  const gr = Math.max(2, tr - 1)
  const gateTowerH = wh + Math.max(4, Math.round(wh * 0.75))
  for (const sx of [-1, 1]) tower(cx + sx * (gateHalf + gr + 2), zs - gr, W0, gr, gateTowerH, Math.max(5, Math.round(o.towerSpire * 0.65)), null, slit)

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
  const tier = (shape: Shape, r: number, y0: number, h: number, door: 'entrance' | 'door' | null, windowRows: number[][]) => {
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
    // the way in on the south face
    if (door) {
      const half = door === 'entrance' ? 2 : 1
      const high = door === 'entrance' ? 7 : 5
      const rows = archRows(half, high)
      const z = Math.round(czk + r)
      for (let x = Math.round(cx - half - 1); x <= Math.round(cx + half + 1); x++) {
        const dx = Math.abs(x - cx)
        for (let row = 0; row <= high; row++) {
          const hw = rows(row)
          if (dx <= hw) g.set(x, y0 + row, z, 'air')
          else if (dx === hw + 1 || (hw < 0 && dx === 0)) g.set(x, y0 + row, z, row < high - 2 ? PILLAR : 'calcite')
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
  tier(t1, r1, PW, h1, 'entrance', rowsFor(h1))
  tier(t2, r2, B2, h2, 'door', rowsFor(h2))
  tier(t3, r3, B3, h3, 'door', rowsFor(h3))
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

  // interior stairs: two flights up the hall to the first roof (into the second tier)
  const flightX = Math.max(2, Math.round(r2 * 0.6))
  const zTop = czk - Math.round(h1 / 2) + 1
  for (const sx of [-1, 1]) {
    const x = Math.round(cx + sx * flightX)
    for (let k = 0; k < h1; k++) {
      const z = zTop + (h1 - 1 - k)
      for (let y = PW; y < PW + k; y++) g.set(x, y, z, (k - (y - PW)) === 1 && k % 4 === 0 ? 'sea_lantern' : 'quartz_block')
      g.set(x, PW + k, z, STAIRS_N)
      for (let y = PW + k + 1; y <= PW + k + 3; y++) if (y >= PW + h1 - 1 || g.get(x, y, z) !== '') g.set(x, y, z, y <= PW + k + 2 ? 'air' : g.get(x, y, z))
    }
  }

  // slender solid turrets: four round the podium rising past the second tier, four on the second tier's corners
  const turretOff = Math.round(r1 - chK(r1) / 2 + 1.5)
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    tower(cx + sx * turretOff, czk + sz * turretOff, PW, 2, B3 - PW, Math.max(6, Math.round(o.spireHeight * 0.6)), null, slit)
  }
  const t2Off = Math.round(r2 - chK(r2) / 2)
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

  // 6. light every surface a mob could spawn on; then keep plain ice away from light
  const extraLights = lightUp(g, groundLayer)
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
    extraLights,
    iceToGlass
  }
}

// ------------------------------------------------------------------ light, support, walking

interface View {
  w: number
  h: number
  d: number
  /** Block key at a cell ('' = don't care, 'air'). */
  at: (x: number, y: number, z: number) => string
  groundLayer: number
}

const viewOf = (d: Pick<PalaceDesign, 'width' | 'height' | 'depth' | 'cells' | 'palette' | 'groundLayer'>): View => ({
  w: d.width,
  h: d.height,
  d: d.depth,
  groundLayer: d.groundLayer,
  at: (x, y, z) => (x >= 0 && y >= 0 && z >= 0 && x < d.width && y < d.height && z < d.depth ? d.palette[d.cells[(y * d.depth + z) * d.width + x]!]! : '')
})

/** Unset cells at or under the ground layer are the ground itself. */
const isGround = (v: View, y: number, key: string) => key === '' && y <= v.groundLayer
/** Light goes through: air, unset above ground, glass, ice, stairs, walls. */
function transparent (v: View, x: number, y: number, z: number): boolean {
  const k = v.at(x, y, z)
  if (k === 'air') return true
  if (k === '') return y > v.groundLayer
  return SEE_THROUGH.has(nameOf(k))
}
/** Nothing in the way of walking (air, or unset above the ground). */
function open (v: View, x: number, y: number, z: number): boolean {
  if (y >= v.h) return true
  const k = v.at(x, y, z)
  return k === 'air' || (k === '' && y > v.groundLayer)
}
/** Something to stand on (any design block, or the ground). */
function solidUnder (v: View, x: number, y: number, z: number): boolean {
  if (y < 0) return true
  const k = v.at(x, y, z)
  if (k === '') return y <= v.groundLayer
  return k !== 'air' && nameOf(k) !== 'diorite_wall'
}

/**
 * Block light (0..15) of every cell: from each light block, minus one per step through cells
 * light passes. Out of the grid light is lost (conservative). Pure.
 */
export function lightLevels (v: View, extra: number[] = [], into?: Uint8Array): Uint8Array {
  const n = v.w * v.h * v.d
  const light = into ?? new Uint8Array(n)
  const buckets: number[][] = Array.from({ length: 16 }, () => [])
  const push = (i: number, level: number) => { if (level > light[i]!) { light[i] = level; buckets[level]!.push(i) } }
  if (!into) {
    for (let y = 0; y < v.h; y++) for (let z = 0; z < v.d; z++) for (let x = 0; x < v.w; x++) if (LIGHTS.has(nameOf(v.at(x, y, z)))) push((y * v.d + z) * v.w + x, 15)
  }
  for (const i of extra) push(i, 15)
  for (let level = 15; level > 1; level--) {
    const list = buckets[level]!
    for (let k = 0; k < list.length; k++) {
      const i = list[k]!
      if (light[i]! !== level) continue
      const x = i % v.w
      const rest = (i - x) / v.w
      const z = rest % v.d
      const y = (rest - z) / v.d
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
        const nx = x + dx
        const ny = y + dy
        const nz = z + dz
        if (nx < 0 || ny < 0 || nz < 0 || nx >= v.w || ny >= v.h || nz >= v.d) continue
        if (!transparent(v, nx, ny, nz)) continue
        push((ny * v.d + nz) * v.w + nx, level - 1)
      }
    }
  }
  return light
}

/**
 * Cells where a mob could spawn: feet and head open, a full opaque design block underneath
 * (not glass, ice, stairs or a wall: nothing spawns on those). Pure.
 */
export function spawnSurfaces (v: View): { x: number, y: number, z: number }[] {
  const out: { x: number, y: number, z: number }[] = []
  for (let y = 1; y < v.h; y++) {
    for (let z = 0; z < v.d; z++) {
      for (let x = 0; x < v.w; x++) {
        if (!open(v, x, y, z) || !open(v, x, y + 1, z)) continue
        const below = v.at(x, y - 1, z)
        if (below === '' || below === 'air' || SEE_THROUGH.has(nameOf(below))) continue
        out.push({ x, y, z })
      }
    }
  }
  return out
}

/** Adds lights (into a host block under or beside the cell) until every spawn surface is lit; returns how many. */
function lightUp (g: Grid, groundLayer: number): number {
  const v: View = { w: g.w, h: g.h, d: g.d, groundLayer, at: (x, y, z) => g.get(x, y, z) }
  const light = lightLevels(v)
  let added = 0
  const idx = (x: number, y: number, z: number) => (y * g.d + z) * g.w + x
  for (const s of spawnSurfaces(v)) {
    if (light[idx(s.x, s.y, s.z)]! > 0) continue
    // the block underneath, else a host beside or two below
    const hosts = [[0, -1, 0], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1], [0, -2, 0]] as const
    for (const [dx, dy, dz] of hosts) {
      const x = s.x + dx
      const y = s.y + dy
      const z = s.z + dz
      if (!LIGHT_HOSTS.has(nameOf(g.get(x, y, z)))) continue
      g.set(x, y, z, (x + z) % 2 ? 'pearlescent_froglight' : 'sea_lantern')
      lightLevels(v, [idx(x, y, z)], light)
      added++
      break
    }
  }
  return added
}

/** Plain ice where block light is 12 or more melts: those become light blue glass. Returns how many. */
function meltSafe (g: Grid, groundLayer: number): number {
  const v: View = { w: g.w, h: g.h, d: g.d, groundLayer, at: (x, y, z) => g.get(x, y, z) }
  const light = lightLevels(v)
  let n = 0
  for (let y = 0; y < g.h; y++) {
    for (let z = 0; z < g.d; z++) {
      for (let x = 0; x < g.w; x++) {
        if (g.get(x, y, z) !== 'ice') continue
        if (meltLight(v, light, x, y, z) >= 12) { g.set(x, y, z, 'light_blue_stained_glass'); n++ }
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

/** Standing cells reachable on foot from `start` (steps up one, drops up to three). Pure. */
export function walkable (v: View, start: { x: number, y: number, z: number }): Set<number> {
  const idx = (x: number, y: number, z: number) => (y * v.d + z) * v.w + x
  const stand = (x: number, y: number, z: number) => x >= 0 && z >= 0 && x < v.w && z < v.d && y > 0 && y < v.h &&
    open(v, x, y, z) && open(v, x, y + 1, z) && solidUnder(v, x, y - 1, z)
  const seen = new Set<number>()
  if (!stand(start.x, start.y, start.z)) return seen
  const q = [[start.x, start.y, start.z] as [number, number, number]]
  seen.add(idx(start.x, start.y, start.z))
  for (let i = 0; i < q.length; i++) {
    const [x, y, z] = q[i]!
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx
      const nz = z + dz
      for (const dy of [0, 1, -1, -2, -3]) {
        const ny = y + dy
        if (dy === 1 && !open(v, x, y + 2, z)) continue
        if (dy < 0 && ![...Array(-dy).keys()].every(k => open(v, nx, y - k, nz) && open(v, nx, y + 1, nz))) continue
        if (!stand(nx, ny, nz)) continue
        const k = idx(nx, ny, nz)
        if (!seen.has(k)) { seen.add(k); q.push([nx, ny, nz]) }
        break
      }
    }
  }
  return seen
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
  /** Plain ice in light 12+ (would melt into water). */
  meltingIce: number
  gravityBlocks: string[]
}

/**
 * Checks a design: it fits the site, every block is held (6-neighbour) to the ground or the
 * footing, every surface a mob could spawn on and every cell you can walk to is lit, the keep
 * hall can be walked to from the foot of the staircase, no plain ice sits where it would melt,
 * no blocks that fall. Pure.
 */
export function validatePalace (d: PalaceDesign, site?: { width: number, depth: number }): PalaceCheck {
  const v = viewOf(d)
  const problems: string[] = []
  if (site && (d.width > site.width || d.depth > site.depth)) problems.push(`footprint ${d.width}x${d.depth} does not fit the site ${site.width}x${site.depth}`)
  const gravityBlocks = [...new Set(d.palette.slice(2).map(nameOf).filter(n => GRAVITY.test(n)))]
  if (gravityBlocks.length) problems.push(`blocks that fall: ${gravityBlocks.join(', ')}`)
  // support: flood from the bottom layer and from blocks resting on the ground
  const n = d.width * d.height * d.depth
  const held = new Uint8Array(n)
  const q: number[] = []
  const isBlock = (i: number) => d.cells[i]! >= 2
  for (let y = 0; y < d.height; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        const i = (y * d.depth + z) * d.width + x
        if (!isBlock(i)) continue
        if (y === 0 || isGround(v, y - 1, v.at(x, y - 1, z))) { held[i] = 1; q.push(i) }
      }
    }
  }
  for (let k = 0; k < q.length; k++) {
    const i = q[k]!
    const x = i % d.width
    const rest = (i - x) / d.width
    const z = rest % d.depth
    const y = (rest - z) / d.depth
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const) {
      const nx = x + dx
      const ny = y + dy
      const nz = z + dz
      if (nx < 0 || ny < 0 || nz < 0 || nx >= d.width || ny >= d.height || nz >= d.depth) continue
      const j = (ny * d.depth + nz) * d.width + nx
      if (held[j] || !isBlock(j)) continue
      held[j] = 1
      q.push(j)
    }
  }
  let floating = 0
  for (let i = 0; i < n; i++) if (isBlock(i) && !held[i]) floating++
  if (floating) problems.push(`${floating} blocks float`)
  const light = lightLevels(v)
  const at = (p: { x: number, y: number, z: number }) => (p.y * d.depth + p.z) * d.width + p.x
  const darkSurfaces = spawnSurfaces(v).filter(s => light[at(s)] === 0).length
  if (darkSurfaces) problems.push(`${darkSurfaces} surfaces a mob could spawn on are dark`)
  const walk = walkable(v, d.start)
  let darkWalkable = 0
  for (const i of walk) {
    const x = i % d.width
    const rest = (i - x) / d.width
    const z = rest % d.depth
    const y = (rest - z) / d.depth
    // only cells over the palace count (the open ground round it is the world's)
    if (v.at(x, y - 1, z) === '' ) continue
    if (light[i] === 0) darkWalkable++
  }
  if (darkWalkable) problems.push(`${darkWalkable} cells you can walk to are dark`)
  const entranceReachable = walk.has(at(d.hall))
  if (!entranceReachable) problems.push('the keep hall cannot be walked to from the staircase')
  let meltingIce = 0
  for (let y = 0; y < d.height; y++) for (let z = 0; z < d.depth; z++) for (let x = 0; x < d.width; x++) if (v.at(x, y, z) === 'ice' && meltLight(v, light, x, y, z) >= 12) meltingIce++
  if (meltingIce) problems.push(`${meltingIce} ice blocks would melt`)
  return { ok: !problems.length, problems, floating, darkSurfaces, walkable: walk.size, darkWalkable, entranceReachable, meltingIce, gravityBlocks }
}

// ------------------------------------------------------------------ counts and blueprint

/** Blocks by name (footing counted under "footing"), and totals. Pure. */
export function palaceCounts (d: PalaceDesign): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  const per = new Map<number, number>()
  for (const v of d.cells) per.set(v, (per.get(v) ?? 0) + 1)
  const blocks: Record<string, number> = {}
  let total = 0
  let footing = 0
  let air = 0
  for (const [v, n] of per) {
    if (v === UNSET) continue
    if (v === AIR) { air += n; continue }
    const name = nameOf(d.palette[v]!)
    if (name === FOOTING) footing += n
    else total += n
    blocks[name] = (blocks[name] ?? 0) + n
  }
  return { blocks: Object.fromEntries(Object.entries(blocks).sort((a, b) => b[1] - a[1])), total, footing, air }
}

/**
 * The design as a Blueprint for the builder (entrance facing south as drawn, site "here": it goes
 * exactly where it is told). Roles are the block names; the footing role takes natural ground
 * already there. Air cells must be clear. Pure.
 */
export function palaceBlueprint (d: PalaceDesign, name = 'ice_palace'): Blueprint {
  const roles: Record<string, Role> = {}
  const role = (block: string): Role => ({ default: block, kind: 'block', optional: false, material: false, wood: false, gather: true })
  const cells: Cell[] = []
  const parsed = d.palette.map(k => {
    if (k === '' || k === 'air') return null
    const m = /^([a-z0-9_]+)(?:\[(.*)\])?$/.exec(k)!
    const state = m[2] ? Object.fromEntries(m[2].split(',').map(p => p.split('=') as [string, string])) : undefined
    return { role: m[1]!, state }
  })
  for (let y = 0; y < d.height; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        const v = d.cells[(y * d.depth + z) * d.width + x]!
        if (v === UNSET) continue
        if (v === AIR) { cells.push({ x, y, z, role: 'air' }); continue }
        const p = parsed[v]!
        if (!roles[p.role]) roles[p.role] = p.role === FOOTING ? { ...role('snow_block'), accept: FOOTING_ACCEPT } : role(p.role)
        const cell: Cell = { x, y, z, role: p.role }
        if (p.state) cell.state = p.state
        cells.push(cell)
      }
    }
  }
  return {
    name,
    description: `Ice palace ${d.width}x${d.depth}, ${d.height} high: terrace, translucent walls, towers with spires, frozen courtyard, tiered keep with a crown and spire`,
    meta: { tags: ['castle', 'palace', 'ice', 'decoration'], source: 'designed (icePalacePlan)' },
    facing: 'south',
    site: 'here',
    roles,
    width: d.width,
    depth: d.depth,
    height: d.height,
    cells
  }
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
  const v = viewOf(d)
  const lines: string[] = []
  for (let z = 0; z < d.depth; z += step) {
    let line = ''
    for (let x = 0; x < d.width; x += step) {
      let ch = ' '
      for (let y = d.height - 1; y >= 0; y--) {
        const k = v.at(x, y, z)
        if (k && k !== 'air') { ch = glyph(k); break }
      }
      line += ch
    }
    lines.push(line.replace(/\s+$/, ''))
  }
  return lines.join('\n')
}

/** Front elevation from the south: the southernmost block of each x and height, top row first. Pure. */
export function palaceFrontView (d: PalaceDesign, step = 1): string {
  const v = viewOf(d)
  const lines: string[] = []
  for (let y = d.height - 1; y >= d.groundLayer; y -= step) {
    let line = ''
    for (let x = 0; x < d.width; x += step) {
      let ch = ' '
      for (let z = d.depth - 1; z >= 0; z--) {
        const k = v.at(x, y, z)
        if (k && k !== 'air') { ch = glyph(k); break }
      }
      line += ch
    }
    lines.push(line.replace(/\s+$/, ''))
  }
  while (lines.length && !lines[0]) lines.shift()
  return lines.join('\n')
}

/** The legend for the previews. */
export const PREVIEW_LEGEND = '# packed ice, B blue ice, s snow, q quartz, I quartz pillar, c calcite, g light blue glass, w white glass, i ice, * light, ^ stairs, | railing, , footing'
