// Out of deep water when the shore is beyond the local planner's window, pure (test/shore-plan.test.ts).
// Movement: "can't get from here to there" with the way out of the water too far to see.
//
// Pax died at 532 59 516 on 10 Dec 2026: a food search took it into deep water at 9 health, and
// for four minutes the air reflex swam it up for air and then looked for a way out in two places
// only: the local planner's window (8 blocks round the feet, `dry`, no partial plans) and
// reachDryLand, which sampled spots within 6 blocks of the height of its feet. The bot had sunk
// again by then (9 blocks under the surface), so the bank at sea level was never in the sample,
// "no dry land close by", the reflex ended, it sank, and the drowned killed it.
//
// This planner looks the way a swimmer does: from the water surface above the bot, along the
// surface (breadth-first, cheapest first, the head out of the water the whole way), out to
// `radius`, for the nearest place to climb out:
//   - walk:  ground at the surface level (a beach): walk out;
//   - climb: a bank one block above the surface (the top block level with the water, ice too):
//            jump up onto it;
//   - dig:   a bank two blocks above the surface: dig the upper block of the bank and climb onto
//            the lower one (the local planner's `up` with digging), when it may dig and the block
//            breaks within the dig cap;
//   - place: a bank two blocks above the surface with blocks to build: place one in the water by
//            the bank and climb up on it, then onto the bank (the local planner's `step`).
// Under a lid at the start (an iceberg's overhang), it first swims up to UNDER_LID blocks along the
// top of the water to open water.
// Steeper banks are no exit (it swims on to a lower one). The caller swims the route at the
// surface and hands the last block or two to the local planner (skills/shore.ts).

import type { LCell, V } from './localPlan.ts'

export type ExitKind = 'walk' | 'climb' | 'dig' | 'place'

export interface ShoreInputs {
  /** The feet cell (anywhere in the water column under the surface). */
  start: V
  /** The cell at absolute coordinates; read lazily, so only the columns the search reaches cost anything. */
  cell (x: number, y: number, z: number): LCell
  /** Search out to this many blocks (square) from the start column. */
  radius: number
  canDig: boolean
  /** Placeable blocks carried. */
  blocks: number
  /** Longest dig allowed, ms (standing dry; the planner multiplies afloat). */
  digCapMs: number
  /** Column keys ("x,z") not to climb out at (exits that failed before). */
  skip?: ReadonlySet<string>
}

export interface ShoreExit {
  kind: ExitKind
  /** The feet cell on land once out. */
  stand: V
  /** The surface cell (feet) next to the bank it climbs out from. */
  from: V
  /** Blocks of swimming to `from`. */
  swim: number
  /** Swim plus the price of getting out, in blocks of swimming. */
  cost: number
}

export type ShorePlan =
  | { ok: true, surface: number, exit: ShoreExit, route: V[], columns: number, why: string }
  | { ok: false, surface: number | null, columns: number, why: string }

/** What getting out costs on top of the swim, in blocks of swimming. */
const EXIT_COST: Record<ExitKind, number> = { walk: 0, climb: 1, dig: 2, place: 3 }
/** Swimming speed at the surface (blocks a second), to price a dig in blocks. */
const SWIM_BPS = 2
/** Digging afloat is 5 times slower (vanilla). */
const AFLOAT = 5
/** How far up from the feet it looks for the surface. */
const MAX_UP = 48

const SIDES: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]]
const DIRS: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]

const isWater = (c: LCell) => c.kind === 'water'
/** Room for the body: air or something it passes through (a ladder, vines). */
const open = (c: LCell) => c.kind === 'air' || c.kind === 'climb'
/** Ground to stand on (not a hazard block like magma or cactus). */
const ground = (c: LCell) => c.kind === 'solid' && !/^(magma_block|cactus|campfire|soul_campfire|pointed_dripstone)$/.test(c.name ?? '')

/**
 * The surface above `start`: the feet cell of the top water block of its column (air above it),
 * or null when the column is closed over (ice, a roof: getting air comes first) or unknown. Pure.
 */
export function surfaceAbove (start: V, cell: ShoreInputs['cell']): number | null {
  const t = waterTop(start, cell)
  return t && t.open ? t.y : null
}

/** The top water cell of the column above `start` and whether it is open to the air above. */
function waterTop (start: V, cell: ShoreInputs['cell']): { y: number, open: boolean } | null {
  let y = start.y
  // the feet may be in air just above the water (bobbing) or in a hole: look a block down too
  if (!isWater(cell(start.x, y, start.z)) && isWater(cell(start.x, y - 1, start.z))) y--
  if (!isWater(cell(start.x, y, start.z))) return null
  for (let n = 0; n < MAX_UP; n++, y++) {
    const above = cell(start.x, y + 1, start.z)
    if (isWater(above)) continue
    return { y, open: open(above) }
  }
  return null
}

/** Under a lid (an iceberg's overhang, a ledge), it swims this far at the top of the water to open water. */
const UNDER_LID = 6

/**
 * The nearest way out of the water along the surface within `radius`, and the surface cells to
 * swim there (start column first, `exit.from` last; for a `place` exit the cell next to it, since
 * the block goes into `from`). Cheapest first: swim distance plus the price of the exit. Pure.
 */
export function planShore (inp: ShoreInputs): ShorePlan {
  const top = waterTop(inp.start, inp.cell)
  if (!top) return { ok: false, surface: null, columns: 0, why: 'not in water' }
  const ys = top.y
  const sx = inp.start.x; const sz = inp.start.z
  const r = Math.max(1, Math.floor(inp.radius))
  const memo = new Map<string, LCell>()
  const at = (x: number, y: number, z: number): LCell => {
    const k = `${x},${y},${z}`
    let c = memo.get(k)
    if (!c) { c = inp.cell(x, y, z); memo.set(k, c) }
    return c
  }
  const inside = (x: number, z: number) => Math.abs(x - sx) <= r && Math.abs(z - sz) <= r
  // a surface cell: water at the surface level with room for the head above it
  const swimmable = (x: number, z: number) => inside(x, z) && isWater(at(x, ys, z)) && open(at(x, ys + 1, z))
  // under a lid at the start: the top of the water, a few blocks only, to open water
  const underLid = (x: number, z: number, d: number) => d <= UNDER_LID && inside(x, z) && isWater(at(x, ys, z)) && at(x, ys + 1, z).kind === 'solid'
  const digOk = (c: LCell) => inp.canDig && c.kind === 'solid' && !c.noBreak && c.digMs !== undefined && Number.isFinite(c.digMs) && c.digMs >= 0 && c.digMs <= inp.digCapMs

  /** The way out from surface cell (x, z) onto (nx, nz), or null. */
  const exitAt = (x: number, z: number, nx: number, nz: number): { kind: ExitKind, stand: V, extra: number } | null => {
    if (!inside(nx, nz) || inp.skip?.has(`${nx},${nz}`)) return null
    const c0 = at(nx, ys, nz); const c1 = at(nx, ys + 1, nz); const c2 = at(nx, ys + 2, nz); const c3 = at(nx, ys + 3, nz)
    if (c0.kind === 'unknown' || c1.kind === 'unknown') return null
    // a beach: ground at the surface level, room for the body
    if (open(c0) && open(c1) && ground(at(nx, ys - 1, nz))) return { kind: 'walk', stand: { x: nx, y: ys, z: nz }, extra: 0 }
    if (!ground(c0)) return null
    // jumping up out of the water needs room above its own head
    if (!open(at(x, ys + 2, z))) return null
    if (open(c1) && open(c2)) return { kind: 'climb', stand: { x: nx, y: ys + 1, z: nz }, extra: 0 }
    // two blocks above the surface: dig the top one, or build a step in the water beside the bank
    if (!ground(c1)) return null
    if (open(c2) && open(c3) && inp.blocks > 0 && !c0.noPlace) {
      const step = placeFrom(x, z, nx, nz)
      if (step) return { kind: 'place', stand: { x: nx, y: ys + 2, z: nz }, extra: 0 }
    }
    if (open(c2) && digOk(c1)) return { kind: 'dig', stand: { x: nx, y: ys + 1, z: nz }, extra: (c1.digMs! * AFLOAT / 1000) * SWIM_BPS }
    return null
  }
  /**
   * For a `place` exit from surface cell (x, z) onto bank (nx, nz): the block goes into (x, z) itself
   * (against the bank), so it climbs onto it from a neighbouring surface cell. True when there is one.
   */
  const placeFrom = (x: number, z: number, nx: number, nz: number): boolean =>
    !at(x, ys, z).noPlace && open(at(x, ys + 2, z)) && SIDES.some(([dx, dz]) => (x + dx !== nx || z + dz !== nz) && swimmable(x + dx, z + dz))

  // Dijkstra over surface columns
  const key = (x: number, z: number) => `${x},${z}`
  const dist = new Map<string, number>()
  const prev = new Map<string, string>()
  const heap: Array<[number, number, number]> = []
  const push = (d: number, x: number, z: number) => {
    heap.push([d, x, z])
    let i = heap.length - 1
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p]![0] <= heap[i]![0]) break; [heap[p], heap[i]] = [heap[i]!, heap[p]!]; i = p }
  }
  const pop = (): [number, number, number] => {
    const top = heap[0]!; const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1; const rr = l + 1; let m = i
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l
        if (rr < heap.length && heap[rr]![0] < heap[m]![0]) m = rr
        if (m === i) break
        ;[heap[m], heap[i]] = [heap[i]!, heap[m]!]; i = m
      }
    }
    return top
  }
  if (!swimmable(sx, sz) && !underLid(sx, sz, 0)) return { ok: false, surface: ys, columns: 0, why: `no room to surface at ${sx} ${ys} ${sz}` }
  dist.set(key(sx, sz), 0)
  push(0, sx, sz)
  let best: { exit: ShoreExit, via: string } | null = null
  let columns = 0
  const done = new Set<string>()
  while (heap.length) {
    const [d, x, z] = pop()
    const k = key(x, z)
    if (done.has(k)) continue
    done.add(k)
    if (best && d >= best.exit.cost) break
    columns++
    const lidded = !swimmable(x, z)
    for (const [dx, dz] of SIDES) {
      if (lidded) break
      const e = exitAt(x, z, x + dx, z + dz)
      if (!e) continue
      const cost = d + EXIT_COST[e.kind] + e.extra
      if (!best || cost < best.exit.cost) {
        // a place exit puts the block where it floats: it gets there from the cell it came from
        best = { exit: { kind: e.kind, stand: e.stand, from: { x, y: ys, z }, swim: d, cost }, via: k }
      }
    }
    for (const [dx, dz] of DIRS) {
      const nx = x + dx; const nz = z + dz
      const nd = d + (dx !== 0 && dz !== 0 ? Math.SQRT2 : 1)
      const ok = (cx: number, cz: number) => swimmable(cx, cz) || (lidded && underLid(cx, cz, nd))
      if (!ok(nx, nz)) continue
      // diagonals never cut a corner
      if (dx !== 0 && dz !== 0 && (!ok(x + dx, z) || !ok(x, z + dz))) continue
      const nk = key(nx, nz)
      if (nd < (dist.get(nk) ?? Infinity)) { dist.set(nk, nd); prev.set(nk, k); push(nd, nx, nz) }
    }
  }
  if (!best) return { ok: false, surface: ys, columns, why: `no way out of the water within ${r} blocks (${columns} surface cells)` }
  const route: V[] = []
  for (let c: string | undefined = best.via; c; c = prev.get(c)) {
    const [x, z] = c.split(',').map(Number) as [number, number]
    route.unshift({ x, y: ys, z })
  }
  // a place exit: the block goes into `from`, so the route stops one cell short of it
  if (best.exit.kind === 'place' && route.length >= 2) route.pop()
  else if (best.exit.kind === 'place') {
    const f = best.exit.from
    const side = SIDES.map(([dx, dz]) => ({ x: f.x + dx, y: ys, z: f.z + dz })).find(c => (c.x !== best!.exit.stand.x || c.z !== best!.exit.stand.z) && swimmable(c.x, c.z))
    if (side) route.splice(0, route.length, side)
  }
  const e = best.exit
  return { ok: true, surface: ys, exit: e, route, columns, why: `${e.kind} out at ${e.stand.x} ${e.stand.y} ${e.stand.z}, ${Math.round(e.swim)} blocks of swimming` }
}
