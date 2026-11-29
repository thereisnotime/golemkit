// `cli.ts check <instance>` (docs/guide/instances.md): the gate for instance code, and the
// default autonomy check. Three steps: golemkit's reload and adapter rules over the instance's
// files, a typecheck against this golemkit checkout (a generated tsconfig maps `golemkit` here),
// and the instance's tests (node --test with the `golemkit` resolve hook).
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { GOLEMKIT_ALIASES } from './reload/hooks.ts'
import { adapterLintSource, lintSource } from './lint.ts'

export interface CheckStep { name: string, ok: boolean, output: string, ms: number }

function walk (p: string): string[] {
  let st
  try { st = statSync(p) } catch { return [] }
  if (!st.isDirectory()) return p.endsWith('.ts') ? [p] : []
  return readdirSync(p).flatMap(n => n === 'node_modules' || n.startsWith('.') ? [] : walk(join(p, n)))
}

/**
 * The lint step: in src/ every file follows the reload rule; nowhere imports a game package
 * directly (it isn't resolvable from an instance, and goes through golemkit); only src/skills/
 * and src/adapters/ may touch the bot (like golemkit's own layout).
 */
export function lintInstance (dir: string): string[] {
  const hits: string[] = []
  for (const f of [...walk(join(dir, 'src')), ...walk(join(dir, 'test'))].sort()) {
    const rel = relative(dir, f).split(sep).join('/')
    const src = readFileSync(f, 'utf8')
    const inSrc = rel.startsWith('src/')
    if (inSrc) hits.push(...lintSource(rel, src).map(h => `${h.file}:${h.line}: ${h.what} outside a Scope: ${h.text.slice(0, 100)}`))
    const botOk = !inSrc || rel.startsWith('src/skills/') || rel.startsWith('src/adapters/')
    hits.push(...adapterLintSource(rel, src, { botTouch: !botOk }))
  }
  return hits
}

/** The tsconfig that checks the instance against this golemkit checkout. */
export function instanceTsconfig (dir: string, root: string): Record<string, unknown> {
  const paths: Record<string, string[]> = { golemkit: [join(root, GOLEMKIT_ALIASES['']!)] }
  for (const [k, v] of Object.entries(GOLEMKIT_ALIASES)) if (k) paths[`golemkit/${k}`] = [join(root, v)]
  paths['golemkit/variants/*'] = [join(root, 'variants', '*.ts')]
  paths['golemkit/src/*'] = [join(root, 'src', '*')]
  return {
    compilerOptions: {
      target: 'esnext',
      module: 'nodenext',
      moduleResolution: 'nodenext',
      noEmit: true,
      allowImportingTsExtensions: true,
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
      resolveJsonModule: true,
      strict: true,
      skipLibCheck: true,
      types: ['node'],
      typeRoots: [join(root, 'node_modules', '@types')],
      paths
    },
    include: [join(dir, 'src'), join(dir, 'test')]
  }
}

const run = (cmd: string, args: string[], cwd: string, timeoutMs: number): Promise<{ ok: boolean, out: string, ms: number }> => new Promise(resolve => {
  const t0 = Date.now()
  execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 16 << 20, env: process.env }, (err, stdout, stderr) => {
    resolve({ ok: !err, out: `${stdout}${stderr}`.trim(), ms: Date.now() - t0 })
  })
})

/** Runs the three steps; `only` limits them (lint, typecheck, test). */
export async function checkInstance (dir: string, root: string, only?: string[]): Promise<CheckStep[]> {
  const want = (n: string) => !only?.length || only.includes(n)
  const steps: CheckStep[] = []
  if (want('lint')) {
    const t0 = Date.now()
    const hits = lintInstance(dir)
    steps.push({ name: 'lint', ok: hits.length === 0, output: hits.length ? hits.join('\n') : 'reload and adapter rules: clean', ms: Date.now() - t0 })
  }
  if (want('typecheck')) {
    const cfgDir = join(dir, '.golem')
    mkdirSync(cfgDir, { recursive: true })
    const cfg = join(cfgDir, 'tsconfig.check.json')
    writeFileSync(cfg, JSON.stringify(instanceTsconfig(dir, root), null, 2) + '\n')
    const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
    const r = existsSync(tsc) ? await run(process.execPath, [tsc, '-p', cfg], dir, 600_000) : { ok: false, out: `no TypeScript in ${root}/node_modules (npm ci there)`, ms: 0 }
    steps.push({ name: 'typecheck', ok: r.ok, output: r.out || 'no type errors', ms: r.ms })
  }
  if (want('test')) {
    const tests = walk(join(dir, 'test')).filter(f => /\.test\.ts$/.test(f)).sort()
    if (!tests.length) steps.push({ name: 'test', ok: true, output: 'no test files (test/*.test.ts)', ms: 0 })
    else {
      const r = await run(process.execPath, ['--import', join(root, 'src', 'core', 'reload', 'register.ts'), '--test', ...tests], dir, 600_000)
      const summary = r.out.split('\n').filter(l => /^ℹ (tests|pass|fail)/.test(l)).join(', ')
      steps.push({ name: 'test', ok: r.ok, output: r.ok ? summary || 'tests passed' : r.out.slice(-6000), ms: r.ms })
    }
  }
  return steps
}
