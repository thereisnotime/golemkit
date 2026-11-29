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

const ROOT = resolve(import.meta.dirname, '..')

/** emitter.on( and friends, unless the receiver is a scope (scope.on, this.scope.on, sessionScope.on). */
const LISTEN = /([\w$.?!\]\)]+?)\??\.(on|once|prependListener|prependOnceListener|addListener)\s*\(/g
const TIMER = /(^|[^\w.$])(setInterval|setTimeout)\s*\(/
const SLEEP = /new Promise[^\n]*setTimeout\s*\(/

function walk (p: string): string[] {
  let st
  try { st = statSync(p) } catch { return [] }
  if (!st.isDirectory()) return p.endsWith('.ts') ? [p] : []
  return readdirSync(p).flatMap(n => n === 'node_modules' ? [] : walk(join(p, n)))
}

export interface ReloadLintHit { file: string, line: number, what: string, text: string }

/** Violations in one file's source (exported for the test). */
export function lintSource (file: string, src: string): ReloadLintHit[] {
  const hits: ReloadLintHit[] = []
  if (/^\/\/ reload-ok-file:/m.test(src)) return hits
  const lines = src.split('\n')
  lines.forEach((raw, i) => {
    const t = raw.trim()
    if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) return
    if (/reload-ok:/.test(raw) || /\/\/\s*reload-ok:/.test(lines[i - 1] ?? '')) return
    const line = raw.replace(/\s\/\/.*$/, '').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
    for (const m of line.matchAll(LISTEN)) {
      const recv = m[1]!.replace(/[?!]$/, '')
      if (/(^|\.)\w*[sS]cope$/.test(recv)) continue
      hits.push({ file, line: i + 1, what: `${recv}.${m[2]}()`, text: t })
    }
    const tm = TIMER.exec(line)
    if (tm && !(tm[2] === 'setTimeout' && SLEEP.test(line))) hits.push({ file, line: i + 1, what: `${tm[2]}()`, text: t })
  })
  return hits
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
