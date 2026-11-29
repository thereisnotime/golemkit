// Generation-tagged imports for hot reload. Node can't unload an ES module, but it caches them
// by URL, so `variants/buddy.ts?gen=3` is a new module with new imports. A resolve hook
// (module.registerHooks, synchronous and in-thread; works with type stripping) passes the
// importer's `gen` on to every reloadable file it imports, so one reload loads a whole fresh
// copy of the reloadable graph, never a mix. Stable files (layers.ts) never get a tag: they
// keep one identity, so instanceof, module singletons and WeakMaps keyed by agent still match.
import { registerHooks } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { relative, sep } from 'node:path'
import { isReloadablePath } from './layers.ts'

/** The generation a module URL belongs to (0 for an untagged URL, the first load). */
export function generationOf (url: string | undefined): number {
  if (!url) return 0
  const q = url.indexOf('?')
  if (q < 0) return 0
  const g = new URLSearchParams(url.slice(q + 1)).get('gen')
  const n = g ? Number(g) : 0
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** `file` (an absolute path or file URL) as the URL of generation `gen` (gen 0: untagged). */
export function generationUrl (file: string, gen: number): string {
  const base = file.startsWith('file:') ? file.replace(/\?.*$/, '') : pathToFileURL(file).href
  return gen > 0 ? `${base}?gen=${gen}` : base
}

/**
 * The URL a resolved import should load: tagged with the importer's generation when the target
 * is a reloadable file under `root`, untouched otherwise (stable files, node_modules, node:).
 */
export function tagResolved (resolvedUrl: string, parentUrl: string | undefined, root: string): string {
  if (!resolvedUrl.startsWith('file:')) return resolvedUrl
  const gen = generationOf(parentUrl)
  const bare = resolvedUrl.replace(/\?.*$/, '')
  let rel: string
  try { rel = relative(root, fileURLToPath(bare)).split(sep).join('/') } catch { return resolvedUrl }
  if (rel.startsWith('..')) return resolvedUrl
  // a stable file keeps one identity even when asked for with a tag
  if (!isReloadablePath(rel)) return generationOf(resolvedUrl) ? bare : resolvedUrl
  if (!gen) return resolvedUrl
  return `${bare}?gen=${gen}`
}

let installed: string | null = null

/** Installs the resolve hook once per process (later calls are no-ops). `root` is the repo root. */
export function installReloadHooks (root: string): void {
  if (installed) return
  installed = root
  registerHooks({
    resolve (specifier, context, nextResolve) {
      const r = nextResolve(specifier, context)
      const url = tagResolved(r.url, context.parentURL, root)
      return url === r.url ? r : { ...r, url }
    }
  })
}

/** True once installReloadHooks ran in this process. */
export function reloadHooksInstalled (): boolean {
  return installed !== null
}
