// Group builds, the pure parts: a big build's sections (bigBuildPlan.ts) cut into units for the
// group board (src/core/group/boardPlan.ts), so several bots work at once without standing on
// each other, and the owner's chat order. Each band of layers is split west to east into strips
// of at least minWidth columns; a unit waits for the unit of the nearest band below in its own
// strip (its support), so each bot can work up a strip of its own. Unit tests:
// test/group-build-plan.test.ts. Docs: docs/guide/groups.md.
import type { BoardUnit } from '../core/group/boardPlan.ts'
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
  const minX = Math.min(...sections.map(s => s.x0))
  const maxX = Math.max(...sections.map(s => s.x1))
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
    const top = Math.max(...below.map(v => v.level))
    u.deps = below.filter(v => v.level === top).map(v => v.i)
  }
  return units
}

/** A cell is in a unit's area. Pure. */
export const inArea = (a: Record<string, number> | undefined, c: { x: number, y: number }) => !!a && c.y >= a.y0! && c.y <= a.y1! && c.x >= a.x0! && c.x <= a.x1!

/** Prefer a unit far (in columns) from the units other bots hold: they don't get in each other's way. Pure. */
export function spreadScore (u: BoardUnit, others: readonly BoardUnit[]): number {
  if (!others.length || !u.area) return 0
  const mid = (a: Record<string, number>) => (a.x0! + a.x1!) / 2
  return Math.min(...others.map(o => (o.area ? Math.abs(mid(o.area) - mid(u.area!)) : 1000)))
}

// ------------------------------------------------------------------ the job spec

export interface GroupBuildSpec {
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
  | { op: 'build', here: boolean, at?: { x: number, y?: number, z: number }, facing?: string, knobs: Record<string, string> }
  | { op: 'stop' | 'pause' | 'resume' | 'status' }

const FACINGS = ['north', 'south', 'east', 'west']

/**
 * What an owner's line asks of the group build of a design, or null. `words` name the design
 * ("cathedral", "brasilia"). "build the cathedral here", "build the cathedral at 120 64 -30
 * facing east scale=0.8", "stop the cathedral", "pause/resume the cathedral", "cathedral
 * status". Pure.
 */
export function parseGroupOrder (body: string, words: readonly string[]): GroupOrder | null {
  const t = body.toLowerCase().replace(/[’`´]/g, "'")
  const named = words.some(w => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(t))
  if (!named) return null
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
  return { op: 'build', here: !at, ...(at ? { at } : {}), ...(facing && FACINGS.includes(facing) ? { facing } : {}), knobs }
}

/**
 * The design's origin for a ground spot: the ground block the owner stands on is `ground` (y =
 * the block under the feet); layer `groundLayer` of the design (the plaza) replaces it. Pure.
 */
export function originFor (ground: { x: number, y: number, z: number }, groundLayer: number): { x: number, y: number, z: number } {
  return { x: Math.floor(ground.x), y: Math.floor(ground.y) - groundLayer, z: Math.floor(ground.z) }
}
