// "Can't get from here to there", pure: a local movement planner over a small voxel window around
// the bot (test/local-plan.test.ts). localMove.ts builds the window from the world and runs the plan.
//
// Every movement failure used to get its own special case: climbing out of a pit, a flooded shaft
// with water above the lid, a tree top inside spawn protection, powder snow, a frozen lake, a
// sprint escape that failed, the pathfinder's 3 block drop limit. They are all one problem: the
// pathfinder (long distance, a fixed move set) found no way, and a player would have dug, pillared,
// swum, dropped or bridged a few blocks. This is that player: A* over (cell, blocks left, air left,
// damage taken) with the moves below, costs in game ticks.
//
// Moves (cost in ticks, 20 per second):
//   walk / swim    one block across (8 directions; diagonals never cut a corner): 4.6 on land, 8 in water
//   up             step or jump up one block (from the ground, a ladder, or the water surface onto a ledge): 8
//   gap            sprint-jump a gap of 1 to 3 blocks (4 blocks needs sprinting): 3.6 per block + 4 + 6 per gap block
//   drop           walk off an edge and fall N blocks: 4.6 + 5 sqrt(N) + 20 per point of damage
//                  (vanilla: ceil((N - 3) x landing multiplier), none into water or onto slime, a fifth
//                  onto hay or honey, half onto a bed); never into or beside lava, powder snow, fire,
//                  magma, cactus, berry bushes or cobwebs; the total damage leaves the health margin
//   swimUp/Down    5 a block, uses air while the head is under water
//   climbUp/Down   ladders, vines, scaffolding: 8.5 up, 6.7 down
//   pillar         jump and place a block underneath (dry feet on solid ground, a block in the inventory): 12
//   bridge         place a block under the next cell, then walk onto it: 4.6 + 10
//   step           afloat at the surface: place a block into the water cell beside it and climb onto
//                  it (out of the water up a bank two blocks above the surface): 12 + 8
//   digDown        dig the block underfoot and fall
//   breathe        wait at the surface for air: 20
// Any move may first dig the cells in its way: dig time from the block's hardness and the best tool
// carried (from the world snapshot), x5 with the head under water, x5 off the ground (vanilla), plus
// 4. Never a cell that is unbreakable, protected, refused before or no-break, slower than the dig
// cap, or next to lava; a dug cell next to water floods. Getting out of a box (boxedVerdict,
// boxed_in) lifts the cap: anything but the unbreakable blocks (UNBREAKABLE) breaks by hand, slowly. Air: 300 ticks, -1 a tick with the head
// under water, +4 a tick out of it; past 0 drowning costs a point of damage every 10 ticks, within
// the health margin like fall damage (none at all with allowDamage off).

import { landingMultiplier, SAFE_FALL } from './descendPlan.ts'

export interface V { x: number, y: number, z: number }

/** What a cell is. 'hazard' is a block the body can be in but must not (powder snow, fire, a cobweb, a berry bush). */
export type LKind = 'air' | 'solid' | 'water' | 'lava' | 'climb' | 'hazard' | 'unknown'

export interface LCell {
  kind: LKind
  /** Block name: landing multipliers, hazard floors (magma, cactus), tree blocks, falling blocks, ice. */
  name?: string
  /** Time to break it in ms with the best tool carried, standing dry on the ground. Missing or Infinity: never. */
  digMs?: number
  /** Breaking it is refused or forbidden: protected area, spawn protection, refused before, no-break block. */
  noBreak?: boolean
  /** Placing a block here is refused (protected area, spawn protection). */
  noPlace?: boolean
}

export interface LocalWorld {
  /** Lowest corner of the window. */
  origin: V
  size: V
  /** The cell at absolute coordinates (inside the window). Read once per cell. */
  cell (x: number, y: number, z: number): LCell
  /** Nothing solid above the window top in this column (default true). */
  skyAbove? (x: number, z: number): boolean
}

export type LocalGoal =
  /** Stand within `range` blocks (straight line between block centres, 0 = that cell). */
  | { kind: 'cell', at: V, range?: number }
  | { kind: 'cells', cells: readonly V[] }
  /** Stand dry on ground with open sky above and room to walk off. */
  | { kind: 'sky' }
  /** Stand dry on natural ground with room to walk off: out of water and hazards. */
  | { kind: 'dry' }
  /** As dry, and not on leaves or a log (down from a tree top or a perch). */
  | { kind: 'ground' }
  /** Get within `within` of a target that may be outside the window (partial plans head for it). */
  | { kind: 'toward', at: V, within: number }
  /** Get the head into air, out of the water (drowning: the air reflex), with the air it has. */
  | { kind: 'breath' }

export interface LocalOptions {
  canDig: boolean
  /** Placeable blocks carried (counted down by pillar and bridge). */
  blocks: number
  /** Air in ticks (0-300). */
  air: number
  health: number
  /** Health the plan must leave. */
  healthMargin: number
  /** Falls that hurt at all (within the margin). */
  allowDamage: boolean
  /** Food for sprinting (4 block gap jumps). */
  canSprint: boolean
  /** Longest dig allowed, ms. */
  digCapMs: number
  /** Aqua affinity: no dig penalty with the head under water. */
  aquaAffinity?: boolean
  maxNodes: number
  /**
   * Plan as if nothing were protected (noBreak and noPlace ignored): only to tell whether the
   * rules are what keeps it in (boxedVerdict), never to run.
   */
  ignoreRules?: boolean
  /** Time budget, ms (needs `now`). */
  maxMs?: number
  now? (): number
}

export type MoveKind = 'walk' | 'swim' | 'up' | 'gap' | 'drop' | 'swimUp' | 'swimDown' | 'climbUp' | 'climbDown' | 'pillar' | 'bridge' | 'step' | 'digDown' | 'breathe'

export interface LStep {
  move: MoveKind
  from: V
  to: V
  /** Cells to break first, in order. */
  dig: V[]
  /** Cell to place a block in (bridge: under `to`; pillar: `from`; step: the water cell under `to`). */
  place?: V
  /** Fall damage of this step. */
  damage: number
  /** Ticks. */
  cost: number
}

export interface LocalPlan {
  /** A plan to the goal, or (complete false) one that gets closer. */
  ok: boolean
  complete: boolean
  steps: LStep[]
  cost: number
  damage: number
  nodes: number
  why: string
}

// ---------------------------------------------------------------- constants

export const AIR_MAX = 300
const AIR_REFILL = 4
const WALK = 4.6
const SPRINT = 3.6
const SWIM = 8
const SWIM_V = 5
const CLIMB_UP = 8.5
const CLIMB_DOWN = 6.7
const JUMP_UP = 8
const PILLAR = 12
const BRIDGE = 10
const DIG_OVERHEAD = 4
const DAMAGE_COST = 20
const GAP_RISK = 6
const LAVA_NEAR = 20
const BREATHE = 20
/** Ticks per point of drowning damage once the air is gone. */
const DROWN_TICKS = 10

const K_AIR = 0
const K_SOLID = 1
const K_WATER = 2
const K_LAVA = 3
const K_CLIMB = 4
const K_HAZARD = 5
const K_UNKNOWN = 6
const KIND_CODE: Record<LKind, number> = { air: K_AIR, solid: K_SOLID, water: K_WATER, lava: K_LAVA, climb: K_CLIMB, hazard: K_HAZARD, unknown: K_UNKNOWN }

const F_NOBREAK = 1
const F_NOPLACE = 2
const F_TALL = 4
const F_HAZFLOOR = 8
const F_TREE = 16
const F_FALLS = 32
const F_MELTS = 64
const F_SEETHROUGH = 128

const HAZARD_FLOOR = /^(magma_block|cactus|campfire|soul_campfire|pointed_dripstone)$/
const TALL = /(_fence|_wall|_fence_gate)$/
const TREE = /(_leaves|_log|_wood|_stem|_hyphae)$/
const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|.*_concrete_powder)$/
const SEE_THROUGH = /(_leaves|glass|_pane)$/
/**
 * Blocks no survival player breaks with any tool (vanilla hardness -1): never dug, not even to get
 * out of a box. Everything else breaks by hand, slowly (stone 7.5 s, obsidian 250 s).
 */
export const UNBREAKABLE = /^(bedrock|barrier|end_portal_frame|end_portal|end_gateway|nether_portal|reinforced_deepslate|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|light|moving_piston)$/
/** The dig cap that lets anything breakable be dug (getting out of a box). */
export const ESCAPE_DIG_CAP_MS = Infinity

/** Vanilla fall damage of `blocks` onto `name` (water: pass 0 blocks or call with water=true). */
export function fallHurt (blocks: number, name?: string, water = false): number {
  if (water || blocks <= SAFE_FALL) return 0
  return Math.max(0, Math.ceil((blocks - SAFE_FALL) * landingMultiplier(name)))
}

const fallTicks = (n: number) => 5 * Math.sqrt(Math.max(1, n))
const SIDES: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const DIRS: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

// ---------------------------------------------------------------- the snapshot

/** The window read into flat arrays. */
export class Grid {
  readonly ox: number
  readonly oy: number
  readonly oz: number
  readonly sx: number
  readonly sy: number
  readonly sz: number
  readonly kind: Uint8Array
  readonly flags: Uint8Array
  /** Dig time in ticks (Infinity: never). */
  readonly dig: Float64Array
  readonly names: (string | undefined)[]
  private readonly skyCol: Int8Array
  private readonly skyAbove?: (x: number, z: number) => boolean

  constructor (w: LocalWorld) {
    this.ox = w.origin.x; this.oy = w.origin.y; this.oz = w.origin.z
    this.sx = w.size.x; this.sy = w.size.y; this.sz = w.size.z
    const n = this.sx * this.sy * this.sz
    this.kind = new Uint8Array(n)
    this.flags = new Uint8Array(n)
    this.dig = new Float64Array(n)
    this.names = new Array(n)
    this.skyCol = new Int8Array(this.sx * this.sz).fill(-1)
    this.skyAbove = w.skyAbove
    for (let y = 0; y < this.sy; y++) {
      for (let z = 0; z < this.sz; z++) {
        for (let x = 0; x < this.sx; x++) {
          const i = x + this.sx * (z + this.sz * y)
          const c = w.cell(x + this.ox, y + this.oy, z + this.oz)
          this.kind[i] = KIND_CODE[c.kind] ?? K_UNKNOWN
          this.names[i] = c.name
          const nm = c.name ?? ''
          this.dig[i] = c.digMs !== undefined && Number.isFinite(c.digMs) && c.digMs >= 0 && !UNBREAKABLE.test(nm) ? c.digMs / 50 : Infinity
          let f = 0
          if (c.noBreak) f |= F_NOBREAK
          if (c.noPlace) f |= F_NOPLACE
          if (TALL.test(nm)) f |= F_TALL
          if (HAZARD_FLOOR.test(nm)) f |= F_HAZFLOOR
          if (TREE.test(nm)) f |= F_TREE
          if (FALLS.test(nm)) f |= F_FALLS
          if (nm === 'ice') f |= F_MELTS
          if (SEE_THROUGH.test(nm)) f |= F_SEETHROUGH
          this.flags[i] = f
        }
      }
    }
  }

  /** Index of absolute coordinates, -1 outside. */
  idx (x: number, y: number, z: number): number {
    const lx = x - this.ox; const ly = y - this.oy; const lz = z - this.oz
    if (lx < 0 || ly < 0 || lz < 0 || lx >= this.sx || ly >= this.sy || lz >= this.sz) return -1
    return lx + this.sx * (lz + this.sz * ly)
  }

  k (x: number, y: number, z: number): number {
    const i = this.idx(x, y, z)
    return i < 0 ? K_UNKNOWN : this.kind[i]!
  }

  f (x: number, y: number, z: number): number {
    const i = this.idx(x, y, z)
    return i < 0 ? 0 : this.flags[i]!
  }

  name (x: number, y: number, z: number): string | undefined {
    const i = this.idx(x, y, z)
    return i < 0 ? undefined : this.names[i]
  }

  /** The body fits without digging: air, water or a ladder. */
  passable (x: number, y: number, z: number): boolean {
    const k = this.k(x, y, z)
    return k === K_AIR || k === K_WATER || k === K_CLIMB
  }

  /** Solid ground to stand on: not a hazard (magma, cactus). */
  floor (x: number, y: number, z: number): boolean {
    return this.k(x, y, z) === K_SOLID && !(this.f(x, y, z) & F_HAZFLOOR)
  }

  isWater (x: number, y: number, z: number): boolean { return this.k(x, y, z) === K_WATER }

  lavaBeside (x: number, y: number, z: number): boolean {
    if (this.k(x, y + 1, z) === K_LAVA) return true
    for (const [dx, dz] of SIDES) if (this.k(x + dx, y, z + dz) === K_LAVA) return true
    return false
  }

  /** Lava or a hazard beside the feet or head (lava runs, cactus pricks). */
  hazardBeside (x: number, y: number, z: number): boolean {
    for (const [dx, dz] of SIDES) {
      for (let h = 0; h <= 1; h++) {
        const k = this.k(x + dx, y + h, z + dz)
        if (k === K_LAVA || k === K_HAZARD || (this.f(x + dx, y + h, z + dz) & F_HAZFLOOR)) return true
      }
    }
    return false
  }

  /** Lava or a block that hurts to touch (cactus, magma) beside the feet or head; hazards to be in (powder snow) don't count. */
  hurtsBeside (x: number, y: number, z: number): boolean {
    for (const [dx, dz] of SIDES) {
      for (let h = 0; h <= 1; h++) {
        if (this.k(x + dx, y + h, z + dz) === K_LAVA || (this.f(x + dx, y + h, z + dz) & F_HAZFLOOR)) return true
      }
    }
    return false
  }

  /** Water would run into this cell once broken (water above or beside), or it is ice that melts. */
  floods (x: number, y: number, z: number): boolean {
    if ((this.f(x, y, z) & F_MELTS) && this.k(x, y - 1, z) !== K_AIR) return true
    if (this.k(x, y + 1, z) === K_WATER) return true
    for (const [dx, dz] of SIDES) if (this.k(x + dx, y, z + dz) === K_WATER) return true
    return false
  }

  /** Water in this body cell, now or once dug. */
  wet (x: number, y: number, z: number): boolean {
    const k = this.k(x, y, z)
    if (k === K_WATER) return true
    return (k === K_SOLID || k === K_HAZARD) && this.floods(x, y, z)
  }

  /** Nothing solid (leaves and glass aside) above y in this column, to the window top and beyond. */
  openSky (x: number, y: number, z: number): boolean {
    const lx = x - this.ox; const lz = z - this.oz
    if (lx < 0 || lz < 0 || lx >= this.sx || lz >= this.sz) return false
    const ci = lx + this.sx * lz
    // cache the lowest y above which the column is open (relative), per column
    let top = this.skyCol[ci]!
    if (top === -1) {
      top = 0
      for (let ly = this.sy - 1; ly >= 0; ly--) {
        const i = lx + this.sx * (lz + this.sz * ly)
        const k = this.kind[i]!
        if ((k === K_SOLID && !(this.flags[i]! & F_SEETHROUGH)) || k === K_UNKNOWN || k === K_LAVA) { top = ly + 1; break }
      }
      if (this.skyAbove && !this.skyAbove(x, z)) top = this.sy
      this.skyCol[ci] = Math.min(127, top)
    }
    return y - this.oy + 2 >= top
  }
}

// ---------------------------------------------------------------- the search

interface Label {
  x: number
  y: number
  z: number
  g: number
  f: number
  blocks: number
  air: number
  dmg: number
  /** Standing on a block it placed (pillar, bridge): the grid still says air there. */
  placed: boolean
  /**
   * Still in the hazard at its feet or head (powder snow, a cobweb): only ever the start. Every
   * other label in a hazard cell got there by digging its feet and head cells (walk, up, pillar
   * and the clearing digDown all clear them; drops and gaps never land in one), so they are air.
   */
  inHaz: boolean
  parent: number
  step: LStep | null
}

class Heap {
  private readonly a: number[] = []
  private readonly key: (i: number) => number
  constructor (key: (i: number) => number) { this.key = key }
  get size () { return this.a.length }
  push (v: number) {
    const a = this.a
    a.push(v)
    let i = a.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (this.less(a[i]!, a[p]!)) { [a[i], a[p]] = [a[p]!, a[i]!]; i = p } else break
    }
  }
  pop (): number {
    const a = this.a
    const top = a[0]!
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1; const r = l + 1
        let m = i
        if (l < a.length && this.less(a[l]!, a[m]!)) m = l
        if (r < a.length && this.less(a[r]!, a[m]!)) m = r
        if (m === i) break
        ;[a[i], a[m]] = [a[m]!, a[i]!]
        i = m
      }
    }
    return top
  }
  // ties: the label made first (deterministic)
  private less (i: number, j: number) { const d = this.key(i) - this.key(j); return d < 0 || (d === 0 && i < j) }
}

const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

/**
 * Plans from `start` (the feet cell) to `goal` in the window. Deterministic for a node budget; the
 * time budget (maxMs with now) can cut it short. When the goal is out of reach it returns the plan
 * to the reachable cell closest to it (complete false) when that gets anywhere. Pure.
 */
export function planLocal (world: LocalWorld | Grid, start: V, goal: LocalGoal, o: LocalOptions): LocalPlan {
  const g = world instanceof Grid ? world : new Grid(world)
  const maxDamage = o.allowDamage ? Math.max(0, o.health - o.healthMargin) : 0
  const startAt = o.now?.()
  const labels: Label[] = []
  const fronts = new Map<number, number[]>()
  const heap = new Heap(i => labels[i]!.f)
  const goalCells = goal.kind === 'cells' ? new Set(goal.cells.map(c => `${c.x},${c.y},${c.z}`)) : null
  const target = goal.kind === 'cell' || goal.kind === 'toward' ? goal.at : null
  const range = goal.kind === 'cell' ? (goal.range ?? 0) : goal.kind === 'toward' ? goal.within : 0

  const h = (x: number, y: number, z: number): number => {
    if (target) {
      const dy = target.y - y
      return WALK * Math.hypot(target.x - x, target.z - z) * 0.9 + (dy > 0 ? SWIM_V * dy : 0) - WALK * range
    }
    if (goalCells) {
      let best = Infinity
      for (const c of goal.kind === 'cells' ? goal.cells : []) best = Math.min(best, WALK * 0.9 * Math.hypot(c.x - x, c.z - z) + Math.max(0, c.y - y) * SWIM_V)
      return best === Infinity ? 0 : best
    }
    return 0
  }

  /** Standing dry on natural ground with room to walk off: at least two sides to walk or step down onto. */
  const roomy = (x: number, y: number, z: number): boolean => {
    let n = 0
    for (const [dx, dz] of SIDES) {
      const nx = x + dx; const nz = z + dz
      if (g.k(nx, y, nz) !== K_AIR || g.k(nx, y + 1, nz) !== K_AIR) continue
      if (g.floor(nx, y - 1, nz) || (g.k(nx, y - 1, nz) === K_AIR && g.floor(nx, y - 2, nz))) n++
    }
    return n >= 2
  }
  /** The kind of a body cell of `l` (feet or head) as it is once there: a hazard it dug is air. */
  const bodyK = (l: Label, dy: 0 | 1): number => {
    const k = g.k(l.x, l.y + dy, l.z)
    return k === K_HAZARD && !l.inHaz ? K_AIR : k
  }
  // powder snow, a cobweb or a berry bush beside the stand is harmless (only inside one hurts or
  // traps); lava and cactus beside it are not: a powder snow field has dry ground between patches
  const dryStand = (l: Label): boolean => {
    const { x, y, z } = l
    if (bodyK(l, 0) !== K_AIR || bodyK(l, 1) !== K_AIR) return false
    if (!(g.floor(x, y - 1, z) || l.placed) || g.hurtsBeside(x, y, z)) return false
    return roomy(x, y, z)
  }
  // A plan never ends where the rules (protected ground: no digging, no placing) would keep it
  // in: a drop into a 1x1 hole or a pit inside spawn protection is a cage (boxedByRules). Memo per cell.
  const cageMemo = new Map<number, boolean>()
  const caged = (l: Label): boolean => {
    const i = g.idx(l.x, l.y, l.z)
    let v = cageMemo.get(i)
    if (v === undefined) { v = boxedByRules(g, l, { canDig: o.canDig, blocks: l.blocks, digCapMs: o.digCapMs }); cageMemo.set(i, v) }
    return v
  }
  const atGoal = (l: Label): boolean => {
    switch (goal.kind) {
      case 'cell': case 'toward': return dist(l, goal.at) <= range + 1e-9 && !g.wet(l.x, l.y + 1, l.z) && (o.ignoreRules || l.parent < 0 || !caged(l))
      case 'cells': return goalCells!.has(`${l.x},${l.y},${l.z}`) && (o.ignoreRules || l.parent < 0 || !caged(l))
      case 'sky': return dryStand(l) && g.openSky(l.x, l.y, l.z)
      case 'dry': return dryStand(l)
      case 'ground': return dryStand(l) && !(g.f(l.x, l.y - 1, l.z) & F_TREE)
      case 'breath': {
        // the head out of water: an air cell, or one it dug to get there (the body is in it) that water won't run into
        // (a dug cell counts only with air right above it: the grid doesn't know that water from
        // above fills a hole dug down under it, so digging down out of a flooded shaft looked dry)
        const k = g.k(l.x, l.y + 1, l.z)
        if (g.wet(l.x, l.y + 1, l.z)) return false
        return k === K_AIR || k === K_CLIMB || (k === K_SOLID && g.k(l.x, l.y + 2, l.z) === K_AIR)
      }
    }
  }
  /** Lower is closer, for partial plans; null: no partial plans for this goal. */
  const progress = (l: Label): number | null => {
    if (target) return dist(l, target)
    if (goalCells) return h(l.x, l.y, l.z)
    if (goal.kind === 'sky') return -l.y
    return null
  }

  // standing on a placed block is worth something too (in water it is the difference between afloat and on the ground)
  // out of a hazard beats still in it (the start cell, cleared where it stands)
  const dominated = (pi: number, b: number, air: number, dmg: number, gc: number, placed: boolean, inHaz: boolean): boolean => {
    const list = fronts.get(pi)
    if (!list) return false
    for (const j of list) {
      const m = labels[j]!
      if (m.g <= gc && m.blocks >= b && m.air >= air - 1 && m.dmg <= dmg && (m.placed || !placed) && (!m.inHaz || inHaz)) return true
    }
    return false
  }
  const add = (from: number, x: number, y: number, z: number, gc: number, blocks: number, air: number, dmg: number, placed: boolean, step: LStep | null, inHaz = false) => {
    const pi = g.idx(x, y, z)
    if (pi < 0) return
    if (dominated(pi, blocks, air, dmg, gc, placed, inHaz)) return
    const id = labels.length
    labels.push({ x, y, z, g: gc, f: gc + h(x, y, z), blocks, air, dmg, placed, inHaz, parent: from, step })
    let list = fronts.get(pi)
    if (!list) { list = []; fronts.set(pi, list) }
    // drop what the new label dominates, keep the front small
    const keep = list.filter(j => { const m = labels[j]!; return !(gc <= m.g && blocks >= m.blocks && air >= m.air && dmg <= m.dmg && (placed || !m.placed) && (!inHaz || m.inHaz)) })
    keep.push(id)
    if (keep.length > 8) keep.splice(0, keep.length - 8)
    fronts.set(pi, keep)
    heap.push(id)
  }

  const sx = start.x; const sy = start.y; const sz = start.z
  add(-1, sx, sy, sz, 0, Math.max(0, Math.floor(o.blocks)), Math.max(0, Math.min(AIR_MAX, o.air)), 0, false, null, g.k(sx, sy, sz) === K_HAZARD || g.k(sx, sy + 1, sz) === K_HAZARD)
  const startLabel = labels[0]
  if (!startLabel) return { ok: false, complete: false, steps: [], cost: 0, damage: 0, nodes: 0, why: 'the bot is outside the window' }

  let nodes = 0
  let best: Label | null = null
  let bestP = progress(startLabel) ?? Infinity
  const startP = bestP
  let found: Label | null = null
  let cut = ''
  const closed = new Set<number>()

  while (heap.size) {
    const id = heap.pop()
    const l = labels[id]!
    if (closed.has(id)) continue
    closed.add(id)
    if (atGoal(l)) { found = l; break }
    if (++nodes > o.maxNodes) { cut = `gave up after ${o.maxNodes} nodes`; break }
    if (o.maxMs !== undefined && o.now && (nodes & 255) === 0 && o.now() - startAt! > o.maxMs) { cut = `gave up after ${o.maxMs} ms`; break }
    const p = progress(l)
    if (p !== null && p < bestP - 1e-9 && !g.wet(l.x, l.y + 1, l.z) && !l.inHaz && (o.ignoreRules || !caged(l))) { bestP = p; best = l }
    expand(l, id)
  }

  const path = (end: Label): LStep[] => {
    const steps: LStep[] = []
    for (let c: Label | undefined = end; c && c.step; c = labels[c.parent]) steps.unshift(c.step)
    return steps
  }
  if (found) {
    const steps = path(found)
    return { ok: true, complete: true, steps, cost: found.g, damage: found.dmg, nodes, why: steps.length ? `${steps.length} steps` : 'already there' }
  }
  const why = cut || 'no way within the window'
  // a partial plan only when it gets a couple of blocks closer
  if (best && startP - bestP >= 2) {
    const steps = path(best)
    return { ok: true, complete: false, steps, cost: best.g, damage: best.dmg, nodes, why: `${why}; closer by ${Math.round(startP - bestP)}` }
  }
  return { ok: false, complete: false, steps: [], cost: 0, damage: 0, nodes, why }

  // ------------------------------------------------------------ moves

  function expand (l: Label, lid: number): void {
    const { x, y, z } = l
    const feetK = bodyK(l, 0)
    const inWater = feetK === K_WATER || (feetK !== K_AIR && feetK !== K_CLIMB && feetK !== K_HAZARD && g.wet(x, y, z))
    const headWet = g.wet(x, y + 1, z)
    const onClimb = feetK === K_CLIMB
    // no jumping or pillaring in powder snow or a cobweb: across (digging ahead) or clear it first
    const inHazard = l.inHaz
    const onGround = g.floor(x, y - 1, z) || l.placed
    const canJump = !inHazard && (onGround || onClimb || (inWater && !headWet))
    const slow = inHazard ? 4 : 1
    // dig time multipliers where it stands (vanilla): the head under water, and not standing on
    // anything (afloat); standing on the bottom in water counts as on the ground
    const digMul = (headWet && !o.aquaAffinity ? 5 : 1) * (onGround ? 1 : 5)

    /** Ticks to clear a body cell (0 when free), Infinity when it can't. */
    const clear = (cx: number, cy: number, cz: number, list: V[]): number => {
      const i = g.idx(cx, cy, cz)
      if (i < 0) return Infinity
      const k = g.kind[i]!
      if (k === K_AIR || k === K_WATER || k === K_CLIMB) return 0
      if (k !== K_SOLID && k !== K_HAZARD) return Infinity
      if (!o.canDig && k === K_SOLID) return Infinity
      if ((g.flags[i]! & F_NOBREAK) && !o.ignoreRules) return Infinity
      const t = g.dig[i]!
      if (!Number.isFinite(t) || t * 50 > o.digCapMs) return Infinity
      if (g.lavaBeside(cx, cy, cz)) return Infinity
      list.push({ x: cx, y: cy, z: cz })
      // a falling block above comes down into the hole: about twice the work
      const falls = g.f(cx, cy + 1, cz) & F_FALLS ? 2 : 1
      return (t * digMul + DIG_OVERHEAD) * falls
    }

    const push = (move: MoveKind, to: V, ticks: number, extra: { dig?: V[], digTicks?: number, place?: V, damage?: number, blocks?: number, placed?: boolean, toWet?: boolean } = {}) => {
      // air: the digging all where it starts, then half the move there and half where it ends;
      // out of air, drowning hurts (vanilla: 2 every second), counted like fall damage
      const dt = Math.max(0, Math.min(ticks, extra.digTicks ?? 0))
      const half = (ticks - dt) / 2
      let drown = 0
      let air = headWet ? l.air - dt - half : Math.min(AIR_MAX, l.air + AIR_REFILL * (dt + half))
      if (air < 0) { drown += -air / DROWN_TICKS; air = 0 }
      const dstWet = extra.toWet ?? g.wet(to.x, to.y + 1, to.z)
      air = dstWet ? air - half : Math.min(AIR_MAX, air + AIR_REFILL * half)
      if (air < 0) { drown += -air / DROWN_TICKS; air = 0 }
      const damage = (extra.damage ?? 0) + drown
      const dmg = l.dmg + damage
      if (dmg > maxDamage + 1e-9) return
      let cost = ticks + damage * DAMAGE_COST
      if (g.lavaBeside(to.x, to.y, to.z) || g.k(to.x, to.y - 1, to.z) === K_LAVA) cost += LAVA_NEAR
      if (air < 60) cost += (60 - air) * 0.5 // keep some air in hand
      const step: LStep = { move, from: { x, y, z }, to, dig: extra.dig ?? [], damage, cost: ticks }
      if (extra.place) step.place = extra.place
      add(lid, to.x, to.y, to.z, l.g + cost, l.blocks - (extra.blocks ?? 0), air, dmg, extra.placed ?? false, step)
    }

    /** Where a fall down column cx/cz from feet height `from` (the first free cell at `top`) lands: feet cell and fall, or null. */
    const land = (cx: number, cz: number, top: number, from: number): { y: number, fall: number, damage: number, wet: boolean } | null => {
      for (let yy = top; yy >= g.oy; yy--) {
        const k = g.k(cx, yy, cz)
        if (k === K_AIR) continue
        if (k === K_WATER || k === K_CLIMB) {
          // falling into water stops the fall; a ladder catches it
          return { y: yy, fall: from - yy, damage: 0, wet: k === K_WATER }
        }
        if (k !== K_SOLID || (g.f(cx, yy, cz) & F_HAZFLOOR)) return null
        const fall = from - (yy + 1)
        return { y: yy + 1, fall, damage: fallHurt(fall, g.name(cx, yy, cz)), wet: false }
      }
      return null
    }

    // ---- across: walk, swim, drop off an edge, bridge
    for (const [dx, dz] of DIRS) {
      const nx = x + dx; const nz = z + dz
      const diag = dx !== 0 && dz !== 0
      const dig: V[] = []
      let t = 0
      if (diag) {
        // no corner cutting, no digging
        if (!g.passable(nx, y, nz) || !g.passable(nx, y + 1, nz)) continue
        if (!g.passable(x + dx, y, z) || !g.passable(x + dx, y + 1, z) || !g.passable(x, y, z + dz) || !g.passable(x, y + 1, z + dz)) continue
      } else {
        t += clear(nx, y, nz, dig)
        t += clear(nx, y + 1, nz, dig)
        if (!Number.isFinite(t)) continue
      }
      const nk = g.k(nx, y, nz)
      const wetTo = g.wet(nx, y, nz)
      const supported = nk === K_WATER || nk === K_CLIMB || wetTo || g.floor(nx, y - 1, nz)
      if (g.f(nx, y - 1, nz) & F_HAZFLOOR) continue
      const base = (inWater || wetTo ? SWIM : WALK) * (diag ? Math.SQRT2 : 1) * slow
      if (supported) {
        push(inWater || wetTo ? 'swim' : 'walk', { x: nx, y, z: nz }, base + t, { dig, digTicks: t })
        continue
      }
      if (diag) continue
      // off the edge
      const below = g.k(nx, y - 1, nz)
      if (below === K_AIR) {
        const lnd = land(nx, nz, y - 1, y)
        if (lnd && !g.hazardBeside(nx, lnd.y, nz)) push('drop', { x: nx, y: lnd.y, z: nz }, base + t + fallTicks(lnd.fall), { dig, digTicks: t, damage: lnd.damage })
      }
      // or a block under the next cell first
      if (l.blocks > 0 && onGround && !inWater && !inHazard && (below === K_AIR || below === K_WATER) && (o.ignoreRules || !(g.f(nx, y - 1, nz) & F_NOPLACE))) {
        push('bridge', { x: nx, y, z: nz }, WALK + BRIDGE + t, { dig, digTicks: t, place: { x: nx, y: y - 1, z: nz }, blocks: 1, placed: true })
      }
    }

    // ---- step up onto the next block
    if (canJump) {
      const over: V[] = []
      const tOver = clear(x, y + 2, z, over)
      if (Number.isFinite(tOver)) {
        for (const [dx, dz] of SIDES) {
          const nx = x + dx; const nz = z + dz
          const fl = g.k(nx, y, nz)
          const climbTo = g.k(nx, y + 1, nz) === K_CLIMB || g.isWater(nx, y + 1, nz)
          if (!climbTo && (fl !== K_SOLID || (g.f(nx, y, nz) & (F_TALL | F_HAZFLOOR)))) continue
          const dig = [...over]
          const t = tOver + clear(nx, y + 1, nz, dig) + clear(nx, y + 2, nz, dig)
          if (!Number.isFinite(t)) continue
          push('up', { x: nx, y: y + 1, z: nz }, JUMP_UP + (inWater ? 2 : 0) + t, { dig, digTicks: t })
        }
      }
    }

    // ---- sprint-jump a gap
    if (onGround && !inWater && !inHazard && g.k(x, y + 2, z) === K_AIR) {
      for (const [dx, dz] of SIDES) {
        if (g.floor(x + dx, y - 1, z + dz)) continue // nothing to jump: walk
        for (let d = 2; d <= (o.canSprint ? 4 : 3); d++) {
          const ix = x + dx * (d - 1); const iz = z + dz * (d - 1)
          if (g.k(ix, y, iz) !== K_AIR || g.k(ix, y + 1, iz) !== K_AIR || g.k(ix, y + 2, iz) !== K_AIR) break
          const nx = x + dx * d; const nz = z + dz * d
          if (g.k(nx, y, nz) !== K_AIR || g.k(nx, y + 1, nz) !== K_AIR) break
          if (!g.floor(nx, y - 1, nz) || g.hazardBeside(nx, y, nz)) continue
          push('gap', { x: nx, y, z: nz }, d * SPRINT + 4 + GAP_RISK * (d - 1))
          break
        }
      }
    }

    // ---- up: swim, climb, pillar
    if (inWater || onClimb) {
      const dig: V[] = []
      const t = clear(x, y + 2, z, dig)
      const k1 = g.k(x, y + 1, z)
      if (Number.isFinite(t) && (k1 === K_WATER || k1 === K_CLIMB || g.wet(x, y + 1, z))) {
        push(onClimb ? 'climbUp' : 'swimUp', { x, y: y + 1, z }, (onClimb ? CLIMB_UP : SWIM_V) + t, { dig, digTicks: t })
      }
    }
    // pillar: in water too (swim up a block and place one under the feet: raising the floor of a
    // flooded shaft keeps it standing, so digging the lid is 5 times faster than afloat)
    // (in water only below the surface: at the top it can't swim a whole block up into the air)
    if (l.blocks > 0 && onGround && !inHazard && (feetK === K_AIR || (feetK === K_WATER && g.k(x, y + 2, z) === K_WATER)) && (o.ignoreRules || !(g.f(x, y, z) & F_NOPLACE))) {
      const dig: V[] = []
      const t = clear(x, y + 2, z, dig)
      if (Number.isFinite(t)) push('pillar', { x, y: y + 1, z }, PILLAR + (feetK === K_WATER ? 4 : 0) + t, { dig, digTicks: t, place: { x, y, z }, blocks: 1, placed: true })
    }

    // ---- step: afloat at the surface, a block into the water cell beside it (against that cell's
    // floor or another side), then up onto it. A bank two blocks above the surface is out of reach
    // of a jump from the water; one block in the water by the bank makes it two steps of one.
    if (l.blocks > 0 && inWater && !headWet && !onGround && !inHazard && g.passable(x, y + 2, z)) {
      for (const [dx, dz] of SIDES) {
        const nx = x + dx; const nz = z + dz
        if (!g.isWater(nx, y, nz) || g.k(nx, y + 1, nz) !== K_AIR || g.k(nx, y + 2, nz) !== K_AIR) continue
        if (!o.ignoreRules && (g.f(nx, y, nz) & F_NOPLACE)) continue
        let against = g.k(nx, y - 1, nz) === K_SOLID
        for (const [ex, ez] of SIDES) if (!against && (nx + ex !== x || nz + ez !== z) && g.k(nx + ex, y, nz + ez) === K_SOLID) against = true
        if (!against) continue
        push('step', { x: nx, y: y + 1, z: nz }, PILLAR + JUMP_UP, { place: { x: nx, y, z: nz }, blocks: 1, placed: true, toWet: false })
      }
    }

    // ---- down: swim, climb, dig through the floor
    if ((inWater || onClimb) && !l.placed) {
      const k = g.k(x, y - 1, z)
      if (k === K_WATER || k === K_CLIMB) push(onClimb ? 'climbDown' : 'swimDown', { x, y: y - 1, z }, onClimb ? CLIMB_DOWN : SWIM_V)
      else if (k === K_AIR) {
        const lnd = land(x, z, y - 1, y)
        if (lnd && !g.hazardBeside(x, lnd.y, z)) push('drop', { x, y: lnd.y, z }, fallTicks(lnd.fall), { damage: lnd.damage })
      }
    }
    if (onGround && !l.placed && !inHazard) {
      const dig: V[] = []
      const t = clear(x, y - 1, z, dig)
      if (t > 0 && Number.isFinite(t)) {
        let lnd: { y: number, fall: number, damage: number, wet: boolean } | null
        if (g.floods(x, y - 1, z)) lnd = { y: y - 1, fall: 1, damage: 0, wet: true }
        else lnd = land(x, z, y - 2, y)
        if (lnd && !g.hazardBeside(x, lnd.y, z)) push('digDown', { x, y: lnd.y, z }, t + fallTicks(lnd.fall), { dig, digTicks: t, damage: lnd.damage, toWet: lnd.wet && g.wet(x, lnd.y + 1, z) })
      }
    }

    // ---- in a hazard: clear it where it stands, the head, the feet and any of it below (sinking
    // through deep powder snow to the floor), then stand or fall clear. A block can't be placed into
    // powder snow and it can't jump out, but once dug out it can do both.
    if (inHazard) {
      const dig: V[] = []
      let t = 0
      for (const cy of [y + 1, y]) if (g.k(x, cy, z) === K_HAZARD) t += clear(x, cy, z, dig)
      let yb = y
      while (Number.isFinite(t) && g.k(x, yb - 1, z) === K_HAZARD) { t += clear(x, yb - 1, z, dig); yb-- }
      if (Number.isFinite(t)) {
        const lnd = g.floor(x, yb - 1, z) ? { y: yb, fall: y - yb, damage: 0, wet: false } : g.k(x, yb - 1, z) === K_AIR ? land(x, z, yb - 1, y) : null
        if (lnd) push('digDown', { x, y: lnd.y, z }, t + fallTicks(lnd.fall) * slow, { dig, digTicks: t, damage: lnd.damage, toWet: lnd.wet && g.wet(x, lnd.y + 1, z) })
      }
    }

    // ---- breathe at the surface
    if (!headWet && l.air < AIR_MAX - 40 && (inWater || onClimb)) push('breathe', { x, y, z }, BREATHE, { placed: l.placed })
  }
}

// ---------------------------------------------------------------- the situation, for the stuck watchdog

export interface Situation {
  /** Feet or head in water. */
  inWater: boolean
  /** In powder snow, fire, a cobweb. */
  inHazard: boolean
  /** Standing on leaves or a log. */
  onTree: boolean
  /** Cells it can walk to (no digging, building, swimming or hurting falls), capped at `cap`. */
  reach: number
  /** Open sky above the head. */
  sky: boolean
}

/** What the place it stands in is like: free to walk around (reach), in water, up a tree. Pure. */
export function situation (world: LocalWorld | Grid, start: V, cap = 40): Situation {
  const g = world instanceof Grid ? world : new Grid(world)
  const { x, y, z } = start
  const seen = new Set<number>([g.idx(x, y, z)])
  const queue: V[] = [start]
  for (let i = 0; i < queue.length && seen.size < cap; i++) {
    const p = queue[i]!
    for (const [dx, dz] of SIDES) {
      for (const dy of [0, 1, -1, -2, -3]) {
        const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz }
        const qi = g.idx(q.x, q.y, q.z)
        if (qi < 0 || seen.has(qi)) continue
        if (g.k(q.x, q.y, q.z) !== K_AIR || g.k(q.x, q.y + 1, q.z) !== K_AIR || !g.floor(q.x, q.y - 1, q.z)) continue
        if (dy === 1 && g.k(p.x, p.y + 2, p.z) !== K_AIR) continue
        if (dy < 0) {
          let clearFall = true
          for (let h = 0; h >= dy; h--) if (g.k(q.x, p.y + h, q.z) !== K_AIR || g.k(q.x, p.y + h + 1, q.z) !== K_AIR) { clearFall = false; break }
          if (!clearFall) continue
        }
        seen.add(qi)
        queue.push(q)
        break
      }
    }
  }
  return {
    inWater: g.isWater(x, y, z) || g.isWater(x, y + 1, z),
    inHazard: g.k(x, y, z) === K_HAZARD || g.k(x, y + 1, z) === K_HAZARD,
    onTree: !!(g.f(x, y - 1, z) & F_TREE),
    reach: seen.size,
    sky: g.openSky(x, y, z)
  }
}

/**
 * The goals to try for getting unstuck, in order: out of water or a hazard first, down from a tree
 * or a perch, then up to the sky. Pure.
 */
export function unstickGoals (s: Situation): LocalGoal[] {
  const out: LocalGoal[] = []
  if (s.inWater || s.inHazard) out.push({ kind: 'dry' })
  out.push({ kind: 'ground' })
  if (!s.sky) out.push({ kind: 'sky' })
  return out
}

// ---------------------------------------------------------------- boxed in

/** A pocket this small or smaller (cells it can walk to) may be a cage; more room is never one. */
export const POCKET_REACH = 4
/** Cells it can walk to that count as out of a cage. */
const FREE_REACH = 12

export interface CageOptions { canDig: boolean, blocks: number, digCapMs: number }

/**
 * Whether the body can't leave `at` by walking, stepping up, dropping or swimming, and can't dig
 * or pillar its way from any cell it can walk to (a body cell beside it it may break, or a block
 * to place under itself where placing is allowed). Out: FREE_REACH cells to walk on, or the edge
 * of the window. `ignoreRules` reads noBreak and noPlace as absent. Pure.
 */
export function trapped (world: LocalWorld | Grid, at: V, o: CageOptions, ignoreRules = false): boolean {
  const g = world instanceof Grid ? world : new Grid(world)
  const body = (x: number, y: number, z: number) => g.passable(x, y, z) && g.passable(x, y + 1, z)
  const stands = (x: number, y: number, z: number) => g.floor(x, y - 1, z) || g.isWater(x, y, z) || g.k(x, y, z) === K_CLIMB
  const diggable = (x: number, y: number, z: number): boolean => {
    const i = g.idx(x, y, z)
    if (i < 0 || !o.canDig) return false
    const k = g.kind[i]!
    if (k !== K_SOLID && k !== K_HAZARD) return false
    if ((g.flags[i]! & F_NOBREAK) && !ignoreRules) return false
    const t = g.dig[i]!
    return Number.isFinite(t) && t * 50 <= o.digCapMs && !g.lavaBeside(x, y, z)
  }
  const edge = (x: number, z: number) => x - g.ox <= 1 || z - g.oz <= 1 || g.ox + g.sx - 1 - x <= 1 || g.oz + g.sz - 1 - z <= 1
  const seen = new Set<number>([g.idx(at.x, at.y, at.z)])
  const queue: V[] = [at]
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i]!
    if (edge(p.x, p.z) || seen.size >= FREE_REACH) return false
    // dig out: a cell beside the feet or head, above the head, or under the feet
    for (const [dx, dz] of SIDES) if (diggable(p.x + dx, p.y, p.z + dz) || diggable(p.x + dx, p.y + 1, p.z + dz)) return false
    if (diggable(p.x, p.y + 2, p.z) || diggable(p.x, p.y - 1, p.z)) return false
    // pillar or bridge: a block to place where placing is allowed
    if (o.blocks > 0 && (ignoreRules || !(g.f(p.x, p.y, p.z) & F_NOPLACE)) && g.floor(p.x, p.y - 1, p.z) && g.passable(p.x, p.y + 2, p.z)) return false
    const next: V[] = []
    // swim or climb straight up and down
    if ((g.isWater(p.x, p.y, p.z) || g.k(p.x, p.y, p.z) === K_CLIMB) && body(p.x, p.y + 1, p.z)) next.push({ x: p.x, y: p.y + 1, z: p.z })
    if (body(p.x, p.y - 1, p.z) && (g.isWater(p.x, p.y - 1, p.z) || g.k(p.x, p.y - 1, p.z) === K_CLIMB || g.k(p.x, p.y - 1, p.z) === K_AIR)) {
      // fall down this column to where it lands
      let y = p.y - 1
      while (y > g.oy && body(p.x, y - 1, p.z) && !stands(p.x, y, p.z)) y--
      if (stands(p.x, y, p.z)) next.push({ x: p.x, y, z: p.z })
    }
    for (const [dx, dz] of SIDES) {
      for (const dy of [0, 1, -1, -2, -3]) {
        const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz }
        if (!body(q.x, q.y, q.z)) continue
        if (dy === 1 && !g.passable(p.x, p.y + 2, p.z)) continue
        if (dy < 0) {
          let clear = true
          for (let h = 0; h >= dy; h--) if (!body(q.x, p.y + h, q.z)) { clear = false; break }
          if (!clear) continue
        }
        if (!stands(q.x, q.y, q.z)) {
          // walking off an edge into a deeper fall lands further down (a way out of the cage too)
          if (dy !== -3) continue
          let y = q.y
          while (y > g.oy && body(q.x, y - 1, q.z) && !stands(q.x, y, q.z)) y--
          if (!stands(q.x, y, q.z)) continue
          q.y = y
        }
        next.push(q)
        break
      }
    }
    for (const q of next) {
      const qi = g.idx(q.x, q.y, q.z)
      if (qi < 0) return false // out of the window: out of the cage
      if (seen.has(qi)) continue
      seen.add(qi)
      queue.push(q)
    }
  }
  return true
}

/** Caged at `at` by the rules alone: trapped as things are, free if it might dig and build here. Pure. */
export function boxedByRules (world: LocalWorld | Grid, at: V, o: CageOptions): boolean {
  const g = world instanceof Grid ? world : new Grid(world)
  return trapped(g, at, o) && !trapped(g, at, o, true)
}

/** A way out of a box that only digging slow blocks opens (past the dig cap), for boxed_in to take. */
export interface DigOut {
  goal: 'dry' | 'ground' | 'sky'
  /** The plan reaches the goal (false: it climbs, the sky is past the window top). */
  complete: boolean
  /** Blocks to break. */
  blocks: number
  /** Seconds of digging with the tools it has, standing on the ground. */
  seconds: number
  /** The slowest block on the way, for the log. */
  slowest: string | null
}

export interface BoxedVerdict {
  /** No plan out (down to the ground or up to the sky) with what it may do here within the dig cap. */
  boxed: boolean
  /** It would get out if it might dig or place here: protected ground is what keeps it in. */
  protected: boolean
  /**
   * Boxed, but a way out by digging blocks slower than the dig cap (stone or deepslate by hand,
   * obsidian): boxed_in digs it, it doesn't ask. Null when there is no such way.
   */
  digOut: DigOut | null
  /** One line: why, for the logs and the owner. */
  why: string
}

/** Time budget of each planner run in a verdict, ms: a watchdog check, not a per-tick plan. */
const VERDICT_MS = 250

const uniqMoves = (p: LocalPlan) => p.steps.map(x => x.move).filter((m, i, a) => a.indexOf(m) === i).join(', ')

/**
 * The first plan out of where it stands: dry ground (in water), the ground, then the sky. A plan
 * up that ends at the window top (the sky further up than the window) counts: it climbs and plans
 * again from there. `sky` is the window for the sky goal (taller above the feet), else `world`. Pure.
 */
export function wayOut (world: LocalWorld | Grid, start: V, o: LocalOptions, sky?: LocalWorld | Grid): { plan: LocalPlan, goal: DigOut['goal'], grid: Grid } | null {
  const g = world instanceof Grid ? world : new Grid(world)
  const gs = sky ? (sky instanceof Grid ? sky : new Grid(sky)) : g
  const goals: DigOut['goal'][] = ['ground', 'sky']
  if (g.isWater(start.x, start.y, start.z) || g.isWater(start.x, start.y + 1, start.z)) goals.unshift('dry')
  for (const goal of goals) {
    const grid = goal === 'sky' ? gs : g
    const plan = planLocal(grid, start, { kind: goal }, o)
    if (plan.ok && (plan.complete || (goal === 'sky' && plan.steps.length > 0))) return { plan, goal, grid }
  }
  return null
}

/** What a way out digs: blocks, seconds standing on the ground, the slowest. Pure. */
export function digOutOf (w: { plan: LocalPlan, goal: DigOut['goal'], grid: Grid }): DigOut {
  let ticks = 0
  let slow = -1
  let slowest: string | null = null
  const cells = w.plan.steps.flatMap(st => st.dig)
  for (const c of cells) {
    const i = w.grid.idx(c.x, c.y, c.z)
    const t = i < 0 ? 0 : w.grid.dig[i]!
    if (!Number.isFinite(t)) continue
    ticks += t
    if (t > slow) { slow = t; slowest = w.grid.names[i] ?? null }
  }
  return { goal: w.goal, complete: w.plan.complete, blocks: cells.length, seconds: Math.round(ticks / 2) / 10, slowest }
}

/**
 * Boxed in at `start`: the local planner finds no way down to the ground or up to the sky (walking,
 * dropping, jumping, swimming, digging where it may within the dig cap, pillaring where it may
 * place). Then, in order: a way out by digging past the cap (anything breakable breaks by hand,
 * slowly: `digOut`, boxed_in digs it); a way with the rules lifted (`protected`); else why
 * (unbreakable walls, no digging). `sky` is a taller window for the sky goal. Pure (a few planner runs).
 */
export function boxedVerdict (world: LocalWorld | Grid, start: V, o: LocalOptions, sky?: LocalWorld | Grid): BoxedVerdict {
  const g = world instanceof Grid ? world : new Grid(world)
  const gs = sky ? (sky instanceof Grid ? sky : new Grid(sky)) : undefined
  const vo: LocalOptions = { ...o, maxMs: o.maxMs === undefined ? undefined : Math.max(o.maxMs, VERDICT_MS) }
  const quick = wayOut(g, start, vo, gs)
  if (quick) return { boxed: false, protected: false, digOut: null, why: `a way out${quick.plan.complete ? '' : ' (up, the sky is further)'}: ${uniqMoves(quick.plan) || 'already out'}` }
  if (o.canDig) {
    const slow = wayOut(g, start, { ...vo, digCapMs: ESCAPE_DIG_CAP_MS }, gs)
    if (slow) {
      const d = digOutOf(slow)
      return { boxed: true, protected: false, digOut: d, why: `a way out only by digging slow blocks: ${d.blocks} blocks, about ${Math.round(d.seconds)} s${d.slowest ? ` (slowest ${d.slowest})` : ''}` }
    }
  }
  if (wayOut(g, start, { ...vo, digCapMs: ESCAPE_DIG_CAP_MS, ignoreRules: true }, gs)) return { boxed: true, protected: true, digOut: null, why: 'in protected ground, where it may not dig or place' }
  const why = !o.canDig && o.blocks <= 0 ? 'it may not dig and has no blocks to build with' : !o.canDig ? 'it may not dig' : 'walled in by blocks that never break (bedrock, barrier and the like)'
  return { boxed: true, protected: false, digOut: null, why }
}

// ---------------------------------------------------------------- settings

export interface LocalMoveSettings {
  /** Run the planner when the pathfinder fails without moving, and for climb_out, get_down, leave_hazard, unstick. */
  enabled: boolean
  /** Window half width across (17 wide at 8). */
  radius: number
  /** Window height. */
  height: number
  maxNodes: number
  maxMs: number
  healthMargin: number
  allowDamage: boolean
  digCapMs: number
  /** Plans (re-plans and partial plans) per run. */
  maxReplans: number
}

export const LOCAL_MOVE_DEFAULTS: LocalMoveSettings = { enabled: true, radius: 8, height: 24, maxNodes: 50_000, maxMs: 30, healthMargin: 6, allowDamage: true, digCapMs: 10_000, maxReplans: 12 }

/** settings.localMove (enabled, radius, height, maxNodes, maxMs, healthMargin, allowDamage, digCapSeconds, maxReplans). Pure. */
export function localMoveSettings (raw: unknown): LocalMoveSettings {
  const r = (raw ?? {}) as Record<string, unknown>
  const num = (v: unknown, lo: number, hi: number, d: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : d
  const d = LOCAL_MOVE_DEFAULTS
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    radius: Math.round(num(r.radius, 3, 16, d.radius)),
    height: Math.round(num(r.height, 8, 48, d.height)),
    maxNodes: Math.round(num(r.maxNodes, 1000, 500_000, d.maxNodes)),
    maxMs: num(r.maxMs, 5, 500, d.maxMs),
    healthMargin: num(r.healthMargin, 1, 20, d.healthMargin),
    allowDamage: typeof r.allowDamage === 'boolean' ? r.allowDamage : d.allowDamage,
    digCapMs: num(r.digCapSeconds, 0.5, 60, d.digCapMs / 1000) * 1000,
    maxReplans: Math.round(num(r.maxReplans, 1, 64, d.maxReplans))
  }
}

/** The window around the feet: `radius` across, a third of the height below the feet. Pure. */
export function windowAround (feet: V, s: Pick<LocalMoveSettings, 'radius' | 'height'>, goal?: LocalGoal): { origin: V, size: V } {
  let below = Math.floor(s.height / 3)
  // a goal far below (get_down from a tall tree) or above (home over a shaft): lean the window that way
  if (goal && (goal.kind === 'cell' || goal.kind === 'toward')) {
    const dy = goal.at.y - feet.y
    if (dy < -below) below = Math.min(s.height - 4, -dy + 2)
    else if (dy > s.height - below - 2) below = Math.max(1, Math.min(below, s.height - dy - 3))
  } else if (goal?.kind === 'ground') below = Math.floor(s.height * 2 / 3)
  else if (goal?.kind === 'sky') below = Math.min(below, 4)
  return {
    origin: { x: feet.x - s.radius, y: feet.y - below, z: feet.z - s.radius },
    size: { x: s.radius * 2 + 1, y: s.height, z: s.radius * 2 + 1 }
  }
}
