// Hot reload as a check (docs/guide/hot-reload.md): code in the reloadable layer (skills, brains,
// behaviours, reflexes, context, LLM runtime, variants; src/core/reload/layers.ts) must attach
// listeners and timers through a Scope, so a reload removes the old generation's before the new
// one adds its own. Fails on direct emitter.on/once/prependListener/addListener, setInterval and
// setTimeout there. A short wait (`new Promise(r => setTimeout(r, ms))`) is fine. A line that
// really must (a child process the code owns and ends itself) carries `// reload-ok: why`, on
// the line or the one above; a file whose listeners are all on objects it creates and ends
// (child processes, sockets, HTTP requests) carries `// reload-ok-file: why` instead.
//   node scripts/reload-lint.ts [--warn]
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { isReloadablePath, RELOADABLE_ROOTS } from '../src/core/reload/layers.ts'
import { lintSource, type ReloadLintHit } from '../src/core/lint.ts'

export { lintSource, type ReloadLintHit } from '../src/core/lint.ts'

const ROOT = resolve(import.meta.dirname, '..')

function walk (p: string): string[] {
  let st
  try { st = statSync(p) } catch { return [] }
  if (!st.isDirectory()) return p.endsWith('.ts') ? [p] : []
  return readdirSync(p).flatMap(n => n === 'node_modules' ? [] : walk(join(p, n)))
}

export function lintTree (root = ROOT): ReloadLintHit[] {
  const files = RELOADABLE_ROOTS.flatMap(d => walk(join(root, d)))
    .map(f => relative(root, f).split(sep).join('/'))
    .filter(isReloadablePath)
    .sort()
  return files.flatMap(f => lintSource(f, readFileSync(join(root, f), 'utf8')))
}

if (import.meta.main) {
  const warnOnly = process.argv.includes('--warn')
  const hits = lintTree()
  for (const h of hits) console.log(`${warnOnly ? 'warning' : 'error'} ${h.file}:${h.line}: ${h.what} outside a Scope: ${h.text.slice(0, 100)}`)
  console.log(`reload-lint: ${hits.length} listener/timer site(s) outside a Scope in ${new Set(hits.map(h => h.file)).size} reloadable file(s)${warnOnly ? ' (warnings)' : ''}`)
  process.exit(hits.length && !warnOnly ? 1 : 0)
}
