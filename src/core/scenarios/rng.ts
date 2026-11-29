// Seeded randomness for scenario generators (docs/guide/scenarios.md): the same seed gives the
// same scenario, so a failure replays exactly. Pure.

/** A random source: next() is uniform in [0, 1). */
export interface Rng {
  readonly seed: number
  next (): number
  /** Integer in [min, max] (both inclusive). */
  int (min: number, max: number): number
  /** Float in [min, max). */
  float (min: number, max: number): number
  pick<T> (items: readonly T[]): T
  chance (p: number): boolean
  /** A shuffled copy. */
  shuffle<T> (items: readonly T[]): T[]
}

/** mulberry32: small, fast and good enough for picking terrain. */
export function seededRng (seed: number): Rng {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1))
  return {
    seed: seed >>> 0,
    next,
    int,
    float: (min, max) => min + next() * (max - min),
    pick: items => {
      if (!items.length) throw new Error('pick from an empty list')
      return items[int(0, items.length - 1)]!
    },
    chance: p => next() < p,
    shuffle: items => {
      const out = [...items]
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(0, i)
        ;[out[i], out[j]] = [out[j]!, out[i]!]
      }
      return out
    }
  }
}

/** FNV-1a of a string: a stable 32-bit number. */
export function hash32 (s: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** The seed of scenario `index` of `category` in a run with master seed `master`. */
export function deriveSeed (master: number, category: string, index: number): number {
  return hash32(`${master >>> 0}:${category}:${index}`)
}
