// Module-level caches of the reloadable layer that go away with their code generation.
//
// Node never unloads a module, so after a hot reload (docs/guide/hot-reload.md) every module of
// the old generation stays in memory together with whatever its module-level variables hold. For
// the builders that was the parsed blueprint library and the generated designs (a cathedral is
// half a million cells) plus the group build's world cells: 50 to 250 MB a reload, until the
// heap hit its limit. A cache made here is tied to the code scope (agent.codeScope) of the agents
// running this generation: when the last of them is disposed (a reload, the agent stopping) every
// cache of this generation is emptied and keeps nothing from then on, so late code of the old
// generation can't fill it again. This module is reloadable too, so each generation has its own
// set. Code that runs without an agent (tests, the blueprint viewer) caches as before.
import type { Scope } from '../core/index.ts'
import { generationOf } from '../core/reload/hooks.ts'

/** The generation this copy of the module belongs to (0: the first load, or no reload hooks). */
const GENERATION = generationOf(import.meta.url)

const clears = new Set<() => void>()
const owners = new Set<Scope>()
let gone = false

/** What holdCaches reads off an agent: its current code scope and generation. */
export interface CacheOwner { codeScope?: Scope, generation?: number }

/**
 * Ties this generation's caches to the agent's current code scope (cheap, call it wherever a
 * cache is used with an agent at hand). Ignored for an agent already on another generation: old
 * code still running after a reload must not tie the old caches to the new generation.
 */
export function holdCaches (agent: unknown): void {
  const a = agent as CacheOwner | null | undefined
  const scope = a?.codeScope
  if (!scope || scope.disposed || owners.has(scope)) return
  if (typeof a!.generation === 'number' && a!.generation !== GENERATION) return
  owners.add(scope)
  gone = false
  scope.add(() => {
    owners.delete(scope)
    if (owners.size) return
    gone = true
    for (const c of clears) c()
  })
}

/** True once every agent of this generation has moved on (or stopped): nothing should be cached. */
export function cachesGone (): boolean {
  return gone
}

/** Runs `clear` when this generation's caches go (for a cache that isn't a generationCache, e.g. one variable). */
export function onCachesGone (clear: () => void): void {
  clears.add(clear)
}

export interface GenerationCache<K, V> {
  get: (key: K) => V | undefined
  /** Keeps the value (dropping the oldest entry past the limit); does nothing once the generation is gone. */
  set: (key: K, value: V) => void
  delete: (key: K) => boolean
  keys: () => IterableIterator<K>
  clear: () => void
  readonly size: number
}

/** A Map of at most `max` entries, oldest out first, emptied when its code generation goes. */
export function generationCache<K, V> (max = Infinity): GenerationCache<K, V> {
  const map = new Map<K, V>()
  clears.add(() => map.clear())
  return {
    get: key => map.get(key),
    set: (key, value) => {
      if (gone) return
      map.delete(key)
      while (map.size >= max && map.size) map.delete(map.keys().next().value!)
      map.set(key, value)
    },
    delete: key => map.delete(key),
    keys: () => map.keys(),
    clear: () => map.clear(),
    get size () { return map.size }
  }
}
