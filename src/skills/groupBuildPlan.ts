// Group builds, the pure parts: a big build's sections (bigBuildPlan.ts) cut into units for the
// group board (src/core/group/boardPlan.ts), so several bots work at once without standing on
// each other, and the owner's chat order. Each band of layers is split west to east into strips
// of at least minWidth columns; a unit waits for the unit of the nearest band below in its own
// strip (its support), so each bot can work up a strip of its own. Before any of them, clear
// units dig the site out top-down (clearCells: the design's air and the natural ground over the
// design), so the bots work at the open surface instead of in tunnels on a slope. Unit tests:
// test/group-build-plan.test.ts. Docs: docs/guide/groups.md.
import type { BoardUnit, GroupJob } from '../core/group/boardPlan.ts'
import type { PlanCell, Section } from './bigBuildPlan.ts'

export interface UnitArea { y0: number, y1: number, x0: number, x1: number }

export interface SplitOptions {
  /** Most strips per band (default 4). */
  strips?: number
  /** Fewest columns in a strip (default 10). */
  minWidth?: number
}

const solid = (c: PlanCell) => c.role !== 'air' && !c.passive

/** The strip boundaries over [minX, maxX]: as many as fit minWidth, at most `strips`. Pure. */
export function stripBounds (minX: number, maxX: number, o: SplitOptions = {}): [number, number][] {
  const width = maxX - minX + 1
  const n = Math.max(1, Math.min(o.strips ?? 4, Math.floor(width / Math.max(1, o.minWidth ?? 10))))
  const out: [number, number][] = []
  for (let k = 0; k < n; k++) {
    const x0 = minX + Math.floor((k * width) / n)
    const x1 = minX + Math.floor(((k + 1) * width) / n) - 1
    out.push([x0, x1])
  }
  return out
}

/**
 * Units from sections: every band of layers (sections with the same layers) cut by the strips;
 * units with no cells are dropped. Level = the band; dependencies = the units of the nearest
 * band below in the same columns. Weight = the solid blocks in it (at
 * least 1, so a unit of cells to clear still counts). Pure.
 */
export function splitUnits (sections: readonly Section[], cells: readonly PlanCell[], o: SplitOptions = {}): BoardUnit[] {
  if (!sections.length) return []
  const minX = sections.map(s => s.x0).reduce((a, b) => Math.min(a, b), Infinity)
  const maxX = sections.map(s => s.x1).reduce((a, b) => Math.max(a, b), -Infinity)
  const strips = stripBounds(minX, maxX, o)
  const bands = [...new Set(sections.map(s => `${s.y0},${s.y1}`))].map(k => k.split(',').map(Number) as [number, number]).sort((a, b) => a[0] - b[0])
  // a band split into strips by the section planner (one big layer) is cut along the group's
  // strips instead, so no unit is a sliver of a column or two
  const raw: { area: UnitArea, level: number, cells: number, blocks: number }[] = []
  bands.forEach(([y0, y1], level) => {
    for (const [x0, x1] of strips) raw.push({ area: { y0, y1, x0, x1 }, level, cells: 0, blocks: 0 })
  })
  // count the cells of each unit (a unit is found by its band and its column)
  for (const c of cells) {
    const u = raw.find(r => c.y >= r.area.y0 && c.y <= r.area.y1 && c.x >= r.area.x0 && c.x <= r.area.x1)
    if (!u) continue
    u.cells++
    if (solid(c)) u.blocks++
  }
  const kept = raw.filter(r => r.cells > 0)
  const units: BoardUnit[] = kept.map((r, i) => ({ i, level: r.level, deps: [], weight: Math.max(1, r.blocks), state: 'todo', area: { ...r.area } }))
  for (const u of units) {
    const a = u.area!
    const below = units.filter(v => v.level < u.level && v.area!.x0 <= a.x1 && v.area!.x1 >= a.x0)
    if (!below.length) continue
    const top = below.map(v => v.level).reduce((a, b) => Math.max(a, b), -Infinity)
    u.deps = below.filter(v => v.level === top).map(v => v.i)
  }
  return units
}

// ------------------------------------------------------------------ clearing the site

/** A cell to clear; `was` = the design's role there when the design wants a block (dug only while natural ground fills it). */
export interface ClearCell extends PlanCell { was?: string }

/**
 * The cells to dig out before building: every cell the design wants as air, and in each column
 * everything above the column's lowest solid cell, up to topY: cells the design leaves unset
 * (natural ground over the design: a hillside over the plaza) and the design's own solid cells
 * (`was`: natural ground in a roof or wall would close in the air under it; the build puts the
 * block back), except those `keep` says may stay as they are (a footing that takes natural
 * ground). What is under a column's lowest solid cell is the ground the design stands on and
 * stays. Same coordinates as the cells given. Pure.
 */
export function clearCells<T extends PlanCell> (cells: readonly T[], topY?: number, keep: (c: T) => boolean = () => false): ClearCell[] {
  if (!cells.length) return []
  const top = topY ?? cells.map(c => c.y).reduce((a, b) => Math.max(a, b), -Infinity)
  const set = new Set<string>()
  const lowest = new Map<string, number>()
  const out: ClearCell[] = []
  for (const c of cells) {
    set.add(`${c.x},${c.y},${c.z}`)
    if (c.role === 'air') out.push({ x: c.x, y: c.y, z: c.z, role: 'air' })
    else if (solid(c)) { const k = `${c.x},${c.z}`; lowest.set(k, Math.min(lowest.get(k) ?? Infinity, c.y)) }
  }
  for (const c of cells) {
    if (!solid(c) || keep(c) || c.y <= lowest.get(`${c.x},${c.z}`)!) continue
    out.push({ x: c.x, y: c.y, z: c.z, role: 'air', was: c.role })
  }
  for (const [k, y0] of lowest) {
    const [x, z] = k.split(',').map(Number) as [number, number]
    for (let y = y0 + 1; y <= top; y++) if (!set.has(`${x},${y},${z}`)) out.push({ x, y, z, role: 'air' })
  }
  return out
}

/** Bands of layers to clear, top-down: `layers` layers each (default 4). Pure. */
export function clearBands (cells: readonly { y: number }[], layers = 4): [number, number][] {
  if (!cells.length) return []
  let lo = Infinity
  let hi = -Infinity
  for (const c of cells) { if (c.y < lo) lo = c.y; if (c.y > hi) hi = c.y }
  const n = Math.max(1, layers)
  const out: [number, number][] = []
  for (let y1 = hi; y1 >= lo; y1 -= n) out.push([Math.max(lo, y1 - n + 1), y1])
  return out
}

export interface ClearOptions extends SplitOptions {
  /** Layers per clear band (default 4). */
  clearLayers?: number
  /** The x range the strips are cut from (the design's, so clear and build strips match). */
  minX?: number
  maxX?: number
}

/**
 * Appends clear units to build units: the clear cells cut into bands top-down and strips (the
 * build's strips), empty ones dropped. A clear unit waits for the clear unit right above it in its
 * strip; build units with no dependencies (the bottom band) wait for the lowest clear units in
 * their columns, so in each strip the site is dug out from the top before anything is built.
 * Clear units get levels below every build unit (the top band lowest), so a bot takes them first.
 * Build units keep their index, state and other dependencies (a migrated job). Pure.
 */
export function withClearUnits (build: readonly BoardUnit[], clear: readonly PlanCell[], o: ClearOptions = {}): BoardUnit[] {
  const units = build.map(u => ({ ...u, deps: [...u.deps] }))
  if (!clear.length) return units
  const minX = o.minX ?? clear.map(c => c.x).reduce((a, b) => Math.min(a, b), Infinity)
  const maxX = o.maxX ?? clear.map(c => c.x).reduce((a, b) => Math.max(a, b), -Infinity)
  const strips = stripBounds(minX, maxX, o)
  const bands = clearBands(clear, o.clearLayers ?? 4)
  const count = new Map<string, number>()
  for (const c of clear) {
    const b = bands.findIndex(([y0, y1]) => c.y >= y0 && c.y <= y1)
    const s = strips.findIndex(([x0, x1]) => c.x >= x0 && c.x <= x1)
    if (b < 0 || s < 0) continue
    count.set(`${b},${s}`, (count.get(`${b},${s}`) ?? 0) + 1)
  }
  const above = new Map<number, number>() // strip -> index of the last clear unit made in it (the one above)
  bands.forEach(([y0, y1], b) => {
    strips.forEach(([x0, x1], s) => {
      const n = count.get(`${b},${s}`)
      if (!n) return
      const i = units.length
      const up = above.get(s)
      units.push({ i, level: b - bands.length, deps: up === undefined ? [] : [up], weight: Math.max(1, Math.ceil(n / 100)), state: 'todo', kind: 'clear', area: { y0, y1, x0, x1 } })
      above.set(s, i)
    })
  })
  for (const u of units) {
    if (u.kind === 'clear' || u.deps.length || !u.area) continue
    const a = u.area
    const lows = strips.map((st, s) => ({ st, i: above.get(s) })).filter(x => x.i !== undefined && x.st[0] <= a.x1! && x.st[1] >= a.x0!).map(x => x.i!)
    u.deps = lows
  }
  return units
}

/** The job spec version with clear units; a build job of an older spec gets them on load. */
export const GROUP_SPEC_VERSION = 2

/** A build job posted before clear units (spec v1): it needs them inserted. Pure. */
export const needsClearUnits = (job: Pick<GroupJob, 'kind' | 'spec' | 'units'>) => job.kind === 'build' && Number(job.spec?.v ?? 1) < GROUP_SPEC_VERSION && !job.units.some(u => u.kind === 'clear')

/**
 * An older build job with clear units inserted (withClearUnits): build units keep their index and
 * done state; a build unit someone holds whose dependencies are no longer finished is let go
 * (its renewal is refused, so the bot drops it and takes a clear unit). Pure.
 */
export function migrateClearUnits (job: GroupJob, clear: readonly PlanCell[], o: ClearOptions = {}): GroupJob {
  if (!needsClearUnits(job)) return job
  const units = withClearUnits(job.units, clear, o)
  const fin = (i: number) => { const x = units[i]; return !x || x.state === 'done' || x.state === 'skipped' }
  const freed = units.map(u => {
    if (u.state !== 'todo' || !u.holder || u.deps.every(fin)) return u
    const { holder: _h, leaseUntil: _l, ...rest } = u
    return rest
  })
  return { ...job, spec: { ...job.spec, v: GROUP_SPEC_VERSION }, units: freed }
}

/** A cell is in a unit's area. Pure. */
export const inArea = (a: Record<string, number> | undefined, c: { x: number, y: number }) => !!a && c.y >= a.y0! && c.y <= a.y1! && c.x >= a.x0! && c.x <= a.x1!

/** Prefer a unit far (in columns) from the units other bots hold: they don't get in each other's way. Pure. */
export function spreadScore (u: BoardUnit, others: readonly BoardUnit[]): number {
  if (!others.length || !u.area) return 0
  const mid = (a: Record<string, number>) => (a.x0! + a.x1!) / 2
  return others.map(o => (o.area ? Math.abs(mid(o.area) - mid(u.area!)) : 1000)).reduce((a, b) => Math.min(a, b), Infinity)
}

// ------------------------------------------------------------------ the job spec

export interface GroupBuildSpec {
  /** GROUP_SPEC_VERSION when posted (missing: 1, no clear units). */
  v?: number
  design: string
  knobs: Record<string, string | number | boolean>
  origin: { x: number, y: number, z: number }
  facing: string
  maxBlocks: number
  box: { min: { x: number, y: number, z: number }, max: { x: number, y: number, z: number } }
}

/** Same design, place, facing and knobs: the same job. Pure. */
export function sameBuild (a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const x = a as unknown as GroupBuildSpec
  const y = b as unknown as GroupBuildSpec
  const o = (s: GroupBuildSpec) => `${s.origin?.x},${s.origin?.y},${s.origin?.z}`
  const k = (s: GroupBuildSpec) => JSON.stringify(Object.entries(s.knobs ?? {}).sort(([p], [q]) => p.localeCompare(q)))
  return x.design === y.design && o(x) === o(y) && x.facing === y.facing && k(x) === k(y)
}

// ------------------------------------------------------------------ the owner's order

export type GroupOrder =
  | { op: 'build', here: boolean, at?: { x: number, y?: number, z: number }, facing?: string, knobs: Record<string, string>, design?: string }
  | { op: 'stop' | 'pause' | 'resume' | 'status' }

const FACINGS = ['north', 'south', 'east', 'west']

/**
 * What an owner's line asks of the group build of a design, or null. `words` name the design
 * ("cathedral", "brasilia"). "build the cathedral here", "build the cathedral at 120 64 -30
 * facing east scale=0.8", "stop the cathedral", "pause/resume the cathedral", "cathedral
 * status". Pure.
 */
export function parseGroupOrder (body: string, words: readonly string[], designs: Readonly<Record<string, string>> = {}): GroupOrder | null {
  const t = body.toLowerCase().replace(/[’`´]/g, "'")
  const named = words.some(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))
  // another design by name ("build the colosseum here"), spelling slips allowed: only for build
  // orders. The group's own words don't count for it, so "build the cologne cathedral here" is
  // Cologne's even for a group whose words are "cathedral" and "brasilia".
  const rest = named ? words.reduce((acc, w) => acc.replace(new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' '), t) : t
  const other = designNamed(rest, designs)
  if (!named && !other) return null
  if (other && !named && !/\b(build|make|start|begin|do|put|raise|construct)\b/.test(t)) return null
  if (/\b(stop|cancel|halt|abort|enough)\b/.test(t)) return { op: 'stop' }
  if (/\b(pause|hold on|wait)\b/.test(t)) return { op: 'pause' }
  if (/\b(resume|unpause|carry on|continue)\b/.test(t) && !/\bbuild\b/.test(t)) return { op: 'resume' }
  if (/\b(status|progress|how far|eta|how long)\b|\?$/.test(t)) return { op: 'status' }
  if (!/\b(build|make|start|begin|do|put|raise|construct)\b/.test(t)) return null
  const knobs: Record<string, string> = {}
  for (const m of t.matchAll(/\b([a-z_]+)=([a-z0-9_.]+)/g)) knobs[m[1]!] = m[2]!
  const scale = /\bscale\s+(\d+(?:\.\d+)?)\b/.exec(t)
  if (scale && !knobs.scale) knobs.scale = scale[1]!
  const facing = /\bfacing\s+(north|south|east|west)\b/.exec(t)?.[1]
  const plain = t.replace(/\b[a-z_]+=[a-z0-9_.]+/g, ' ').replace(/\bscale\s+\d+(?:\.\d+)?/g, ' ')
  const three = /(-?\d{1,7})[ ,]+(-?\d{1,3})[ ,]+(-?\d{1,7})/.exec(plain)
  const two = three ? null : /(-?\d{1,7})[ ,]+(-?\d{1,7})/.exec(plain)
  const at = three ? { x: Number(three[1]), y: Number(three[2]), z: Number(three[3]) } : two ? { x: Number(two[1]), z: Number(two[2]) } : undefined
  return { op: 'build', here: !at, ...(at ? { at } : {}), ...(facing && FACINGS.includes(facing) ? { facing } : {}), knobs, ...(other ? { design: other } : {}) }
}

/** Edit distance (insert, delete, change), stopping once it is over `max`. Pure. */
export function editDistance (a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let low = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (cur[j]! < low) low = cur[j]!
    }
    if (low > max) return max + 1
    prev = cur
  }
  return prev[b.length]!
}

/**
 * The design a line names, from `designs` (word -> design name, e.g. colosseum -> colosseum),
 * single words and word pairs, allowing a slip of 1 letter in words of 4+ and 2 in words of 7+
 * ("colloseum", "coliseum"). Null when none or two different designs are equally close. Pure.
 */
export function designNamed (t: string, designs: Readonly<Record<string, string>>): string | null {
  const toks = t.split(/[^a-z0-9_]+/).filter(Boolean)
  const grams = [...toks, ...toks.slice(1).map((w, i) => `${toks[i]}_${w}`)]
  let best: { d: string, cost: number } | null = null
  let tie = false
  for (const g of grams) {
    for (const [word, d] of Object.entries(designs)) {
      const w = word.toLowerCase().replace(/\s+/g, '_')
      const max = w.length >= 7 ? 2 : w.length >= 4 ? 1 : 0
      const cost = g === w ? 0 : editDistance(g, w, max)
      if (cost > max) continue
      if (!best || cost < best.cost) { best = { d, cost }; tie = false } else if (cost === best.cost && d !== best.d) tie = true
    }
  }
  return best && !tie ? best.d : null
}

/** Words that name each design: its name, its name with spaces, and its parts of 5+ letters ("brasilia", "cathedral"). Pure. */
export function designWords (names: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const parts = new Map<string, Set<string>>()
  for (const n of names) {
    out[n] = n
    for (const p of n.split('_')) if (p.length >= 5) parts.set(p, (parts.get(p) ?? new Set()).add(n))
  }
  for (const [p, ds] of parts) if (ds.size === 1 && !(p in out)) out[p] = [...ds][0]!
  return out
}

/**
 * The design's origin for a ground spot: the ground block the owner stands on is `ground` (y =
 * the block under the feet); layer `groundLayer` of the design (the plaza) replaces it. Pure.
 */
export function originFor (ground: { x: number, y: number, z: number }, groundLayer: number): { x: number, y: number, z: number } {
  return { x: Math.floor(ground.x), y: Math.floor(ground.y) - groundLayer, z: Math.floor(ground.z) }
}
