// The game-adapter line as a check: game-agnostic code (src/core, src/llm, src/context,
// src/brains, src/cli.ts) must not import Minecraft packages or reach into the Mineflayer bot.
// src/adapters/ and the Minecraft skills (src/skills/) are where that belongs; variants and
// scripts are Minecraft examples and live tests. See docs/concepts/adapters.md.
//   node scripts/adapter-lint.ts [--warn]     --warn reports without failing
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { adapterLintSource } from '../src/core/lint.ts'

const CHECKED = ['src/core', 'src/llm', 'src/context', 'src/brains', 'src/cli.ts']

function walk (p: string): string[] {
  let st
  try { st = statSync(p) } catch { return [] }
  if (!st.isDirectory()) return p.endsWith('.ts') ? [p] : []
  return readdirSync(p).flatMap(n => walk(join(p, n)))
}

const warnOnly = process.argv.includes('--warn')
const hits: string[] = []
for (const file of CHECKED.flatMap(walk).sort()) hits.push(...adapterLintSource(file, readFileSync(file, 'utf8')))
const files = new Set(hits.map(h => h.split(':')[0]))
for (const h of hits) console.log(`${warnOnly ? 'warning' : 'error'} ${h}`)
console.log(`adapter-lint: ${hits.length} violation(s) in ${files.size} file(s) outside src/adapters and src/skills${warnOnly ? ' (warnings)' : ''}`)
process.exit(hits.length && !warnOnly ? 1 : 0)
