// Movement keys go through the guarded helper (src/skills/steer.ts drive/halt): fails on a direct
// bot.setControlState / clearControlStates anywhere in src/ (a line may carry `// steer-ok: why`).
// Why: production Pax walked through a lava stream fighting a zombie; the fight steered with
// setControlState and never looked at the cells beside the one ahead.
//   node scripts/steer-lint.ts [--warn]
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { steerLintSource } from '../src/core/lint.ts'

const ROOT = resolve(import.meta.dirname, '..')

function walk (p: string): string[] {
  let st
  try { st = statSync(p) } catch { return [] }
  if (!st.isDirectory()) return p.endsWith('.ts') ? [p] : []
  return readdirSync(p).flatMap(n => n === 'node_modules' ? [] : walk(join(p, n)))
}

export function steerLintTree (root = ROOT): string[] {
  return walk(join(root, 'src')).map(f => relative(root, f).split(sep).join('/')).sort()
    .flatMap(f => steerLintSource(f, readFileSync(join(root, f), 'utf8')))
}

if (import.meta.main) {
  const warnOnly = process.argv.includes('--warn')
  const hits = steerLintTree()
  for (const h of hits) console.log(`${warnOnly ? 'warning' : 'error'} ${h}`)
  console.log(`steer-lint: ${hits.length} direct control-state call(s) outside steer.ts${warnOnly ? ' (warnings)' : ''}`)
  process.exit(hits.length && !warnOnly ? 1 : 0)
}
