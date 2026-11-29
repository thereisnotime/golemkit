// Generation-tagged imports for hot reload. Node can't unload an ES module, but it caches them
// by URL, so `variants/buddy.ts?gen=3` is a new module with new imports. A resolve hook
// (module.registerHooks, synchronous and in-thread; works with type stripping) passes the
// importer's `gen` on to every reloadable file it imports, so one reload loads a whole fresh
// copy of the reloadable graph, never a mix. Stable files (layers.ts) never get a tag: they
// keep one identity, so instanceof, module singletons and WeakMaps keyed by agent still match.
// An instance directory (docs/guide/instances.md) adds a second root: its src/ is reloadable too.
// The same hook maps the bare specifier `golemkit` (and `golemkit/skills`, ...) onto this
// checkout, so instance code outside the repo imports the framework without a node_modules link.
import { registerHooks } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { join, relative, sep } from 'node:path'
import { isReloadablePath, isInstanceReloadablePath } from './layers.ts'

/** A directory outside the golemkit tree whose reloadable files also follow the generation (an instance). */
export interface ReloadRoot {
  dir: string
  reloadable: (rel: string) => boolean
}

/** `golemkit/<key>` → file under the golemkit root. `golemkit` alone is the core API. */
export const GOLEMKIT_ALIASES: Readonly<Record<string, string>> = {
  '': 'src/core/index.ts',
  core: 'src/core/index.ts',
  skills: 'src/skills/index.ts',
  brains: 'src/brains/index.ts',
  behaviors: 'src/brains/behaviors/index.ts',
  context: 'src/context/index.ts',
  llm: 'src/llm/index.ts'
}

/**
 * The file a `golemkit` specifier points at, or null for any other specifier:
 * `golemkit`, `golemkit/skills` (GOLEMKIT_ALIASES), `golemkit/variants/<name>` and
 * `golemkit/src/<path>.ts` (any file, for planners that aren't re-exported).
 */
export function golemkitAlias (specifier: string, root: string): string | null {
  if (specifier !== 'golemkit' && !specifier.startsWith('golemkit/')) return null
  const sub = specifier.slice('golemkit/'.length)
  if (specifier === 'golemkit') return join(root, GOLEMKIT_ALIASES['']!)
  const mapped = GOLEMKIT_ALIASES[sub]
  if (mapped) return join(root, mapped)
  if (/^variants\/[\w-]+$/.test(sub)) return join(root, `${sub}.ts`)
  if (/^src\/[\w./-]+\.ts$/.test(sub) && !sub.includes('..')) return join(root, sub)
  return null
}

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
export function tagResolved (resolvedUrl: string, parentUrl: string | undefined, root: string, extra: readonly ReloadRoot[] = []): string {
  if (!resolvedUrl.startsWith('file:')) return resolvedUrl
  const gen = generationOf(parentUrl)
  const bare = resolvedUrl.replace(/\?.*$/, '')
  let file: string
  try { file = fileURLToPath(bare) } catch { return resolvedUrl }
  // instance roots first: one may sit inside the golemkit tree
  const owner = [...extra, { dir: root, reloadable: isReloadablePath }]
    .map(r => ({ r, rel: relative(r.dir, file).split(sep).join('/') }))
    .find(x => !x.rel.startsWith('..') && !x.rel.startsWith('/'))
  if (!owner) return resolvedUrl
  // a stable file keeps one identity even when asked for with a tag
  if (!owner.r.reloadable(owner.rel)) return generationOf(resolvedUrl) ? bare : resolvedUrl
  if (!gen) return resolvedUrl
  return `${bare}?gen=${gen}`
}

let installed: string | null = null
const extraRoots: ReloadRoot[] = []

/**
 * Installs the resolve hook once per process (later calls are no-ops). `root` is the golemkit
 * repo root. The hook tags reloadable files with the importer's generation and maps `golemkit`
 * specifiers onto the root.
 */
export function installReloadHooks (root: string): void {
  if (installed) return
  installed = root
  registerHooks({
    resolve (specifier, context, nextResolve) {
      const alias = golemkitAlias(specifier, root)
      const r = nextResolve(alias ? pathToFileURL(alias).href : specifier, context)
      const url = tagResolved(r.url, context.parentURL, root, extraRoots)
      return url === r.url ? r : { ...r, url }
    }
  })
}

/** Makes an instance directory's src/ follow the generations too (call after installReloadHooks). */
export function addReloadRoot (dir: string, reloadable: (rel: string) => boolean = isInstanceReloadablePath): void {
  if (!extraRoots.some(r => r.dir === dir)) extraRoots.push({ dir, reloadable })
}

/** The instance roots added so far. */
export function reloadRoots (): readonly ReloadRoot[] {
  return extraRoots
}

/** True once installReloadHooks ran in this process. */
export function reloadHooksInstalled (): boolean {
  return installed !== null
}
