// Creative mode: items come straight from the creative inventory instead of being chopped,
// mined or crafted, and the bot can fly to where it needs to stand. Survival never gets here.
import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'
import { createRequire } from 'node:module'
import { checkAborted, sleep, Scope } from '../core/index.ts'

export function isCreative (bot: Bot): boolean {
  return bot.game?.gameMode === 'creative'
}

// prismarine-item is mineflayer's own dependency: load the copy mineflayer uses.
const requireHere = createRequire(import.meta.url)
let itemLoader: ((registry: unknown) => new (type: number, count: number) => unknown) | null = null
function itemClass (bot: Bot): new (type: number, count: number) => unknown {
  if (!itemLoader) itemLoader = createRequire(requireHere.resolve('mineflayer'))('prismarine-item')
  return itemLoader!(bot.registry)
}

/** How long the server gets to confirm one creative slot before we stop asking. */
const SLOT_TIMEOUT_MS = 6000

/**
 * Puts the given items into empty inventory slots from the creative inventory. Returns how
 * many items actually arrived (read back from the inventory) and the names it doesn't know.
 * A server that doesn't answer stops it after a few seconds instead of hanging the caller.
 */
export async function takeFromCreative (bot: Bot, signal: AbortSignal, take: Record<string, number>, slotTimeoutMs = SLOT_TIMEOUT_MS): Promise<{ taken: number, unknown: string[], error?: string }> {
  const Item = itemClass(bot)
  const unknown: string[] = []
  const filled: { slot: number, id: number, n: number }[] = []
  let error: string | undefined
  outer: for (const [name, count] of Object.entries(take)) {
    const def = bot.registry.itemsByName[name]
    if (!def) { unknown.push(name); continue }
    let left = count
    while (left > 0) {
      checkAborted(signal)
      // inventory slots 9..44 (main and hotbar); keep away from armour and the crafting grid
      const slot = bot.inventory.slots.findIndex((s, i) => i >= 9 && i <= 44 && !s && !filled.some(f => f.slot === i))
      if (slot < 0) break outer
      const n = Math.min(left, def.stackSize || 64)
      let timer: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          bot.creative.setInventorySlot(slot, new Item(def.id, n) as never),
          new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`the server didn't confirm creative slot ${slot}`)), slotTimeoutMs) })
        ])
      } catch (e) {
        error = (e as Error).message
        break outer
      } finally {
        clearTimeout(timer)
      }
      filled.push({ slot, id: def.id, n })
      left -= n
    }
  }
  // count what is really there (a server can refuse a slot without saying so)
  const taken = filled.reduce((sum, f) => sum + (bot.inventory.slots[f.slot]?.type === f.id ? (bot.inventory.slots[f.slot]?.count ?? 0) : 0), 0)
  return { taken, unknown, ...(error ? { error } : {}) }
}

/** Blocks per physics tick when flying (mineflayer's own flyTo speed). */
const FLY_STEP = 0.5

/** Feet and head cells at a point are free to fly through (unloaded counts as not free). */
function flyable (bot: Bot, p: Vec3): boolean {
  // the whole body, not just its centre line (0.6 wide, 1.8 high): a move that clips a block is
  // refused by the server, which puts the bot back (seen live: 373 pull-backs on one flight)
  for (const dy of [0, 0.9, 1.79]) {
    for (const [dx, dz] of [[0, 0], [-0.31, -0.31], [0.31, -0.31], [-0.31, 0.31], [0.31, 0.31]] as const) {
      const b = bot.blockAt(p.offset(dx, dy, dz).floored())
      if (!b || b.boundingBox !== 'empty') return false
    }
  }
  return true
}

/** One straight leg of a flight; false when something solid is in the way or time runs out. */
async function flyLeg (bot: Bot, to: Vec3, signal: AbortSignal, deadline: number, refused?: AbortSignal): Promise<boolean> {
  while (true) {
    checkAborted(signal)
    if (refused?.aborted) return false
    const pos = bot.entity.position
    const v = to.minus(pos)
    const m = Math.hypot(v.x, v.y, v.z)
    const next = m <= FLY_STEP ? to.clone() : pos.plus(v.scaled(FLY_STEP / m))
    if (!flyable(bot, next) || Date.now() > deadline) return false
    bot.physics.gravity = 0
    bot.entity.velocity.set(0, 0, 0)
    bot.entity.position = next
    if (m <= FLY_STEP) return true
    await sleep(50, signal)
  }
}

/** Extra heights over the higher end tried for the way across, lowest first (a wall or a roof in the way). */
const CLIMBS = [2, 6, 12, 20, 32] as const

type Pt = { x: number, y: number, z: number }

/** Every point along a straight leg, FLY_STEP apart, is free to fly through. */
function legClear (from: Pt, to: Pt, free: (p: Pt) => boolean): boolean {
  const d = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z)
  const n = Math.max(1, Math.ceil(d / FLY_STEP))
  for (let i = 1; i <= n; i++) {
    const k = i / n
    if (!free({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, z: from.z + (to.z - from.z) * k })) return false
  }
  return true
}

/**
 * The legs of a short flight, checked before flying: straight there when that is free, else up,
 * across and down at the lowest height in CLIMBS over the higher end where all three legs are
 * free (over a wall or a roof between). Null when no height works (a closed room at either end).
 */
export function planFlight (start: Pt, dest: Pt, free: (p: Pt) => boolean): Pt[] | null {
  if (legClear(start, dest, free)) return [dest]
  const top = Math.max(start.y, dest.y)
  for (const climb of CLIMBS) {
    const up = { x: start.x, y: top + climb, z: start.z }
    const over = { x: dest.x, y: top + climb, z: dest.z }
    if (legClear(start, up, free) && legClear(up, over, free) && legClear(over, dest, free)) return [up, over, dest]
  }
  return mazeFlight(start, dest, free) ?? viaSky(start, dest, free) ?? wideViaSky(start, dest, free)
}

/** A wide way-out search: radius and cells (a cathedral's nave whose door is 50 blocks round). */
const WIDE_RADIUS = 72
const WIDE_MAX = 40_000
/** Open sky for the wide search: this many free blocks overhead (a tall glass hall is 24+ blocks open inside). */
const WIDE_HEIGHT = 64
/** A wide search that found nothing isn't repeated for the same end within this (it costs ~0.5 s). */
const WIDE_FAILED_MS = 60_000
const wideFailed = new Map<string, number>()

/**
 * The last try: the way out to the sky searched far from each end (a spot inside a big closed
 * hall whose only door is far round). Ends it found no way for are remembered for a minute,
 * so a builder retrying cell after cell in there doesn't stall on the same search each time.
 */
function wideViaSky (start: Pt, dest: Pt, free: (p: Pt) => boolean, now = Date.now()): Pt[] | null {
  const k = (p: Pt) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  for (const [key, at] of wideFailed) if (now - at > WIDE_FAILED_MS) wideFailed.delete(key)
  if (wideFailed.has(k(start)) || wideFailed.has(k(dest))) return null
  const path = viaSky(start, dest, free, WIDE_RADIUS, WIDE_HEIGHT, WIDE_MAX)
  if (!path) { wideFailed.set(k(dest), now); if (wideFailed.size > 500) wideFailed.clear() }
  return path
}

/** Forgets the wide searches that failed (tests). */
export function forgetWideFlights (): void { wideFailed.clear() }

/**
 * Both ends under something (a builder beneath the part it already built, the spot it needs under
 * an overhang) and the way out longer than the maze box: out to open sky from each end through
 * free cells (escapePlan, nothing broken), up, across high, and down the other end's way in.
 */
/** Cells each end's search to the sky settles at most (every cell checks the whole body). */
const VIA_SKY_MAX = 1500

function viaSky (start: Pt, dest: Pt, free: (p: Pt) => boolean, radius = 10, height = 24, maxCells = VIA_SKY_MAX): Pt[] | null {
  const mid = (c: Pt): Pt => ({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 })
  const fc = (c: Pt) => free(mid(c))
  const sky = (c: Pt) => { for (let y = c.y; y <= c.y + height; y++) if (!fc({ ...c, y })) return false; return true }
  // fc checks the whole body already: one cell per step, or a 2-high door would look 3 high
  const a = escapePlan(start, fc, () => false, sky, radius, maxCells, 1)
  const b = a && escapePlan(dest, fc, () => false, sky, radius, maxCells, 1)
  if (!a || !b) return null
  const cellOf = (p: Pt) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
  const A = a.path.at(-1) ?? cellOf(start)
  const B = b.path.at(-1) ?? cellOf(dest)
  // how high each end's open column really goes (a bot low beside a tall build, a way out high up)
  const openTo = (c: Pt) => { let y = c.y; while (y < c.y + 64 && fc({ ...c, y: y + 1 })) y++; return y }
  for (let cruise = Math.max(A.y, B.y); cruise <= Math.min(openTo(A), openTo(B)) - 2; cruise++) {
    const upA = mid({ ...A, y: cruise })
    const upB = mid({ ...B, y: cruise })
    if (!legClear(upA, upB, free)) continue
    return [...a.path.map(mid), upA, upB, ...[...b.path].reverse().slice(1).map(mid), ...(b.path.length ? [mid(cellOf(dest))] : []), dest]
  }
  return null
}

/** Cells a maze flight searches at most. */
const MAZE_MAX = 40_000

/**
 * Indoors (a roof over both ends, walls between): the shortest way through free cells, block by
 * block (6 neighbours) in a box round both ends, then cut to the few straight legs it needs. The
 * fallback when no straight or up-across-down flight is free: a creative builder inside its own
 * hall or tower gets to the far side without walking. Null when there is none in the box.
 */
export function mazeFlight (start: Pt, dest: Pt, free: (p: Pt) => boolean, margin = 8): Pt[] | null {
  const cell = (p: Pt) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) })
  const s = cell(start)
  const d = cell(dest)
  const centre = (c: Pt) => ({ x: c.x + 0.5, y: c.y, z: c.z + 0.5 })
  const lo = { x: Math.min(s.x, d.x) - margin, y: Math.min(s.y, d.y) - margin, z: Math.min(s.z, d.z) - margin }
  const hi = { x: Math.max(s.x, d.x) + margin, y: Math.max(s.y, d.y) + margin, z: Math.max(s.z, d.z) + margin }
  if (!free(centre(d))) return null // nowhere to arrive: don't search the whole box to find out
  const k = (c: Pt) => `${c.x},${c.y},${c.z}`
  const prev = new Map<string, Pt | null>([[k(s), null]])
  let frontier: Pt[] = [s]
  let found: Pt | null = null
  while (frontier.length && !found && prev.size < MAZE_MAX) {
    const next: Pt[] = []
    for (const c of frontier) {
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]] as const) {
        const q = { x: c.x + dx, y: c.y + dy, z: c.z + dz }
        if (q.x < lo.x || q.y < lo.y || q.z < lo.z || q.x > hi.x || q.y > hi.y || q.z > hi.z) continue
        if (prev.has(k(q)) || !free(centre(q))) continue
        prev.set(k(q), c)
        if (q.x === d.x && q.y === d.y && q.z === d.z) { found = q; break }
        next.push(q)
      }
      if (found) break
    }
    frontier = next
  }
  if (!found) return null
  const path: Pt[] = []
  for (let c: Pt | null = found; c; c = prev.get(k(c)) ?? null) path.unshift(centre(c))
  // keep only the turns a straight leg can't skip
  const legs: Pt[] = []
  let from: Pt = start
  let i = 1
  while (i < path.length) {
    let j = i
    while (j + 1 < path.length && legClear(from, path[j + 1]!, free)) j++
    legs.push(path[j]!)
    from = path[j]!
    i = j + 1
  }
  if (legs.length) legs[legs.length - 1] = dest
  return legs.length ? legs : [dest]
}

/**
 * A way out for a creative builder shut in (a closed room of its own build, no flight out): the
 * cells to walk/fly through from `start` (feet cells, 4-neighbours and up/down) to one with open
 * sky above (`sky`), through free cells or ones whose feet and head blocks may be broken
 * (`breakable`: the bot's own build, never a player's), fewest broken blocks first, within
 * `radius`. Returns the cells in order (start excluded) and the blocks to break, or null. Pure.
 */
/** Cells an escape search settles at most (a way out farther than this isn't worth the wait). */
const ESCAPE_MAX = 4000

/** A small binary min-heap keyed by `key`. */
class MinHeap<T> {
  private readonly a: T[] = []
  private readonly key: (x: T) => number
  constructor (key: (x: T) => number) { this.key = key }
  get size (): number { return this.a.length }
  push (x: T): void {
    const a = this.a
    a.push(x)
    let i = a.length - 1
    while (i > 0) {
      const j = (i - 1) >> 1
      if (this.key(a[j]!) <= this.key(a[i]!)) break
      ;[a[i], a[j]] = [a[j]!, a[i]!]
      i = j
    }
  }
  pop (): T | undefined {
    const a = this.a
    if (!a.length) return undefined
    const top = a[0]!
    const last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < a.length && this.key(a[l]!) < this.key(a[m]!)) m = l
        if (r < a.length && this.key(a[r]!) < this.key(a[m]!)) m = r
        if (m === i) break
        ;[a[i], a[m]] = [a[m]!, a[i]!]
        i = m
      }
    }
    return top
  }
}

export function escapePlan (start: Pt, free: (p: Pt) => boolean, breakable: (p: Pt) => boolean, sky: (p: Pt) => boolean, radius = 12, maxCells = ESCAPE_MAX, cells: 1 | 2 = 2): { path: Pt[], breaks: Pt[] } | null {
  const k = (p: Pt) => `${p.x},${p.y},${p.z}`
  const s = { x: Math.floor(start.x), y: Math.floor(start.y), z: Math.floor(start.z) }
  if (sky(s)) return { path: [], breaks: [] }
  // cells: 2 when free() looks at one block (feet and head checked here), 1 when free() already checks the whole body
  const cost = (p: Pt) => { let c = 0; for (const q of cells === 2 ? [p, { ...p, y: p.y + 1 }] : [p]) { if (free(q)) continue; if (!breakable(q)) return Infinity; c++ } return c }
  const dist = new Map<string, number>([[k(s), 0]])
  const prev = new Map<string, Pt>()
  // a binary heap: sorting the whole list on every step froze the bot for seconds over a few
  // thousand cells, long enough for the server to drop it (disconnect.timeout every minute)
  const open = new MinHeap<{ p: Pt, d: number }>(x => x.d)
  open.push({ p: s, d: 0 })
  let popped = 0
  while (open.size) {
    const { p, d } = open.pop()!
    if (d > (dist.get(k(p)) ?? Infinity)) continue
    if (++popped > maxCells) return null
    if (sky(p) && k(p) !== k(s)) {
      const path: Pt[] = []
      for (let c: Pt | undefined = p; c && k(c) !== k(s); c = prev.get(k(c))) path.unshift(c)
      const breaks = path.flatMap(c => [c, { ...c, y: c.y + 1 }]).filter(q => !free(q))
      return { path, breaks }
    }
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]] as const) {
      const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz }
      if (Math.abs(q.x - s.x) > radius || Math.abs(q.y - s.y) > radius || Math.abs(q.z - s.z) > radius) continue
      const c = cost(q)
      if (c === Infinity) continue
      const nd = d + c + 0.01 // a tiny step cost: the shortest of equally cheap ways
      if (nd >= (dist.get(k(q)) ?? Infinity)) continue
      dist.set(k(q), nd)
      prev.set(k(q), p)
      open.push({ p: q, d: nd })
    }
  }
  return null
}

/**
 * Flies to a point (creative only); false when it didn't get there. The route is checked before
 * it moves (planFlight): straight when free, else up over whatever is between, across and down,
 * never into a block, with a time limit: mineflayer's creative.flyTo flies straight through
 * terrain (the server pulls the bot back) and then waits for a 'move' event without a timeout,
 * which hung a creative build for minutes.
 */
export async function flyNear (bot: Bot, dest: Vec3, signal: AbortSignal): Promise<boolean> {
  checkAborted(signal)
  const start = bot.entity.position.clone()
  const legs = planFlight(start, dest, p => flyable(bot, start.clone().set(p.x, p.y, p.z)))
  if (!legs) return false
  let len = 0
  let at: Pt = start
  for (const l of legs) { len += Math.hypot(l.x - at.x, l.y - at.y, l.z - at.z); at = l }
  const deadline = Date.now() + Math.min(45_000, 3000 + len * 250)
  try { bot.creative?.startFlying?.() } catch {}
  let pulledBack = 0
  const flightAbort = new AbortController()
  const onForced = () => { if (++pulledBack >= 10) flightAbort.abort() } // the server refuses it: stop instead of trying for 45 s
  const scope = new Scope('fly', signal)
  if (typeof (bot as any).on === 'function') scope.on(bot, 'forcedMove', onForced)
  let blockedLeg = -1
  try {
    for (let i = 0; i < legs.length; i++) {
      if (flightAbort.signal.aborted || !await flyLeg(bot, start.clone().set(legs[i]!.x, legs[i]!.y, legs[i]!.z), signal, deadline, flightAbort.signal)) { blockedLeg = i; break }
    }
    await sleep(100, signal) // a physics tick to send the position
  } finally {
    scope.dispose()
  }
  const ok = bot.entity.position.distanceTo(dest) < 1.5
  if (!ok) lastFlight = { from: `${start.x.toFixed(1)} ${start.y.toFixed(1)} ${start.z.toFixed(1)}`, to: `${dest.x.toFixed(1)} ${dest.y.toFixed(1)} ${dest.z.toFixed(1)}`, now: `${bot.entity.position.x.toFixed(1)} ${bot.entity.position.y.toFixed(1)} ${bot.entity.position.z.toFixed(1)}`, legs: legs.length, blockedLeg, pulledBack, timedOut: Date.now() > deadline, flying: !!(bot.entity as any).isFlying || bot.physics.gravity === 0 }
  return ok
}

/** Why the last failed flight failed (diagnostics). */
export let lastFlight: Record<string, unknown> | null = null

/**
 * Empties inventory slots through the creative inventory (creative only): what a creative player
 * does by throwing an item into the creative menu. Returns how many slots are empty afterwards.
 */
export async function clearCreativeSlots (bot: Bot, signal: AbortSignal, slots: readonly number[], slotTimeoutMs = SLOT_TIMEOUT_MS): Promise<number> {
  let cleared = 0
  for (const slot of slots) {
    checkAborted(signal)
    if (!bot.inventory.slots[slot]) { cleared++; continue }
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        bot.creative.setInventorySlot(slot, null),
        new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`the server didn't confirm clearing slot ${slot}`)), slotTimeoutMs) })
      ])
      if (!bot.inventory.slots[slot]) cleared++
    } catch {
      break
    } finally {
      clearTimeout(timer)
    }
  }
  return cleared
}

/**
 * A long flight (creative only): up to `cruiseY` (or as high as the way is free), across in legs
 * of at most `leg` blocks (chunks ahead load as it goes; an unloaded or blocked leg gets a short
 * wait and a second try), then down to the destination. False when it didn't get within 3 blocks.
 */
export async function cruiseTo (bot: Bot, dest: Vec3, signal: AbortSignal, o: { cruiseY?: number, leg?: number } = {}): Promise<boolean> {
  checkAborted(signal)
  try { bot.creative?.startFlying?.() } catch {}
  const leg = Math.max(8, o.leg ?? 32)
  const start = bot.entity.position.clone()
  const cruise = Math.max(start.y, dest.y, o.cruiseY ?? Math.max(start.y, dest.y) + 24)
  const up = start.clone().set(start.x, cruise, start.z)
  await flyLeg(bot, up, signal, Date.now() + 20_000)
  for (let tries = 0; tries < 400; tries++) {
    checkAborted(signal)
    const pos = bot.entity.position
    const dx = dest.x - pos.x
    const dz = dest.z - pos.z
    const flat = Math.hypot(dx, dz)
    if (flat < 1) break
    const k = Math.min(1, leg / flat)
    const next = pos.clone().set(pos.x + dx * k, pos.y, pos.z + dz * k)
    if (!await flyLeg(bot, next, signal, Date.now() + 15_000)) {
      // not loaded yet, or something tall: wait for chunks, then go higher once
      await sleep(1500, signal)
      if (!await flyLeg(bot, next, signal, Date.now() + 15_000)) {
        const higher = bot.entity.position.clone()
        higher.y += 16
        if (!await flyLeg(bot, higher, signal, Date.now() + 10_000)) return false
      }
    }
  }
  await flyLeg(bot, dest.clone(), signal, Date.now() + 20_000)
  await sleep(100, signal)
  return bot.entity.position.distanceTo(dest) < 3
}
