// Temporary props: a block with nothing to place it against yet (it hangs from the blocks above
// it in the blueprint, or touches the rest only along an edge, like a diagonal wall over an
// opening) still goes in bottom-up: a short chain of temporary blocks through free cells from
// something solid to beside it, the block against the last one, then the chain comes out again.
// Pure: the builder (construction.ts) supplies what is solid and what may be used.

export interface P3 { x: number, y: number, z: number }

const FACES: readonly P3[] = [
  { x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }
]

const add = (p: P3, d: P3): P3 => ({ x: p.x + d.x, y: p.y + d.y, z: p.z + d.z })
const key = (p: P3) => `${p.x},${p.y},${p.z}`

/** Cells searched at most (a chain is only worth it when it is short). */
const MAX_VISITED = 6000

/**
 * The shortest chain of free cells from beside `target` to a cell that touches something solid,
 * at most `maxLen` long, in the order to place it (the supported end first). Downwards is tried
 * first, so a chain goes under the block when it can. Null when there is none: the block is
 * left for a later pass, as before, unless a straight column of at most `maxStraight` reaches
 * support (straightProp). `solid` is what stands now; `free` says a cell may take a
 * temporary block (empty now, not part of the build, not a player's).
 */
export function propPath (target: P3, solid: (p: P3) => boolean, free: (p: P3) => boolean, maxLen = 12, maxStraight = 64): P3[] | null {
  if (FACES.some(d => solid(add(target, d)))) return []
  const prev = new Map<string, P3 | null>()
  let frontier: P3[] = []
  for (const d of FACES) {
    const p = add(target, d)
    if (!free(p)) continue
    prev.set(key(p), null)
    frontier.push(p)
  }
  for (let len = 1; len <= maxLen && frontier.length && prev.size < MAX_VISITED; len++) {
    for (const p of frontier) {
      if (FACES.some(d => { const q = add(p, d); return key(q) !== key(target) && solid(q) })) {
        const chain: P3[] = []
        for (let c: P3 | null = p; c; c = prev.get(key(c)) ?? null) chain.push(c)
        return chain // supported end first, the cell beside the target last
      }
    }
    if (len === maxLen) break
    const next: P3[] = []
    for (const p of frontier) {
      for (const d of FACES) {
        const q = add(p, d)
        const k = key(q)
        if (prev.has(k) || k === key(target) || !free(q)) continue
        prev.set(k, p)
        next.push(q)
      }
    }
    frontier = next
  }
  return straightProp(target, solid, free, maxStraight)
}

/**
 * A straight column of free cells from beside `target` to something solid, at most `maxLen`
 * long, the shortest of the six directions (downwards first on a tie): the fallback when the
 * nearest support is too far for the search (a light hanging in the middle of a high hall).
 * Supported end first. Pure.
 */
export function straightProp (target: P3, solid: (p: P3) => boolean, free: (p: P3) => boolean, maxLen = 64): P3[] | null {
  let best: P3[] | null = null
  for (const d of FACES) {
    const line: P3[] = []
    let p = add(target, d)
    while (line.length < maxLen && (!best || line.length < best.length) && free(p)) {
      line.push(p)
      const q = p
      if (FACES.some(f => { const r = add(q, f); return key(r) !== key(target) && solid(r) })) { best = [...line].reverse(); break }
      p = add(p, d)
    }
  }
  return best
}

/** Blocks that fall when nothing holds them: never used as props. */
export function fallsDown (item: string): boolean {
  return /(^|_)(sand|gravel)$|concrete_powder$|anvil$|^dragon_egg$|^pointed_dripstone$|^scaffolding$/.test(item)
}
