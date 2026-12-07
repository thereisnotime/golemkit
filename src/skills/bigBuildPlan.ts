// Big builds (thousands to tens of thousands of blocks) in resumable sections: the pure parts.
// The builder (construction.ts) is made for a house: it orders, places and checks one structure
// in one go. A palace is cut into sections here (bands of layers, a big layer split into strips)
// small enough that one section's materials fit the inventory and its ordering stays cheap;
// bigBuild.ts runs construction's build on one section at a time and keeps the progress in
// storage. Also: what to put in and take out of a creative inventory for a section, and when
// progress is worth a whisper. No bot, no world. Unit tests: test/big-build-plan.test.ts.

export interface PlanCell { x: number, y: number, z: number, role: string, passive?: boolean }

export interface Section {
  index: number
  /** Layers (world y) and columns (world x) the section covers, inclusive. */
  y0: number
  y1: number
  x0: number
  x1: number
  /** Blocks to place (not air, not passive halves). */
  blocks: number
}

export interface SectionOptions {
  /** Most blocks in one section (default 1400). */
  maxBlocks?: number
  /** Most inventory stacks one section's materials may take (default 30 of the 36 slots). */
  maxStacks?: number
  /** Stack size per role (default 64). */
  stackOf?: (role: string) => number
}

const solid = (c: PlanCell) => c.role !== 'air' && !c.passive

/** A cell is in a section: its layer band and its column strip. Pure. */
export const inSection = (s: Pick<Section, 'y0' | 'y1' | 'x0' | 'x1'>, c: { x: number, y: number }) => c.y >= s.y0 && c.y <= s.y1 && c.x >= s.x0 && c.x <= s.x1

/** Inventory stacks a set of role counts takes. Pure. */
export function stacksFor (counts: Record<string, number>, stackOf: (role: string) => number = () => 64): number {
  return Object.entries(counts).reduce((n, [role, c]) => n + Math.ceil(c / Math.max(1, stackOf(role))), 0)
}

/**
 * Cuts a plan into sections, bottom-up: consecutive layers go together while the blocks and the
 * stacks they take stay under the limits; a layer over a limit is split west to east into
 * strips. Every cell (air included) lands in exactly one section. Pure.
 */
export function planSections (cells: readonly PlanCell[], o: SectionOptions = {}): Section[] {
  const maxBlocks = Math.max(50, o.maxBlocks ?? 1400)
  const maxStacks = Math.max(4, o.maxStacks ?? 30)
  const stackOf = o.stackOf ?? (() => 64)
  if (!cells.length) return []
  const minX = cells.map(c => c.x).reduce((a, b) => Math.min(a, b), Infinity)
  const maxX = cells.map(c => c.x).reduce((a, b) => Math.max(a, b), -Infinity)
  const layers = new Map<number, PlanCell[]>()
  for (const c of cells) {
    let l = layers.get(c.y)
    if (!l) layers.set(c.y, l = [])
    l.push(c)
  }
  const ys = [...layers.keys()].sort((a, b) => a - b)
  const countRoles = (list: readonly PlanCell[]) => {
    const m: Record<string, number> = {}
    for (const c of list) if (solid(c)) m[c.role] = (m[c.role] ?? 0) + 1
    return m
  }
  const fits = (m: Record<string, number>) => Object.values(m).reduce((a, b) => a + b, 0) <= maxBlocks && stacksFor(m, stackOf) <= maxStacks
  const out: Omit<Section, 'index'>[] = []
  let band: { y0: number, y1: number, roles: Record<string, number> } | null = null
  const flush = () => {
    if (band) out.push({ y0: band.y0, y1: band.y1, x0: minX, x1: maxX, blocks: Object.values(band.roles).reduce((a, b) => a + b, 0) })
    band = null
  }
  for (const y of ys) {
    const layer = layers.get(y)!
    const roles = countRoles(layer)
    if (!fits(roles)) {
      // a layer of its own, in strips
      flush()
      const xs = [...new Set(layer.map(c => c.x))].sort((a, b) => a - b)
      let strip: { x0: number, x1: number, roles: Record<string, number> } | null = null
      for (const x of xs) {
        const col = countRoles(layer.filter(c => c.x === x))
        if (strip) {
          const merged = { ...strip.roles }
          for (const [r, n] of Object.entries(col)) merged[r] = (merged[r] ?? 0) + n
          if (fits(merged)) { strip.x1 = x; strip.roles = merged; continue }
          out.push({ y0: y, y1: y, x0: strip.x0, x1: strip.x1, blocks: Object.values(strip.roles).reduce((a, b) => a + b, 0) })
        }
        strip = { x0: x, x1: x, roles: col }
      }
      if (strip) out.push({ y0: y, y1: y, x0: strip.x0, x1: maxX, blocks: Object.values(strip.roles).reduce((a, b) => a + b, 0) })
      // the first strip starts at the plan's west edge so no column is left out
      const first = out.findIndex(s => s.y0 === y)
      if (first >= 0) out[first]!.x0 = minX
      continue
    }
    if (band) {
      const merged: Record<string, number> = { ...(band as { roles: Record<string, number> }).roles }
      for (const [r, n] of Object.entries(roles)) merged[r] = (merged[r] ?? 0) + n
      if (fits(merged)) { (band as { y1: number }).y1 = y; (band as { roles: Record<string, number> }).roles = merged; continue }
      flush()
    }
    band = { y0: y, y1: y, roles }
  }
  flush()
  // strips of one layer cover the columns between them too
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1]!
    const b = out[i]!
    if (a.y0 === b.y0 && a.y1 === b.y1 && b.x0 > a.x1 + 1) a.x1 = b.x0 - 1
  }
  return out.map((s, index) => ({ ...s, index }))
}

// ------------------------------------------------------------------ creative inventory

export interface SlotItem { name: string, count: number }

/**
 * What to do with a creative inventory before a section: clear the slots (9 to 44, main and
 * hotbar) holding nothing the section needs (`keep` items stay: tools, food), then take what is
 * missing, as many stacks as there are free slots. Pure.
 */
export function creativeRestock (slots: readonly (SlotItem | null | undefined)[], need: Record<string, number>, o: { keep?: RegExp, stack?: number } = {}): { clear: number[], take: Record<string, number>, short: Record<string, number> } {
  const stack = o.stack ?? 64
  const have: Record<string, number> = {}
  const clear: number[] = []
  let free = 0
  for (let i = 9; i <= 44; i++) {
    const s = slots[i]
    if (!s) { free++; continue }
    if ((need[s.name] ?? 0) > 0) { have[s.name] = (have[s.name] ?? 0) + s.count; continue }
    if (o.keep?.test(s.name)) continue
    clear.push(i)
    free++
  }
  const take: Record<string, number> = {}
  const short: Record<string, number> = {}
  // the biggest needs first, so a short inventory still covers most of the section
  for (const [name, n] of Object.entries(need).sort((a, b) => b[1] - a[1])) {
    let missing = n - (have[name] ?? 0)
    if (missing <= 0) continue
    const stacks = Math.min(free, Math.ceil(missing / stack))
    if (stacks > 0) {
      const got = Math.min(missing, stacks * stack)
      take[name] = got
      free -= stacks
      missing -= got
    }
    if (missing > 0) short[name] = missing
  }
  return { clear, take, short }
}

// ------------------------------------------------------------------ progress

export interface BigBuildState {
  name: string
  origin: { x: number, y: number, z: number }
  facing: string
  sections: number
  /** Indexes of finished sections. */
  done: number[]
  startedAt: number
  /** Last progress whisper: when, and at what percent. */
  reportedAt?: number
  reportedPct?: number
  finishedAt?: number
}

/** The next section to build: the first one not done. -1 when all are. Pure. */
export function nextSection (st: Pick<BigBuildState, 'done' | 'sections'>): number {
  const done = new Set(st.done)
  for (let i = 0; i < st.sections; i++) if (!done.has(i)) return i
  return -1
}

/** Percent of blocks in finished sections. Pure. */
export function percentDone (sections: readonly Pick<Section, 'blocks'>[], done: readonly number[]): number {
  const total = sections.reduce((n, s) => n + s.blocks, 0)
  if (!total) return 100
  const d = [...new Set(done)].reduce((n, i) => n + (sections[i]?.blocks ?? 0), 0)
  return Math.floor((100 * d) / total)
}

/**
 * Whether progress is worth a whisper now: a new multiple of `stepPct` crossed since the last
 * one, and at least `minGapMs` since then (100% always goes out). Pure.
 */
export function shouldReport (pct: number, now: number, last: { pct?: number, at?: number }, o: { stepPct?: number, minGapMs?: number } = {}): boolean {
  const step = Math.max(1, o.stepPct ?? 10)
  const gap = o.minGapMs ?? 10 * 60_000
  if (pct >= 100) return (last.pct ?? -1) < 100
  if (Math.floor(pct / step) <= Math.floor((last.pct ?? 0) / step)) return false
  return last.at === undefined || now - last.at >= gap
}

/** Rough hours left from the pace so far. Pure. */
export function hoursLeft (pct: number, startedAt: number, now: number): number | null {
  if (pct <= 0 || pct >= 100) return null
  const spent = now - startedAt
  return Math.round(((spent * (100 - pct)) / pct / 3_600_000) * 10) / 10
}
