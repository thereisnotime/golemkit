// Instance directories (docs/guide/instances.md): finding and loading one, the `golemkit` import
// alias, instance code following the code generations, the reloader pulling both repos, and the
// instance check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyInstance, findInstanceDir, instanceLoader, instancePaths, defineInstance } from '../src/core/instance.ts'
import { golemkitAlias, tagResolved, installReloadHooks, addReloadRoot } from '../src/core/reload/hooks.ts'
import { isInstanceReloadablePath } from '../src/core/reload/layers.ts'
import { parseProfile } from '../src/core/profile.ts'
import { lintInstance, instanceTsconfig, checkInstance } from '../src/core/instanceCheck.ts'
import { CodeReloader } from '../src/core/reload/reloader.ts'
import { behaviorRegistryFor, defaultBehaviorRegistry, defineBehavior } from '../src/brains/behaviors/index.ts'
import { defineAction, defineSkill, ok, validateBrains, z, type BotDefinition } from '../src/core/index.ts'

const ROOT = resolve(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'golemkit-instance-'))
let n = 0

function makeInstance (files: Record<string, string>): string {
  const dir = join(tmp, `inst${n++}`)
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true })
    writeFileSync(join(dir, f), text)
  }
  return dir
}

const base: BotDefinition = { name: 'base', skills: [defineSkill({ name: 's1' })], brains: [], settings: { a: 1 } }

test('applyInstance: adds skills, brains, loose actions as one skill, behaviours and settings defaults; extend has the last word', () => {
  const act = defineAction({ name: 'wave', description: 'waves', params: z.object({}), exclusive: false, run: () => ok('hi') })
  const def = applyInstance(base, defineInstance({ skills: [defineSkill({ name: 's2' })], actions: [act], behaviors: [{ name: 'b1' }], settings: { b: 2 } }))
  assert.deepEqual(def.skills.map(s => s.name), ['s1', 's2', 'instance'])
  assert.deepEqual(def.behaviors?.map(b => b.name), ['b1'])
  assert.deepEqual(def.settings, { a: 1, b: 2 })
  assert.equal(base.skills.length, 1, 'the variant is not mutated')
  assert.equal(applyInstance(base, null), base)
  assert.equal(applyInstance(base, { extend: d => ({ ...d, name: 'x' }) }).name, 'x')
})

test('findInstanceDir: a directory with golem.yaml or the file itself; names and other dirs are not instances', () => {
  const dir = makeInstance({ 'golem.yaml': 'variant: buddy\n' })
  assert.equal(findInstanceDir(dir), dir)
  assert.equal(findInstanceDir(join(dir, 'golem.yaml')), dir)
  assert.equal(findInstanceDir('pax'), null)
  assert.equal(findInstanceDir(tmp), null)
  assert.equal(findInstanceDir(undefined), null)
  const p = instancePaths(dir)
  assert.equal(p.entry, null)
  assert.equal(p.dataDir, join(dir, 'data'))
  assert.throws(() => instancePaths(tmp), /not an instance directory/)
})

test('parseProfile: an instance gets its context/ and data/ by default; name and dataDir keys override', () => {
  const dir = makeInstance({ 'golem.yaml': 'variant: buddy\n', 'context/AGENTS.md': 'rules\n' })
  const p = instancePaths(dir)
  const lp = parseProfile('variant: buddy\n', p.name, p.profileFile, { contextDir: p.contextDir, dataDir: p.dataDir })
  assert.equal(lp.options.settings?.context, join(dir, 'context'))
  assert.equal(lp.options.dataDir, join(dir, 'data'))
  const named = parseProfile('variant: buddy\nname: pax\ndataDir: state\nautonomy: { enabled: true, git: true }\n', p.name, p.profileFile, { dataDir: p.dataDir })
  assert.equal(named.name, 'pax')
  assert.equal(named.options.dataDir, join(dir, 'state'))
  assert.deepEqual(named.options.settings?.autonomy, { enabled: true, git: true })
  assert.throws(() => parseProfile('variant: buddy\nautonomy: { nope: 1 }\n'), /nope|Unrecognized/)
})

test('alias: golemkit specifiers map onto the checkout; other specifiers are left alone', () => {
  assert.equal(golemkitAlias('golemkit', '/g'), '/g/src/core/index.ts')
  assert.equal(golemkitAlias('golemkit/skills', '/g'), '/g/src/skills/index.ts')
  assert.equal(golemkitAlias('golemkit/behaviors', '/g'), '/g/src/brains/behaviors/index.ts')
  assert.equal(golemkitAlias('golemkit/variants/companion', '/g'), '/g/variants/companion.ts')
  assert.equal(golemkitAlias('golemkit/src/skills/foodPlan.ts', '/g'), '/g/src/skills/foodPlan.ts')
  assert.equal(golemkitAlias('golemkit/src/../../etc/x.ts', '/g'), null)
  assert.equal(golemkitAlias('golemkitx', '/g'), null)
  assert.equal(golemkitAlias('zod', '/g'), null)
})

test('hook: instance src/ files inherit the generation; its other files and golemkit core do not', () => {
  const extra = [{ dir: '/inst', reloadable: isInstanceReloadablePath }]
  assert.equal(tagResolved('file:///inst/src/a.ts', 'file:///inst/src/index.ts?gen=4', '/repo', extra), 'file:///inst/src/a.ts?gen=4')
  assert.equal(tagResolved('file:///inst/test/a.ts', 'file:///inst/src/index.ts?gen=4', '/repo', extra), 'file:///inst/test/a.ts')
  assert.equal(tagResolved('file:///repo/src/skills/x.ts', 'file:///inst/src/index.ts?gen=4', '/repo', extra), 'file:///repo/src/skills/x.ts?gen=4', 'golemkit skills follow the instance code\'s generation')
  assert.equal(tagResolved('file:///repo/src/core/index.ts', 'file:///inst/src/index.ts?gen=4', '/repo', extra), 'file:///repo/src/core/index.ts')
  assert.ok(isInstanceReloadablePath('src/x/y.ts'))
  assert.ok(!isInstanceReloadablePath('test/y.ts'))
  assert.ok(!isInstanceReloadablePath('src/node_modules/y.ts'))
})

test('instanceLoader: variant + instance code, a fresh copy of the instance graph per generation, core shared', async () => {
  const dir = makeInstance({
    'golem.yaml': 'variant: ./src/variant.ts\n',
    'package.json': '{"type":"module"}\n',
    'src/variant.ts': "import { defineVariant } from 'golemkit'\nexport default defineVariant({ name: 'v', skills: [], brains: [] })\n",
    'src/part.ts': 'export const part: number = Math.random()\n',
    'src/index.ts': "import { defineInstance, defineSkill, Scope } from 'golemkit'\nimport { part } from './part.ts'\nexport default defineInstance({ skills: [defineSkill({ name: 'p' + part })], settings: { scope: Scope } })\n"
  })
  installReloadHooks(ROOT)
  addReloadRoot(dir)
  const p = instancePaths(dir)
  const load = instanceLoader(join(dir, 'src', 'variant.ts'), p.entry)
  const g0 = await load(0)
  const g1 = await load(1)
  const g1again = await load(1)
  assert.equal(g0.name, 'v')
  assert.notEqual(g0.skills[0]!.name, g1.skills[0]!.name, 'src/part.ts was imported again')
  assert.equal(g1.skills[0]!.name, g1again.skills[0]!.name, 'a generation is cached')
  assert.equal(g0.settings?.scope, g1.settings?.scope, 'golemkit core is one module')
  const bad = makeInstance({ 'golem.yaml': 'variant: buddy\n', 'package.json': '{"type":"module"}\n', 'src/index.ts': 'export default 3\n' })
  await assert.rejects(instanceLoader(join(dir, 'src', 'variant.ts'), join(bad, 'src', 'index.ts'))(0), /defineInstance/)
})

test('behaviours: a definition\'s own behaviours join the library; without any it is the shared library', () => {
  assert.equal(behaviorRegistryFor({}), defaultBehaviorRegistry())
  const extra = defineBehavior({ name: 'wave_now', description: 'waves', category: 'social', options: z.object({}), create: () => ({}) } as any)
  const reg = behaviorRegistryFor({ behaviors: [extra] })
  assert.ok(reg.has('wave_now'))
  assert.ok(reg.has('keep_fed'))
})

test('reloader: reload.git pulls golemkit and the instance repo; either moving reloads once', async () => {
  const dir = makeInstance({ 'golem.yaml': 'variant: buddy\n' })
  const heads = new Map([[ROOT, 'g1'], [dir, 'i1']])
  const calls: string[] = []
  const r = new CodeReloader({
    root: ROOT,
    agents: () => [],
    hooks: false,
    instanceDirs: [dir],
    git: async (args, cwd) => {
      calls.push(`${cwd === dir ? 'inst' : 'root'} ${args[0]}`)
      if (args[0] === 'pull' && cwd === dir) heads.set(dir, 'i2')
      return heads.get(cwd)!
    },
    watch: () => () => {},
    log: { info () {}, warn () {}, debug () {}, error () {}, trace () {}, child () { return this } } as any
  })
  const asked: string[] = []
  r.request = async (req) => { asked.push(req.reason); return { ok: true, message: '' } }
  assert.equal(await r.pullOnce(), true)
  assert.ok(calls.includes('root pull') && calls.includes('inst pull'))
  assert.equal(asked.length, 1)
  assert.match(asked[0]!, /i1\.\.i2/)
  assert.equal(await r.pullOnce(), false)
})

test('check: lint rules on instance code, the generated tsconfig maps golemkit, tests run with the alias', async () => {
  const dir = makeInstance({
    'golem.yaml': 'variant: buddy\n',
    'package.json': '{"type":"module"}\n',
    'src/index.ts': "import { defineInstance } from 'golemkit'\nexport default defineInstance({})\n",
    'src/plan.ts': 'export const twice = (n: number): number => n * 2\n',
    'src/skills/x.ts': 'export const f = (ctx: { bot: { entity: unknown } }) => ctx.bot.entity\n',
    'test/plan.test.ts': "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\nimport { twice } from '../src/plan.ts'\nimport { normalizeProblem } from 'golemkit'\ntest('twice', () => { assert.equal(twice(2), 4); assert.equal(normalizeProblem('A 1'), 'a #') })\n"
  })
  assert.deepEqual(lintInstance(dir), [], 'ctx.bot in src/skills is allowed')
  writeFileSync(join(dir, 'src', 'brain.ts'), "import mf from 'mineflayer'\nexport const b = (agent: any) => { agent.bot.on('x', () => {}); setInterval(() => {}, 1) }\n")
  const hits = lintInstance(dir)
  assert.ok(hits.some(h => /imports mineflayer/.test(h)))
  assert.ok(hits.some(h => /setInterval\(\) outside a Scope/.test(h)))
  assert.ok(hits.some(h => /agent\.bot\.on\(\) outside a Scope/.test(h)))
  const cfg = instanceTsconfig(dir, ROOT) as { compilerOptions: { paths: Record<string, string[]> } }
  assert.deepEqual(cfg.compilerOptions.paths.golemkit, [join(ROOT, 'src/core/index.ts')])
  const steps = await checkInstance(dir, ROOT, ['lint', 'test'])
  assert.equal(steps.find(s => s.name === 'lint')!.ok, false)
  assert.equal(steps.find(s => s.name === 'test')!.ok, true, steps.find(s => s.name === 'test')!.output)
})

test('checkInstance profile step: validates golem.yaml the way run does, so stale behaviour options fail the check', async () => {
  const good = makeInstance({ 'golem.yaml': 'variant: companion\nname: okbot\nbehaviors:\n  keep_fed: { below: 12 }\n' })
  const [okStep] = await checkInstance(good, ROOT, ['profile'])
  assert.equal(okStep!.name, 'profile')
  assert.equal(okStep!.ok, true, okStep!.output)
  // keep_fed's ring options were removed; a profile still setting them only failed at startup before
  const stale = makeInstance({ 'golem.yaml': 'variant: companion\nname: stale\nbehaviors:\n  keep_fed: { rings: 3, keepBreeders: 2 }\n' })
  const [bad] = await checkInstance(stale, ROOT, ['profile'])
  assert.equal(bad!.ok, false)
  assert.match(bad!.output, /keep_fed: unknown options rings, keepBreeders/)
  assert.match(bad!.output, /golem\.yaml/)
  const unknown = makeInstance({ 'golem.yaml': 'variant: companion\nname: unk\nbehaviors:\n  no_such_behaviour: true\n' })
  assert.equal((await checkInstance(unknown, ROOT, ['profile']))[0]!.ok, false)
  const noVariant = makeInstance({ 'golem.yaml': 'variant: ./nope.ts\nname: nov\n' })
  assert.match((await checkInstance(noVariant, ROOT, ['profile']))[0]!.output, /no variant/)
})

test('validateBrains: every brain validate() runs over the merged settings, errors carry where', () => {
  const seen: unknown[] = []
  const def: BotDefinition = { ...base, brains: [{ name: 'b', validate: (_d, s) => { seen.push(s.x); if (s.x === 'bad') throw new Error('x is bad') } }] }
  validateBrains(def, { x: 1 }, 'p.yaml')
  assert.deepEqual(seen, [1])
  assert.throws(() => validateBrains(def, { x: 'bad' }, 'p.yaml'), /p\.yaml: x is bad/)
})
