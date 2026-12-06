// Walking, rooms, spiders and light on a blueprint (blueprint-check.ts runs these on the shipped
// blueprints whose meta asks for them; docs/guide/blueprints.md): every place you can stand on the
// design is reachable on foot from outside (through doors, up stairs and ladders), every enclosed
// room has a door, stairs have head room, a spider from outside can't climb in (defence
// blueprints: an overhang at the top of the outer walls), and nothing inside is dark enough for a
// mob to spawn. The blueprint is put in a grid with room round it and the ground under layer 0;
// the reach, unreachable-area, stairs and light helpers are the voxel ones (voxelPlan.ts).
// Pure: nothing here touches the game. Unit tests: test/blueprint-walk.test.ts.
import type { Blueprint } from './blueprint.ts'
import { Grid, gridView, unreachableAreas, stairsWithoutHeadRoom, lightLevels, nameOf, type Materials, type UnreachableArea, type VoxelDesign, type View } from './voxelPlan.ts'

/** What a cell is to someone walking or climbing. */
const OPEN = 0
const SOLID = 1
/** Solid but too tall to stand on (fences, walls). */
const FENCE = 2
/** Walked through by players, solid to mobs. */
const DOOR = 3
const LADDER = 4

/** Blocks with nothing to bump into (a torch, a flower, a carpet, a button). */
const NO_COLLISION = /(^|_)torch$|^(short_grass|tall_grass|fern|large_fern|dead_bush|snow|vine|cobweb|water|light|redstone_wire|tripwire|lever)$|_carpet$|_pressure_plate$|(^|_)rail$|_sapling$|_button$|_sign$|_banner$|^(dandelion|poppy|blue_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|sunflower|lilac|rose_bush|peony|torchflower|pink_petals)$|_tulip$|trapdoor$/
/** Passable like a door (a player opens it, a mob doesn't). */
const GATE = /_door$|_fence_gate$/
const TALL = /_fence$|_wall$/
/** Give block light. */
const LIGHTS = /(^|_)torch$|lantern$|^(glowstone|sea_lantern|shroomlight|campfire|soul_campfire|end_rod|beacon|lava)$|froglight$/
/** Let light through. */
const SEE_THROUGH = /glass|_slab$|_stairs$|leaves$|ice$|_fence|_wall$|_pane$|^iron_bars$|chest$|_bed$|_door$|trapdoor$|^ladder$|(^|_)torch$|lantern$|_carpet$|^snow$|_sign$|_banner$|_button$|^lever$|(^|_)rail$|_sapling$|grass$|fern$|^vine$|^cobweb$|^scaffolding$|^chain$|anvil$|^cauldron$|^hopper$|^lectern$|^enchanting_table$|^brewing_stand$|^end_rod$|campfire$|^flower_pot$|^potted_|_head$|_skull$|^bell$|candle$|^water$|^light$/

export const BLUEPRINT_MATERIALS: Materials = {
  lights: new Set(['torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'lantern', 'soul_lantern', 'glowstone', 'sea_lantern', 'shroomlight', 'campfire', 'soul_campfire', 'end_rod', 'beacon', 'jack_o_lantern', 'ochre_froglight', 'verdant_froglight', 'pearlescent_froglight', 'lava']),
  passes: key => SEE_THROUGH.test(nameOf(key)),
  // mobs spawn on a full top: not on glass, leaves, bottom slabs, stairs, fences, carpets...
  noSpawn: key => {
    const n = nameOf(key)
    if (/_slab$/.test(n)) return !/type=(top|double)/.test(key)
    if (/_stairs$/.test(n)) return !/half=top/.test(key)
    return SEE_THROUGH.test(n) && !/ice$/.test(n)
  },
  noStand: key => TALL.test(nameOf(key))
}

/** Room left round the blueprint (outside ground to walk round it) and air over it. */
const PAD = 2
const HEADROOM = 3

/** The blueprint in a grid: ground under layer 0 (grid layer 0), PAD columns round it. */
export interface WalkGrid {
  /** Real block keys (light, stairs). */
  blocks: Grid
  /** Block keys with doors, ladders and things without collision as air (walking, standing). */
  walk: Grid
  /** OPEN, SOLID, FENCE, DOOR, LADDER per cell. */
  cls: Uint8Array
  /** Blueprint coordinates of a grid cell index. */
  pos: (i: number) => { x: number, y: number, z: number }
}

function keyOf (name: string, state: Record<string, string> | undefined): string {
  const st = { ...(state ?? {}) }
  if (/_stairs$/.test(name) && !st.half) st.half = 'bottom'
  if (/_slab$/.test(name) && !st.type) st.type = 'bottom'
  const parts = Object.entries(st).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`)
  return parts.length ? `${name}[${parts.join(',')}]` : name
}

export function walkGrid (bp: Blueprint): WalkGrid {
  const w = bp.width + 2 * PAD
  const d = bp.depth + 2 * PAD
  const h = bp.height + 1 + HEADROOM
  const blocks = new Grid(w, h, d)
  const walk = new Grid(w, h, d)
  const cls = new Uint8Array(w * h * d)
  const idx = (x: number, y: number, z: number) => (y * d + z) * w + x
  // the ground: solid, '' (the world's)
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) cls[idx(x, 0, z)] = SOLID
  const doors: number[] = []
  for (const c of bp.cells) {
    const x = c.x + PAD
    const y = c.y + 1
    const z = c.z + PAD
    const i = idx(x, y, z)
    if (c.role === 'air') { blocks.set(x, y, z, 'air'); walk.set(x, y, z, 'air'); continue }
    const role = bp.roles[c.role]
    const name = String(role?.default ?? c.role).replace(/^minecraft:/, '')
    const key = keyOf(name, { ...(role?.state as Record<string, string> | undefined ?? {}), ...(c.state ?? {}) })
    blocks.set(x, y, z, key)
    const kind = role?.kind ?? 'block'
    if (kind === 'door' || GATE.test(name)) { cls[i] = DOOR; walk.set(x, y, z, 'air'); if (!c.passive) doors.push(i); continue }
    if (name === 'ladder' || /^(vine|scaffolding)$/.test(name)) { cls[i] = LADDER; walk.set(x, y, z, 'air'); continue }
    if (kind === 'attachment' || NO_COLLISION.test(name)) { cls[i] = OPEN; walk.set(x, y, z, 'air'); continue }
    cls[i] = TALL.test(name) ? FENCE : SOLID
    walk.set(x, y, z, key)
  }
  // a door drawn by its bottom half: the cell over it is the top half
  for (const i of doors) {
    const up = i + w * d
    if (up < cls.length && cls[up] === OPEN && blocks.palette[blocks.cells[up]!] === '') cls[up] = DOOR
  }
  return {
    blocks,
    walk,
    cls,
    pos: i => { const x = i % w; const r = (i - x) / w; const z = r % d; return { x: x - PAD, y: (r - z) / d - 1, z: z - PAD } }
  }
}

const designOf = (g: Grid): VoxelDesign => ({ width: g.w, depth: g.d, height: g.h, cells: g.cells, palette: g.palette, groundLayer: 0 })

/**
 * Standing cells reachable on foot from the ground round the blueprint: steps up one, drops up
 * to three, up and down ladders, through doors when `doors`. Pure.
 */
export function reachFromOutside (wg: WalkGrid, doors = true): Set<number> {
  const { w, h, d } = wg.walk
  const cls = wg.cls
  const idx = (x: number, y: number, z: number) => (y * d + z) * w + x
  const inG = (x: number, y: number, z: number) => x >= 0 && z >= 0 && x < w && z < d && y >= 0
  const pass = (x: number, y: number, z: number) => {
    if (!inG(x, y, z)) return false
    if (y >= h) return true
    const c = cls[idx(x, y, z)]!
    return c === OPEN || c === LADDER || (doors && c === DOOR)
  }
  const ladder = (x: number, y: number, z: number) => inG(x, y, z) && y < h && cls[idx(x, y, z)] === LADDER
  const support = (x: number, y: number, z: number) => inG(x, y, z) && y < h && cls[idx(x, y, z)] === SOLID
  const stand = (x: number, y: number, z: number) => y >= 1 && y < h && pass(x, y, z) && pass(x, y + 1, z) && (support(x, y - 1, z) || ladder(x, y, z) || ladder(x, y - 1, z))
  const seen = new Set<number>()
  const q: [number, number, number][] = []
  const add = (x: number, y: number, z: number) => { const k = idx(x, y, z); if (!seen.has(k)) { seen.add(k); q.push([x, y, z]) } }
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) if ((x === 0 || z === 0 || x === w - 1 || z === d - 1) && stand(x, 1, z)) add(x, 1, z)
  for (let i = 0; i < q.length; i++) {
    const [x, y, z] = q[i]!
    if (ladder(x, y, z) && stand(x, y + 1, z)) add(x, y + 1, z)
    if (ladder(x, y - 1, z) && stand(x, y - 1, z)) add(x, y - 1, z)
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx
      const nz = z + dz
      for (const dy of [0, 1, -1, -2, -3]) {
        const ny = y + dy
        if (dy === 1 && !pass(x, y + 2, z)) continue
        if (dy < 0 && ![...Array(-dy).keys()].every(k => pass(nx, y - k, nz) && pass(nx, y + 1, nz))) continue
        if (!stand(nx, ny, nz)) continue
        add(nx, ny, nz)
        break
      }
    }
  }
  return seen
}

/** An enclosed space you could stand in with no door into it. */
export interface DoorlessRoom { size: number, sample: { x: number, y: number, z: number } }

/**
 * Enclosed rooms without a door: the open cells (doors and walls shut) that air from outside the
 * blueprint can't get to, with a standing place in them and no door on their edge. Pure.
 */
export function doorlessRooms (wg: WalkGrid): DoorlessRoom[] {
  const { w, h, d } = wg.walk
  const cls = wg.cls
  const n = w * h * d
  const idx = (x: number, y: number, z: number) => (y * d + z) * w + x
  const air = (i: number) => cls[i] === OPEN || cls[i] === LADDER
  const comp = new Int32Array(n).fill(-1)
  const N6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const
  const fill = (start: number, id: number): number[] => {
    const q = [start]
    comp[start] = id
    for (let k = 0; k < q.length; k++) {
      const i = q[k]!
      const x = i % w; const r = (i - x) / w; const z = r % d; const y = (r - z) / d
      for (const [dx, dy, dz] of N6) {
        const nx = x + dx; const ny = y + dy; const nz = z + dz
        if (nx < 0 || nz < 0 || ny < 1 || nx >= w || nz >= d || ny >= h) continue
        const j = idx(nx, ny, nz)
        if (comp[j] !== -1 || !air(j)) continue
        comp[j] = id
        q.push(j)
      }
    }
    return q
  }
  // outside: every open cell on the grid's sides and top
  for (let y = 1; y < h; y++) {
    for (let z = 0; z < d; z++) {
      for (let x = 0; x < w; x++) {
        const i = idx(x, y, z)
        if ((x === 0 || z === 0 || x === w - 1 || z === d - 1 || y === h - 1) && air(i) && comp[i] === -1) fill(i, 0)
      }
    }
  }
  const out: DoorlessRoom[] = []
  let id = 1
  for (let i = w * d; i < n; i++) {
    if (comp[i] !== -1 || !air(i)) continue
    const cells = fill(i, id++)
    const set = new Set(cells)
    let canStand = false
    let door = false
    for (const c of cells) {
      const x = c % w; const r = (c - x) / w; const z = r % d; const y = (r - z) / d
      const below = cls[idx(x, y - 1, z)]
      if (set.has(c + w * d) && (below === SOLID || cls[c] === LADDER)) canStand = true
      for (const [dx, dy, dz] of N6) {
        const nx = x + dx; const ny = y + dy; const nz = z + dz
        if (nx < 0 || nz < 0 || ny < 0 || nx >= w || nz >= d || ny >= h) continue
        if (cls[idx(nx, ny, nz)] === DOOR) door = true
      }
    }
    if (canStand && !door) out.push({ size: cells.length, sample: wg.pos(cells[0]!) })
  }
  return out.sort((a, b) => b.size - a.size)
}

/**
 * The first place inside (standing cells reachable through a door but not without one) that a
 * spider from outside can climb to, or null. A spider walks on anything, climbs any face it is
 * next to, and can't open doors; an overhang stops it, since it can't climb out from under it.
 * Pure.
 */
export function spiderWayIn (wg: WalkGrid, inside: Set<number>): { x: number, y: number, z: number } | null {
  const { w, h, d } = wg.walk
  const cls = wg.cls
  const idx = (x: number, y: number, z: number) => (y * d + z) * w + x
  const inG = (x: number, y: number, z: number) => x >= 0 && z >= 0 && y >= 0 && x < w && z < d && y < h
  const open = (x: number, y: number, z: number) => inG(x, y, z) && y >= 1 && (cls[idx(x, y, z)] === OPEN || cls[idx(x, y, z)] === LADDER)
  const hard = (x: number, y: number, z: number) => inG(x, y, z) && (cls[idx(x, y, z)] === SOLID || cls[idx(x, y, z)] === FENCE || cls[idx(x, y, z)] === DOOR)
  const clings = (x: number, y: number, z: number) => hard(x + 1, y, z) || hard(x - 1, y, z) || hard(x, y, z + 1) || hard(x, y, z - 1)
  const seen = new Set<number>()
  const q: [number, number, number][] = []
  const add = (x: number, y: number, z: number) => { const k = idx(x, y, z); if (!seen.has(k)) { seen.add(k); q.push([x, y, z]) } }
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) if ((x === 0 || z === 0 || x === w - 1 || z === d - 1) && open(x, 1, z)) add(x, 1, z)
  for (let i = 0; i < q.length; i++) {
    const [x, y, z] = q[i]!
    if (inside.has(idx(x, y, z))) return wg.pos(idx(x, y, z))
    const cling = clings(x, y, z)
    // on something, on a face, or just over the top of the face it climbed
    if (hard(x, y - 1, z) || cling || clings(x, y - 1, z)) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (open(x + dx, y, z + dz)) add(x + dx, y, z + dz)
    if (cling && open(x, y + 1, z)) add(x, y + 1, z)
    if (open(x, y - 1, z)) add(x, y - 1, z)
  }
  return null
}

export interface WalkReport {
  /** Standing places (4+ cells) on the design you can't walk to from outside. */
  unreachable: UnreachableArea[]
  doorless: DoorlessRoom[]
  stairsNoHeadRoom: number
  /** Standing cells only reachable through a door. */
  inside: number
  /** Where a spider from outside gets in, or null. */
  spider: { x: number, y: number, z: number } | null
  /** Inside standing cells with no block light on a block mobs spawn on. */
  dark: { x: number, y: number, z: number }[]
}

/** All the walking facts of a blueprint (grid coordinates converted back to the blueprint's). Pure. */
export function walkReport (bp: Blueprint): WalkReport {
  const wg = walkGrid(bp)
  const walkView: View = gridView(wg.walk, 0, BLUEPRINT_MATERIALS)
  const lightView: View = gridView(wg.blocks, 0, BLUEPRINT_MATERIALS)
  const all = reachFromOutside(wg, true)
  const out = reachFromOutside(wg, false)
  const inside = new Set([...all].filter(i => !out.has(i)))
  const unreachable = unreachableAreas(walkView, all, { minSize: 4 }).map(a => {
    const s = wg.pos((a.sample.y * wg.walk.d + a.sample.z) * wg.walk.w + a.sample.x)
    return { ...a, sample: s, minY: a.minY - 1, maxY: a.maxY - 1 }
  })
  const light = lightLevels(lightView)
  const dark: { x: number, y: number, z: number }[] = []
  const plane = wg.walk.w * wg.walk.d
  for (const i of inside) {
    if (light[i]! > 0) continue
    const below = wg.blocks.palette[wg.blocks.cells[i - plane]!]!
    if (below === '' || below === 'air' || BLUEPRINT_MATERIALS.noSpawn(below)) continue
    dark.push(wg.pos(i))
  }
  return {
    unreachable,
    doorless: doorlessRooms(wg),
    stairsNoHeadRoom: stairsWithoutHeadRoom(designOf(wg.walk), walkView),
    inside: inside.size,
    spider: spiderWayIn(wg, inside),
    dark
  }
}

/** Which walking checks a blueprint's meta asks for: walkable: true; defence-tagged ones also spider proof (unless spiderproof: false); lit: true. */
export function walkChecksOf (bp: Pick<Blueprint, 'meta'>): { walkable: boolean, spider: boolean, lit: boolean } {
  const m = (bp.meta ?? {}) as Record<string, unknown>
  const tags = Array.isArray(m.tags) ? m.tags.map(String) : []
  const walkable = m.walkable === true
  return { walkable, spider: walkable && m.spiderproof !== false && (m.spiderproof === true || tags.includes('defence')), lit: walkable && m.lit === true }
}

const at = (p: { x: number, y: number, z: number }) => `(${p.x}, ${p.y}, ${p.z})`

/** The problems blueprint-check reports for a blueprint, by what its meta asks for ([] when it asks for nothing). Pure. */
export function walkProblems (bp: Blueprint): string[] {
  const want = walkChecksOf(bp)
  if (!want.walkable) return []
  const r = walkReport(bp)
  const out: string[] = []
  if (r.unreachable.length) out.push(`walkable: ${r.unreachable.length} place${r.unreachable.length === 1 ? '' : 's'} to stand can't be walked to from outside: ${r.unreachable.slice(0, 4).map(a => `${a.size} cells at ${at(a.sample)}`).join(', ')}`)
  if (r.doorless.length) out.push(`walkable: ${r.doorless.length} enclosed room${r.doorless.length === 1 ? '' : 's'} without a door: ${r.doorless.slice(0, 4).map(a => `${a.size} cells at ${at(a.sample)}`).join(', ')}`)
  if (r.stairsNoHeadRoom) out.push(`walkable: ${r.stairsNoHeadRoom} stair${r.stairsNoHeadRoom === 1 ? '' : 's'} without head room`)
  if (want.spider && r.spider) out.push(`spider proof: a spider climbs in from outside to ${at(r.spider)} (an overhang at the top of the outer walls stops it)`)
  if (want.lit && r.dark.length) out.push(`lit: ${r.dark.length} dark spot${r.dark.length === 1 ? '' : 's'} inside where mobs can spawn, e.g. ${r.dark.slice(0, 4).map(at).join(', ')}`)
  return out
}
