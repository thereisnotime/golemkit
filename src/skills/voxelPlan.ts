// Shared pieces of the generated voxel designs (icePalacePlan.ts, colosseumPlan.ts,
// brasiliaCathedralPlan.ts): the grid a design paints, a read-only view of it, and the checks
// every big design runs: block light from the light blocks, the surfaces a mob could spawn on, the
// cells reachable on foot, blocks held to the ground, blocks that can't go in bottom-up, stairs
// without head room, lights added where a surface is dark, block counts, the Blueprint the
// builder executes and the top and front text previews. A design says what its blocks do through
// `Materials` (which give light, which let light through, which nothing spawns on).
// Pure: nothing here touches the game. Unit tests: test/ice-palace.test.ts, test/colosseum.test.ts,
// test/brasilia-cathedral.test.ts.
import type { Blueprint, Cell, Role } from './blueprint.ts'

/** Cell values: 0 = don't care (the world as it is), 1 = air (must be clear), 2+ = palette index. */
export const UNSET = 0
export const AIR = 1

/** "quartz_stairs[facing=north]" -> "quartz_stairs". */
export const nameOf = (key: string) => key.replace(/\[.*$/, '')

/** A design as data: index = (y * depth + z) * width + x into the palette ('' and 'air' first). */
export interface VoxelDesign {
  width: number
  depth: number
  height: number
  cells: Uint16Array
  palette: string[]
  /** Layer of the ground surface (the top footing layer). */
  groundLayer: number
}

/** What a design's blocks do for light, spawning and standing. */
export interface Materials {
  /** Block names that give light 15. */
  lights: ReadonlySet<string>
  /** Light passes through the block (glass, ice, stairs, slabs, walls, ...). Gets the full key with its state. */
  passes: (key: string) => boolean
  /** Nothing spawns on top (glass, bottom slabs and stairs, walls, trapdoors, ...). Gets the full key. */
  noSpawn: (key: string) => boolean
  /** Not a floor to walk on (walls and fences are too tall to step onto). Gets the full key. */
  noStand?: (key: string) => boolean
}

export class Grid {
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

// ------------------------------------------------------------------ the view

export interface View {
  w: number
  h: number
  d: number
  /** Block key at a cell ('' = don't care, 'air'). */
  at: (x: number, y: number, z: number) => string
  groundLayer: number
  mat: Materials
}

export const viewOf = (d: VoxelDesign, mat: Materials): View => ({
  w: d.width,
  h: d.height,
  d: d.depth,
  groundLayer: d.groundLayer,
  mat,
  at: (x, y, z) => (x >= 0 && y >= 0 && z >= 0 && x < d.width && y < d.height && z < d.depth ? d.palette[d.cells[(y * d.depth + z) * d.width + x]!]! : '')
})

/** A view of a grid being painted. */
export const gridView = (g: Grid, groundLayer: number, mat: Materials): View => ({ w: g.w, h: g.h, d: g.d, groundLayer, mat, at: (x, y, z) => g.get(x, y, z) })

/** Unset cells at or under the ground layer are the ground itself. */
export const isGround = (v: View, y: number, key: string) => key === '' && y <= v.groundLayer
/** Light goes through: air, unset above ground, and what the materials let through. */
export function transparent (v: View, x: number, y: number, z: number): boolean {
  const k = v.at(x, y, z)
  if (k === 'air') return true
  if (k === '') return y > v.groundLayer
  return v.mat.passes(k)
}
/** Nothing in the way of walking (air, or unset above the ground). */
export function open (v: View, x: number, y: number, z: number): boolean {
  if (y >= v.h) return true
  const k = v.at(x, y, z)
  return k === 'air' || (k === '' && y > v.groundLayer)
}
/** Something to stand on (any design block but walls and fences, or the ground). */
export function solidUnder (v: View, x: number, y: number, z: number): boolean {
  if (y < 0) return true
  const k = v.at(x, y, z)
  if (k === '') return y <= v.groundLayer
  return k !== 'air' && !v.mat.noStand?.(k)
}

// ------------------------------------------------------------------ light, spawning, walking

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
    for (let y = 0; y < v.h; y++) for (let z = 0; z < v.d; z++) for (let x = 0; x < v.w; x++) if (v.mat.lights.has(nameOf(v.at(x, y, z)))) push((y * v.d + z) * v.w + x, 15)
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

/** Cells where a mob could spawn: feet and head open, a design block underneath that mobs spawn on. Pure. */
export function spawnSurfaces (v: View): { x: number, y: number, z: number }[] {
  const out: { x: number, y: number, z: number }[] = []
  for (let y = 1; y < v.h; y++) {
    for (let z = 0; z < v.d; z++) {
      for (let x = 0; x < v.w; x++) {
        if (!open(v, x, y, z) || !open(v, x, y + 1, z)) continue
        const below = v.at(x, y - 1, z)
        if (below === '' || below === 'air' || v.mat.noSpawn(below)) continue
        out.push({ x, y, z })
      }
    }
  }
  return out
}

/**
 * Adds lights until every spawn surface (and every cell in `also`, such as the cells reachable on
 * foot) is lit: a host block (one of `hosts`) under or beside the dark cell becomes
 * `pick(x, y, z)`. `minLight`: the block light every such cell needs (1: just no spawns; higher: brighter).
 * Returns how many it added.
 */
export function lightUp (g: Grid, groundLayer: number, mat: Materials, hosts: ReadonlySet<string>, pick: (x: number, y: number, z: number) => string, also: { x: number, y: number, z: number }[] = [], minLight = 1): number {
  const v = gridView(g, groundLayer, mat)
  const light = lightLevels(v)
  let added = 0
  const idx = (x: number, y: number, z: number) => (y * g.d + z) * g.w + x
  for (const s of [...spawnSurfaces(v), ...also]) {
    if (light[idx(s.x, s.y, s.z)]! >= minLight) continue
    // the block underneath, else a host beside or two below, else the wall beside or the ceiling
    const near = [[0, -1, 0], [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1], [0, -2, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 2, 0], [0, -3, 0]] as const
    for (const [dx, dy, dz] of near) {
      const x = s.x + dx
      const y = s.y + dy
      const z = s.z + dz
      if (!hosts.has(nameOf(g.get(x, y, z)))) continue
      g.set(x, y, z, pick(x, y, z))
      lightLevels(v, [idx(x, y, z)], light)
      added++
      break
    }
  }
  return added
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

/** Not a floor: stairs and slabs (how a design shapes slopes, caps and domes) and glass (windows, skylights). */
export const NOT_FLOOR = /_stairs$|_slab$|glass/

/** A group of standing cells that can't be walked to: how many, one of them, the layers it spans. */
export interface UnreachableArea {
  size: number
  sample: { x: number, y: number, z: number }
  minY: number
  maxY: number
  /** The cells (index (y * depth + z) * width + x). */
  cells: number[]
}

/**
 * Groups of standing cells on the design that are not in `walk` (from `walkable`): feet and head
 * open, a design block under the feet that you can stand on (not the natural ground, not walls and
 * fences) and that is a floor (not `notFloor`, by default stairs, slabs and glass: a sloped roof,
 * a rib or a skylight is not a place to be; a flight you walk up is in `walk` anyway) and not
 * one the design calls `ornament` (the cone of a spire: its steps are not a place to be either). A group is the cells joined by 4-neighbour moves up or down at most one layer. Groups
 * smaller than `minSize` (default 6) don't count: the top of a merlon, a finial or a ledge a couple
 * of cells long is decoration, not a place to be. Largest first. Pure.
 */
export function unreachableAreas (v: View, walk: Set<number>, opts: { minSize?: number, notFloor?: RegExp, ornament?: (i: number) => boolean } = {}): UnreachableArea[] {
  const minSize = opts.minSize ?? 6
  const notFloor = opts.notFloor ?? NOT_FLOOR
  const ornament = opts.ornament ?? (() => false)
  const idx = (x: number, y: number, z: number) => (y * v.d + z) * v.w + x
  const stand = (x: number, y: number, z: number) => x >= 0 && z >= 0 && x < v.w && z < v.d && y > 0 && y < v.h &&
    open(v, x, y, z) && open(v, x, y + 1, z) && v.at(x, y - 1, z) !== '' && solidUnder(v, x, y - 1, z) && !notFloor.test(nameOf(v.at(x, y - 1, z))) && !ornament(idx(x, y - 1, z)) && !walk.has(idx(x, y, z))
  const seen = new Uint8Array(v.w * v.h * v.d)
  const out: UnreachableArea[] = []
  for (let y = 1; y < v.h; y++) {
    for (let z = 0; z < v.d; z++) {
      for (let x = 0; x < v.w; x++) {
        if (seen[idx(x, y, z)] || !stand(x, y, z)) continue
        const q: [number, number, number][] = [[x, y, z]]
        const cells: number[] = []
        seen[idx(x, y, z)] = 1
        let minY = y
        let maxY = y
        for (let i = 0; i < q.length; i++) {
          const [px, py, pz] = q[i]!
          minY = Math.min(minY, py); maxY = Math.max(maxY, py)
          cells.push(idx(px, py, pz))
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
            for (const dy of [0, 1, -1]) {
              const nx = px + dx
              const ny = py + dy
              const nz = pz + dz
              if (ny < 1 || ny >= v.h || nx < 0 || nz < 0 || nx >= v.w || nz >= v.d) continue
              const k = idx(nx, ny, nz)
              if (seen[k] || !stand(nx, ny, nz)) continue
              seen[k] = 1
              q.push([nx, ny, nz])
            }
          }
        }
        if (q.length >= minSize) out.push({ size: q.length, sample: { x, y, z }, minY, maxY, cells })
      }
    }
  }
  return out.sort((a, b) => b.size - a.size)
}

/** "3 areas you can stand on cannot be walked to: 312 cells at (30, 23, 20), ..." or '' when there are none. */
export function unreachableProblem (areas: UnreachableArea[]): string {
  if (!areas.length) return ''
  const list = areas.slice(0, 8).map(a => `${a.size} cells at (${a.sample.x}, ${a.sample.y}, ${a.sample.z})`).join(', ')
  return `${areas.length} areas you can stand on cannot be walked to: ${list}${areas.length > 8 ? ', ...' : ''}`
}

/** Design blocks with nothing holding them (6-neighbour, through other blocks) to the bottom layer or the ground. Pure. */
export function floatingBlocks (d: VoxelDesign, v: View): number {
  const held = heldCells(d, v)
  let floating = 0
  for (let i = 0; i < held.length; i++) if (d.cells[i]! >= 2 && !held[i]) floating++
  return floating
}

/** 1 for every design block held (6-neighbour, through other blocks) to the bottom layer or the ground. Pure. */
export function heldCells (d: VoxelDesign, v: View): Uint8Array {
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
  return held
}

/** Blocks a player walks through or over the top of (not head-high obstacles). */
export const SEE_THROUGH_WALK = /_stairs$|_slab$|_carpet$|^snow$/

/** Bottom-half stairs (the ones you walk up) with something solid in the 2 cells over them. Pure. */
export function stairsWithoutHeadRoom (d: VoxelDesign, v: View, seeThrough: RegExp = SEE_THROUGH_WALK): number {
  let n = 0
  const solid = (x: number, y: number, z: number) => { const k = v.at(x, y, z); return k !== '' && k !== 'air' && !seeThrough.test(nameOf(k)) }
  for (let y = 0; y < d.height - 2; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        const k = v.at(x, y, z)
        if (!/_stairs\[.*half=bottom/.test(k)) continue
        if (solid(x, y + 1, z) || solid(x, y + 2, z)) n++
      }
    }
  }
  return n
}

/**
 * 1 for every design block that can't be placed bottom-up: going up layer by layer, a block goes
 * in when the cell under it is a block already in (or the ground, or the bottom layer), or when a
 * block beside it in the same layer is in. Blocks that only hang from above or touch only
 * diagonally stay 1. Pure.
 */
export function hangingCells (d: VoxelDesign, v: View): Uint8Array {
  const { width: w, depth: dd, height: h } = d
  const placed = new Uint8Array(w * h * dd)
  const out = new Uint8Array(w * h * dd)
  const isBlock = (i: number) => d.cells[i]! >= 2
  for (let y = 0; y < h; y++) {
    const q: number[] = []
    for (let z = 0; z < dd; z++) {
      for (let x = 0; x < w; x++) {
        const i = (y * dd + z) * w + x
        if (!isBlock(i)) continue
        if (y === 0 || isGround(v, y - 1, v.at(x, y - 1, z)) || placed[i - w * dd]) { placed[i] = 1; q.push(i) }
      }
    }
    for (let k = 0; k < q.length; k++) {
      const i = q[k]!
      const x = i % w
      const z = ((i - x) / w) % dd
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nx = x + dx
        const nz = z + dz
        if (nx < 0 || nz < 0 || nx >= w || nz >= dd) continue
        const j = (y * dd + nz) * w + nx
        if (placed[j] || !isBlock(j)) continue
        placed[j] = 1
        q.push(j)
      }
    }
    for (let z = 0; z < dd; z++) for (let x = 0; x < w; x++) { const i = (y * dd + z) * w + x; if (isBlock(i) && !placed[i]) out[i] = 1 }
  }
  return out
}

/** How many design blocks can't be placed bottom-up (see `hangingCells`). Pure. */
export function hangingBlocks (d: VoxelDesign, v: View): number {
  let n = 0
  for (const c of hangingCells(d, v)) n += c
  return n
}

/** Light and walking facts shared by the validators: dark spawn surfaces, reachable cells and the dark ones among them. */
export function lightAndWalk (d: VoxelDesign, v: View, start: { x: number, y: number, z: number }): { light: Uint8Array, darkSurfaces: number, walk: Set<number>, darkWalkable: number } {
  const light = lightLevels(v)
  const at = (p: { x: number, y: number, z: number }) => (p.y * d.depth + p.z) * d.width + p.x
  const darkSurfaces = spawnSurfaces(v).filter(s => light[at(s)] === 0).length
  const walk = walkable(v, start)
  let darkWalkable = 0
  for (const i of walk) {
    const x = i % d.width
    const rest = (i - x) / d.width
    const z = rest % d.depth
    const y = (rest - z) / d.depth
    // only cells over the design count (the open ground round it is the world's)
    if (v.at(x, y - 1, z) === '') continue
    if (light[i] === 0) darkWalkable++
  }
  return { light, darkSurfaces, walk, darkWalkable }
}

// ------------------------------------------------------------------ counts and blueprint

/** Blocks by name (footing counted under its own name, not in the total), and totals. Pure. */
export function blockCounts (d: VoxelDesign, footing: string): { blocks: Record<string, number>, total: number, footing: number, air: number } {
  const per = new Map<number, number>()
  for (const v of d.cells) per.set(v, (per.get(v) ?? 0) + 1)
  const blocks: Record<string, number> = {}
  let total = 0
  let foot = 0
  let air = 0
  for (const [v, n] of per) {
    if (v === UNSET) continue
    if (v === AIR) { air += n; continue }
    const name = nameOf(d.palette[v]!)
    if (name === footing) foot += n
    else total += n
    blocks[name] = (blocks[name] ?? 0) + n
  }
  return { blocks: Object.fromEntries(Object.entries(blocks).sort((a, b) => b[1] - a[1])), total, footing: foot, air }
}

export interface BlueprintOptions {
  name: string
  description: string
  meta: Record<string, unknown>
  /** The footing role: its name in the palette, the block it places, the blocks already there that count. */
  footing: { role: string, default: string, accept: string }
  /** When a block goes in (default: every one as a plain block in its layer); attachments go in after the blocks they hang on. */
  kind?: (block: string) => Role['kind']
}

/**
 * A design as a Blueprint for the builder (facing south as drawn, site "here": it goes exactly
 * where it is told). Roles are the block names; the footing role takes natural ground already
 * there. Air cells must be clear. Pure.
 */
export function voxelBlueprint (d: VoxelDesign, o: BlueprintOptions): Blueprint {
  const roles: Record<string, Role> = {}
  const role = (block: string): Role => ({ default: block, kind: o.kind?.(block) ?? 'block', optional: false, material: false, wood: false, gather: true })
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
        if (!roles[p.role]) roles[p.role] = p.role === o.footing.role ? { ...role(o.footing.default), accept: o.footing.accept } : role(p.role)
        const cell: Cell = { x, y, z, role: p.role }
        if (p.state) cell.state = p.state
        cells.push(cell)
      }
    }
  }
  return { name: o.name, description: o.description, meta: { ...o.meta, groundLayer: d.groundLayer }, facing: 'south', site: 'here', roles, width: d.width, depth: d.depth, height: d.height, cells }
}

// ------------------------------------------------------------------ previews

/** Top view: the highest block of each column, north at the top. `step` 2 halves it. Pure. */
export function topView (d: VoxelDesign, glyph: (key: string) => string, step = 1): string {
  const lines: string[] = []
  for (let z = 0; z < d.depth; z += step) {
    let line = ''
    for (let x = 0; x < d.width; x += step) {
      let ch = ' '
      for (let y = d.height - 1; y >= 0; y--) {
        const k = d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!
        if (k && k !== 'air') { ch = glyph(k); break }
      }
      line += ch
    }
    lines.push(line.replace(/\s+$/, ''))
  }
  return lines.join('\n')
}

/** Front elevation from the south: the southernmost block of each x and height, top row first. Pure. */
export function frontView (d: VoxelDesign, glyph: (key: string) => string, step = 1): string {
  const lines: string[] = []
  for (let y = d.height - 1; y >= d.groundLayer; y -= step) {
    let line = ''
    for (let x = 0; x < d.width; x += step) {
      let ch = ' '
      for (let z = d.depth - 1; z >= 0; z--) {
        const k = d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!
        if (k && k !== 'air') { ch = glyph(k); break }
      }
      line += ch
    }
    lines.push(line.replace(/\s+$/, ''))
  }
  while (lines.length && !lines[0]) lines.shift()
  return lines.join('\n')
}
