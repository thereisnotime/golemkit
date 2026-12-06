// Hot reload (docs/guide/hot-reload.md): the Scope registrar, the generation resolve hook, the
// quiet-moment decision, the layer boundary, Agent.reloadCode (rollback, listener counts after
// many reloads) and the CodeReloader (deferral, failed imports, the memory restart).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  Agent, defineVariant, defineSkill, defineBrain, defineAction, ok, z, KNOWN_CAPABILITIES, PRIORITY,
  type BotDefinition, type Capability, type GameAdapter, type AdapterEvents, type CalmFacts
} from '../src/core/index.ts'
import { Scope, clientScope, bindClientScope } from '../src/core/reload/scope.ts'
import { TypedEmitter } from '../src/core/events.ts'
import { tagResolved, generationOf, generationUrl, installReloadHooks } from '../src/core/reload/hooks.ts'
import { isStablePath, isReloadablePath, STABLE_PATHS } from '../src/core/reload/layers.ts'
import { quietMoment, type QuietInput } from '../src/core/reload/quiet.ts'
import { reloadSettings, RELOAD_DEFAULTS } from '../src/core/reload/settings.ts'
import { CodeReloader } from '../src/core/reload/reloader.ts'
import { findToggle, parseToggleValue } from '../src/core/toggles.ts'
import { lintSource, lintTree } from '../scripts/reload-lint.ts'
import { reflexes } from '../src/adapters/minecraft-java/brains/reflexes.ts'
import { combat } from '../src/skills/combat.ts'
import { minecraftView, attachFakeBot } from './fake-attach.ts'

const ROOT = resolve(import.meta.dirname, '..')
const SERVER = { host: 'reload.invalid', port: 25565, auth: 'offline' as const, version: '1.21.1' }
const tmp = mkdtempSync(join(tmpdir(), 'golemkit-reload-'))
let n = 0

const listeners = (em: EventEmitter): number => em.eventNames().reduce((k, e) => k + em.listenerCount(e), 0)

// ------------------------------------------------------------------ Scope

test('scope: dispose removes exactly its listeners, timers and cleanups, children first', async () => {
  const ee = new EventEmitter()
  const typed = new TypedEmitter<{ chat: (m: string) => void }>()
  const target = new EventTarget()
  const other = () => {}
  ee.on('x', other)
  const s = new Scope('t')
  let ticks = 0
  let cleaned = 0
  s.on(ee, 'x', () => {})
  s.once(ee, 'y', () => {})
  s.prepend(ee, 'x', () => {})
  s.on(typed, 'chat', () => {})
  s.on(target, 'ping', () => {})
  s.interval(() => { ticks++ }, 5)
  s.timeout(() => { ticks += 100 }, 10_000)
  s.add(() => { cleaned++ })
  const child = s.child('session')
  child.on(ee, 'z', () => {})
  child.add(() => { cleaned++ })
  assert.equal(listeners(ee), 5)
  assert.deepEqual(s.counts(), { listeners: 6, timers: 2, disposers: 2, children: 1 })
  await new Promise(r => setTimeout(r, 30))
  assert.ok(ticks > 0 && ticks < 100)
  const gone = s.dispose()
  assert.deepEqual(gone, { listeners: 6, timers: 2, disposers: 2, children: 1 })
  assert.equal(listeners(ee), 1, 'only the listener added outside the scope is left')
  assert.equal(ee.listeners('x')[0], other)
  assert.equal(cleaned, 2)
  const t = ticks
  await new Promise(r => setTimeout(r, 30))
  assert.equal(ticks, t, 'the interval stopped')
  assert.equal(s.disposed, true)
  assert.equal(child.disposed, true)
  assert.equal(s.signal.aborted, true)
  assert.deepEqual(s.dispose(), { listeners: 0, timers: 0, disposers: 0, children: 0 }, 'twice is a no-op')
})

test('scope: once untracks itself after firing; removers and clear() untrack early', () => {
  const ee = new EventEmitter()
  const s = new Scope('t')
  let hits = 0
  s.once(ee, 'a', () => { hits++ })
  ee.emit('a'); ee.emit('a')
  assert.equal(hits, 1)
  assert.equal(s.counts().listeners, 0)
  const off = s.on(ee, 'b', () => {})
  off()
  assert.equal(listeners(ee), 0)
  const t = s.timeout(() => {}, 10_000)
  s.clear(t)
  assert.deepEqual(s.counts(), { listeners: 0, timers: 0, disposers: 0, children: 0 })
  s.dispose()
})

test('scope: registering on a disposed scope attaches nothing; a signal-bound scope ends with the signal', () => {
  const ee = new EventEmitter()
  const s = new Scope('old')
  const late: string[] = []
  s.onLate = w => late.push(w)
  s.dispose()
  s.on(ee, 'a', () => {})
  s.interval(() => {}, 5)
  let ran = 0
  s.add(() => { ran++ })
  assert.equal(listeners(ee), 0)
  assert.equal(ran, 1, 'a cleanup added late runs at once')
  assert.deepEqual(late, ['listener a', 'interval', 'disposer'])

  const ctl = new AbortController()
  const a = new Scope('action', ctl.signal)
  a.on(ee, 'b', () => {})
  ctl.abort()
  assert.equal(a.disposed, true)
  assert.equal(listeners(ee), 0)
})

test('scope: sleep resolves after the time or at once on dispose, and leaves nothing behind', async () => {
  const s = new Scope('t')
  await s.sleep(5)
  assert.deepEqual(s.counts(), { listeners: 0, timers: 0, disposers: 0, children: 0 })
  const p = s.sleep(60_000)
  s.dispose()
  await p
})

test('scope: clientScope finds the session scope bound to a game client, else a detached one', () => {
  const bot = {}
  const session = new Scope('session')
  bindClientScope(bot, session)
  assert.equal(clientScope(bot), session)
  session.dispose()
  const d = clientScope(bot)
  assert.notEqual(d, session)
  assert.equal(d.disposed, false)
})

// ------------------------------------------------------------------ layers and the resolve hook

test('layers: core, the CLI and the adapter plumbing are stable; skills, brains, reflexes and variants reload', () => {
  for (const p of ['src/cli.ts', 'src/core/agent.ts', 'src/core/reload/scope.ts', 'src/adapters/minecraft-java/adapter.ts', 'src/adapters/minecraft-java/platforms/neoforge/handshake.ts', 'src/skills/airPlan.ts']) assert.ok(isStablePath(p), p)
  for (const p of ['src/skills/combat.ts', 'src/brains/command.ts', 'src/adapters/minecraft-java/brains/reflexes.ts', 'src/adapters/minecraft-java/behaviors/safety.ts', 'src/llm/runtime.ts', 'variants/buddy.ts']) assert.ok(isReloadablePath(p), p)
  assert.ok(!isReloadablePath('node_modules/zod/index.ts'))
  assert.ok(!isReloadablePath('scripts/reload-lint.ts'))
  for (const p of STABLE_PATHS) if (!p.endsWith('/')) assert.ok(existsSync(join(ROOT, p)), `${p} exists`)
})

/** Relative runtime imports of a file (type-only imports are erased and don't count). */
function runtimeImports (file: string): string[] {
  const src = readFileSync(file, 'utf8')
  const out: string[] = []
  for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)([^'";]*?from\s+)?['"](\.[^'"]+)['"]/g)) {
    const braces = /\{([^}]*)\}/.exec(m[1] ?? '')
    const rest = (m[1] ?? '').replace(/\{[^}]*\}/, '').replace(/from\s*$/, '').replace(/[\s,]/g, '')
    if (braces && !rest && braces[1]!.split(',').map(x => x.trim()).filter(Boolean).every(x => x.startsWith('type '))) continue
    out.push(resolve(dirname(file), m[2]!))
  }
  for (const m of src.matchAll(/import\(\s*['"](\.[^'"]+)['"]\s*\)/g)) out.push(resolve(dirname(file), m[1]!))
  return out
}

function walkTs (dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap(n => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walkTs(p) : p.endsWith('.ts') ? [p] : []
  })
}

test('layers: the stable layer never imports reloadable code (it would pin an old copy)', () => {
  const bad: string[] = []
  const rel = (f: string) => relative(ROOT, f).split(sep).join('/')
  for (const f of walkTs(join(ROOT, 'src')).filter(f => isStablePath(rel(f)))) {
    // the CLI validates a profile's behaviours once at start with the first generation's code; that copy is only used then
    if (rel(f) === 'src/cli.ts') continue
    for (const imp of runtimeImports(f)) {
      const edge = `${rel(f)} -> ${rel(imp)}`
      // journal summaries load an LLM provider lazily: they keep the first generation's providers (docs/guide/hot-reload.md#limits)
      if (edge === 'src/core/journal/summary.ts -> src/llm/providers/index.ts') continue
      if (isReloadablePath(rel(imp))) bad.push(edge)
    }
  }
  assert.deepEqual(bad, [])
})

test('hook: reloadable files inherit the importer\'s generation; stable files, packages and untagged imports do not', () => {
  const root = '/repo'
  const skill = 'file:///repo/src/skills/combat.ts'
  assert.equal(tagResolved(skill, 'file:///repo/variants/buddy.ts?gen=3', root), `${skill}?gen=3`)
  assert.equal(tagResolved(skill, 'file:///repo/variants/buddy.ts', root), skill, 'first load: untagged')
  assert.equal(tagResolved('file:///repo/src/core/index.ts', 'file:///repo/src/skills/combat.ts?gen=3', root), 'file:///repo/src/core/index.ts')
  assert.equal(tagResolved('file:///repo/src/core/index.ts?gen=2', undefined, root), 'file:///repo/src/core/index.ts', 'a stable file keeps one identity')
  assert.equal(tagResolved('file:///repo/node_modules/zod/index.js', 'file:///repo/src/skills/a.ts?gen=3', root), 'file:///repo/node_modules/zod/index.js')
  assert.equal(tagResolved('file:///elsewhere/x.ts', 'file:///repo/src/skills/a.ts?gen=3', root), 'file:///elsewhere/x.ts')
  assert.equal(tagResolved('node:fs', 'file:///repo/src/skills/a.ts?gen=3', root), 'node:fs')
  assert.equal(tagResolved(`${skill}?gen=5`, 'file:///repo/src/core/reload/reloader.ts', root), `${skill}?gen=5`, 'the reloader asks for a generation directly')
  assert.equal(generationOf('file:///a.ts?gen=7'), 7)
  assert.equal(generationOf('file:///a.ts'), 0)
  assert.equal(generationUrl('/repo/variants/buddy.ts', 4), 'file:///repo/variants/buddy.ts?gen=4')
  assert.equal(generationUrl('/repo/variants/buddy.ts', 0), 'file:///repo/variants/buddy.ts')
})

test('hook: a new generation is a fresh copy of the whole reloadable graph; stable modules stay shared', async () => {
  const root = mkdtempSync(join(tmpdir(), 'golemkit-gen-'))
  mkdirSync(join(root, 'src', 'core'), { recursive: true })
  mkdirSync(join(root, 'src', 'skills'), { recursive: true })
  writeFileSync(join(root, 'src', 'core', 'shared.ts'), 'export const shared = { id: Math.random() }\n')
  writeFileSync(join(root, 'src', 'skills', 'b.ts'), 'export const b: number = Math.random()\n')
  writeFileSync(join(root, 'src', 'skills', 'a.ts'), "import { b } from './b.ts'\nimport { shared } from '../core/shared.ts'\nexport const a = { b, shared, url: import.meta.url }\n")
  installReloadHooks(root)
  const load = async (gen: number) => (await import(generationUrl(join(root, 'src', 'skills', 'a.ts'), gen))).a
  const g1 = await load(1)
  const g2 = await load(2)
  const g1again = await load(1)
  assert.notEqual(g1.b, g2.b, 'b.ts was imported again for generation 2')
  assert.equal(g1.shared, g2.shared, 'core/shared.ts is one module')
  assert.equal(g1, g1again, 'a generation is cached')
  assert.match(g2.url, /\?gen=2$/)
  // new code on disk shows up in the next generation
  writeFileSync(join(root, 'src', 'skills', 'b.ts'), 'export const b: number = 42\n')
  assert.equal((await load(3)).b, 42)
})

// ------------------------------------------------------------------ quiet moments

test('quiet: not mid-fight, mid-air, under water, burning, near hostiles, at low health or just hurt', () => {
  const calm: CalmFacts = { airborne: false, submerged: false, burning: false, hostilesNear: 0 }
  const base: QuietInput = { connected: true, action: null, health: 20, calm, hurtAgoMs: null }
  assert.deepEqual(quietMoment(base), { quiet: true })
  assert.deepEqual(quietMoment({ ...base, connected: false, calm: { ...calm, airborne: true } }), { quiet: true }, 'offline: nothing to interrupt')
  const no = (input: Partial<QuietInput>, re: RegExp, mode?: 'reload' | 'restart') => {
    const v = quietMoment({ ...base, ...input }, mode ? { mode } : {})
    assert.equal(v.quiet, false, JSON.stringify(input))
    assert.match(v.reason!, re)
  }
  no({ action: { name: 'defend', priority: PRIORITY.reflex, longRunning: false } }, /reflex running: defend/)
  no({ calm: { ...calm, airborne: true } }, /in the air/)
  no({ calm: { ...calm, submerged: true } }, /under water/)
  no({ calm: { ...calm, burning: true } }, /on fire/)
  no({ calm: { ...calm, hostilesNear: 2 } }, /2 hostile mobs close/)
  no({ health: 5 }, /low health/)
  no({ hurtAgoMs: 3000 }, /hurt 3 s ago/)
  // a player's job doesn't block a reload (it waits for it), but does block a restart
  const job = { action: { name: 'chop_tree', priority: PRIORITY.player, longRunning: false } }
  assert.equal(quietMoment({ ...base, ...job }).quiet, true)
  no(job, /busy: chop_tree/, 'restart')
  assert.equal(quietMoment({ ...base, action: { name: 'follow', priority: PRIORITY.player, longRunning: true } }, { mode: 'restart' }).quiet, true)
  assert.equal(quietMoment({ ...base, calm: null, health: null }).quiet, true, 'a game without the facts')
})

test('settings: reload.* defaults, bad values fall back, toggles parse', () => {
  assert.deepEqual(reloadSettings({}), RELOAD_DEFAULTS)
  assert.deepEqual(reloadSettings({ reload: { watch: true, maxGenerations: 0, gitIntervalS: 60 } }), { ...RELOAD_DEFAULTS, watch: true, gitIntervalS: 60 })
  for (const [k, v] of [['reload.watch', 'true'], ['reload.git', true], ['reload.gitIntervalS', 120], ['reload.maxGenerations', 5], ['reload.actionWaitS', 10], ['reload.watchDebounceMs', 500], ['reload.restartExitCode', 75]] as const) {
    const def = findToggle(k)
    assert.ok(def, k)
    assert.equal(parseToggleValue(def!, v).ok, true, k)
  }
  assert.equal(parseToggleValue(findToggle('reload.gitIntervalS')!, 5).ok, false)
})

// ------------------------------------------------------------------ Agent.reloadCode

/** A game adapter over a fake client (an EventEmitter): enough for sessions and listener counts. */
class FakeGame implements GameAdapter {
  readonly game = 'fake'
  readonly capabilities = new Set<Capability>(KNOWN_CAPABILITIES)
  private readonly ee = new EventEmitter()
  bot = Object.assign(new EventEmitter(), { _client: new EventEmitter() })
  connected = false
  client: any = null
  calmNow: CalmFacts = { airborne: false, submerged: false, burning: false, hostilesNear: 0 }
  attach () {}
  async connect () { this.client = this.bot; this.connected = true; setImmediate(() => this.ee.emit('spawn')) }
  async disconnect () { this.ee.emit('end', 'ended', 'test') }
  endSession () { this.client = null; this.connected = false }
  self () { return { username: 'Golem', position: { x: 0, y: 64, z: 0 }, health: 20, food: 20, heldItem: null, game: {} } }
  observe () { return null }
  async chat () {}
  async command () {}
  calm () { return this.calmNow }
  on<E extends keyof AdapterEvents> (event: E, fn: AdapterEvents[E]) { this.ee.on(event, fn as any) }
  off<E extends keyof AdapterEvents> (event: E, fn: AdapterEvents[E]) { this.ee.off(event, fn as any) }
  memStats () { return { botListeners: listeners(this.bot), clientListeners: listeners(this.bot._client) } }
}

/** One code generation: a skill and a brain that attach through their scopes, plus a follow-like action. */
function generation (tag: string, log: string[], opts: { failStart?: boolean, leakyStart?: boolean } = {}): BotDefinition {
  const ping = defineAction({ name: 'ping', description: `answers ${tag}`, params: z.object({}), exclusive: false, run: () => ok(tag) })
  const tail = defineAction({
    name: 'tail',
    description: 'long-running test action',
    params: z.object({}),
    longRunning: true,
    async run ({ signal }) {
      log.push(`tail ${tag}`)
      await new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true }))
      return ok('stopped')
    }
  })
  return defineVariant({
    name: 'reload-test',
    skills: [defineSkill({
      name: `skill-${tag}`,
      actions: [ping, tail],
      setup (_agent, bot, scope) {
        const b = bot as unknown as EventEmitter & { _client: EventEmitter }
        scope.on(b, 'health', () => log.push(`health ${tag}`))
        scope.on(b._client, 'packet', () => {})
        scope.interval(() => {}, 1000)
        return () => { log.push(`cleanup ${tag}`) }
      }
    })],
    brains: [defineBrain({
      name: `brain-${tag}`,
      start (agent, scope) {
        if (opts.failStart) throw new Error(`broken ${tag}`)
        scope.on(agent, 'chat', () => log.push(`chat ${tag}`))
      },
      session (_agent, bot, scope) {
        scope.on(bot as unknown as EventEmitter, 'physicsTick', () => {})
        scope.interval(() => {}, 500)
      },
      stop () { log.push(`stop ${tag}`) }
    })]
  })
}

async function spawned (def: BotDefinition): Promise<{ agent: Agent, game: FakeGame }> {
  const game = new FakeGame()
  const agent = new Agent(def, SERVER, { username: 'Golem', owners: ['Owner'], dataDir: join(tmp, `a${n++}`), adapter: () => game })
  void agent.start()
  for (let i = 0; i < 50 && !agent.inSession; i++) await new Promise(r => setTimeout(r, 10))
  assert.ok(agent.inSession, 'spawned')
  return { agent, game }
}

test('reloadCode: the old generation\'s listeners and timers are gone and the new one runs; counts equal after many reloads', async () => {
  const log: string[] = []
  const { agent, game } = await spawned(generation('g0', log))
  const base = agent.memStats()
  assert.ok(base.botListeners! >= 2 && base.codeListeners! > 0 && base.codeTimers! > 0)
  for (let g = 1; g <= 6; g++) {
    const out = await agent.reloadCode(generation(`g${g}`, log), { generation: g })
    assert.equal(out.ok, true, out.error ?? '')
    assert.equal(agent.generation, g)
    for (const k of ['botListeners', 'clientListeners', 'codeListeners', 'codeTimers']) assert.equal(out.after[k], base[k], `${k} after reload ${g}`)
    assert.ok(out.disposed.listeners >= 3 && out.disposed.timers >= 2, JSON.stringify(out.disposed))
  }
  log.length = 0
  game.bot.emit('health')
  agent.emit('chat', { from: 'Owner', message: 'hi', whisper: false })
  assert.deepEqual(log, ['health g6', 'chat g6'], 'only the newest generation hears events')
  assert.equal((await agent.act('ping')).message, 'g6')
  assert.equal(agent.definition.skills[0]!.name, 'skill-g6')
  await agent.stop()
  assert.equal(listeners(game.bot), 0, 'stop takes the last generation off too')
})

test('reloadCode: a failing new generation rolls back to the old one, which keeps running', async () => {
  const log: string[] = []
  const { agent, game } = await spawned(generation('good', log))
  const base = agent.memStats()
  const out = await agent.reloadCode(generation('bad', log, { failStart: true }), { generation: 1 })
  assert.equal(out.ok, false)
  assert.match(out.error!, /broken bad/)
  assert.equal(agent.generation, 0)
  assert.equal(agent.definition.skills[0]!.name, 'skill-good')
  assert.equal(out.after.botListeners, base.botListeners)
  assert.equal(out.after.codeListeners, base.codeListeners)
  log.length = 0
  game.bot.emit('health')
  agent.emit('chat', { from: 'Owner', message: 'hi', whisper: false })
  assert.deepEqual(log, ['health good', 'chat good'])
  assert.equal((await agent.act('ping')).message, 'good')
  await agent.stop()
})

test('reloadCode: a long-running action (follow, guard) is started again on the new code', async () => {
  const log: string[] = []
  const { agent } = await spawned(generation('a', log))
  void agent.act('tail', {}, { caller: { kind: 'player', name: 'Owner' } })
  await new Promise(r => setTimeout(r, 20))
  assert.equal(agent.currentAction?.name, 'tail')
  const out = await agent.reloadCode(generation('b', log), { generation: 1 })
  assert.deepEqual(out.resumed, ['tail'])
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(log.filter(l => l.startsWith('tail')), ['tail a', 'tail b'])
  assert.equal(agent.currentAction?.caller.name, 'Owner')
  await agent.stop()
})

test('reloadCode: a job that outlasts the wait is aborted, not left running on old code', async () => {
  const slow = defineAction({ name: 'slow', description: 'test', params: z.object({}), async run ({ signal }) { await new Promise(r => signal.addEventListener('abort', r, { once: true })); return ok('aborted') } })
  const def = (tag: string) => { const d = generation(tag, []); d.skills[0]!.actions!.push(slow); return d }
  const { agent } = await spawned(def('a'))
  void agent.act('slow', {}, { caller: { kind: 'player', name: 'Owner' } })
  await new Promise(r => setTimeout(r, 20))
  const out = await agent.reloadCode(def('b'), { generation: 1, actionWaitMs: 50 })
  assert.equal(out.ok, true)
  assert.equal(out.aborted, 'slow')
  assert.equal(agent.currentAction, null)
  await agent.stop()
})

test('reloadCode with the Minecraft adapter: botListeners and clientListeners (memlog) return to baseline with real reflexes and combat', async () => {
  const bot: any = Object.assign(new EventEmitter(), {
    _client: new EventEmitter(),
    entity: null, entities: {}, players: {}, health: 20, food: 20, username: 'Golem',
    registry: { itemsByName: { shield: { id: 1 } } },
    game: { gameMode: 'survival' }
  })
  const def = () => defineVariant({ name: 'mc-reload', skills: [combat()], brains: [reflexes()] })
  const agent = new Agent(def(), SERVER, { username: 'Golem', owners: ['Owner'], dataDir: join(tmp, `a${n++}`), adapter: () => minecraftView(bot) })
  attachFakeBot(agent, bot)
  assert.equal((await agent.reloadCode(def(), { generation: 1 })).ok, true)
  const base = agent.memStats()
  assert.ok(base.botListeners! > 5, `reflexes and combat listen on the bot (${base.botListeners})`)
  assert.ok(base.clientListeners! > 0)
  for (let g = 2; g <= 5; g++) {
    const out = await agent.reloadCode(def(), { generation: g })
    assert.equal(out.ok, true, out.error ?? '')
    assert.equal(out.after.botListeners, base.botListeners, `botListeners after reload ${g}`)
    assert.equal(out.after.clientListeners, base.clientListeners, `clientListeners after reload ${g}`)
    assert.equal(out.after.codeTimers, base.codeTimers)
  }
  await agent.stop()
})

// ------------------------------------------------------------------ CodeReloader

function reloaderFor (agents: Agent[], defs: (gen: number) => BotDefinition | Error, extra: Partial<ConstructorParameters<typeof CodeReloader>[0]> = {}) {
  const exits: number[] = []
  const r = new CodeReloader({
    root: ROOT,
    agents: () => agents,
    hooks: false,
    importer: async (url) => { const d = defs(generationOf(url)); if (d instanceof Error) throw d; return { default: d } },
    git: async (args) => args[0] === 'rev-parse' ? 'abc1234def' : '',
    watch: () => () => {},
    exit: (code) => { exits.push(code) },
    log: { info () {}, warn () {}, debug () {}, error () {}, trace () {}, child () { return this } } as any,
    ...extra
  })
  for (const a of agents) r.manage(a, join(ROOT, 'variants', 'buddy.ts'))
  return { r, exits }
}

test('reloader: a reload runs at once when quiet and waits for a quiet moment otherwise', async () => {
  const log: string[] = []
  const { agent, game } = await spawned(generation('g0', log))
  const { r } = reloaderFor([agent], g => generation(`g${g}`, log))
  game.calmNow = { ...game.calmNow, airborne: true }
  const waiting = await r.request({ reason: 'test' })
  assert.equal(waiting.ok, true)
  assert.match(waiting.message, /quiet moment.*in the air/)
  assert.equal(agent.generation, 0)
  await r.tick()
  assert.equal(agent.generation, 0, 'still in the air')
  game.calmNow = { ...game.calmNow, airborne: false }
  await r.tick()
  assert.equal(agent.generation, 1)
  assert.equal(r.generation, 1)
  const now = await r.request({ reason: 'again' })
  assert.match(now.message, /reloaded: code generation 2/)
  await agent.stop()
})

test('reloader: force skips the quiet check; a failing import keeps the running generation', async () => {
  const log: string[] = []
  const { agent, game } = await spawned(generation('g0', log))
  const { r } = reloaderFor([agent], g => g === 1 ? new SyntaxError('Unexpected token') : generation(`g${g}`, log))
  game.calmNow = { ...game.calmNow, hostilesNear: 3 }
  const bad = await r.request({ reason: 'test', force: true })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /still on code generation 0.*Unexpected token/)
  assert.equal(agent.generation, 0)
  assert.equal(r.loaded, 1, 'the failed import still counts against the memory bound')
  const good = await r.request({ reason: 'fixed', force: true })
  assert.equal(good.ok, true)
  assert.equal(agent.generation, 2)
  await agent.stop()
})

test('reloader: after reload.maxGenerations it restarts the process once, at a quiet moment', async () => {
  const log: string[] = []
  const { agent, game } = await spawned(generation('g0', log))
  agent.setToggle('reload.maxGenerations', 2)
  const { r, exits } = reloaderFor([agent], g => generation(`g${g}`, log))
  await r.request({ reason: '1' })
  assert.equal(r.restartReason, null)
  await r.request({ reason: '2' })
  assert.match(r.restartReason!, /2 code generations in memory/)
  game.calmNow = { ...game.calmNow, submerged: true }
  await r.tick()
  assert.deepEqual(exits, [], 'not under water')
  game.calmNow = { ...game.calmNow, submerged: false }
  await r.tick()
  assert.deepEqual(exits, [RELOAD_DEFAULTS.restartExitCode])
  await agent.stop()
})

test('reloader: reload.git pulls and reloads when HEAD moves', async () => {
  const log: string[] = []
  const { agent } = await spawned(generation('g0', log))
  agent.setToggle('reload.git', true)
  let head = 'aaaaaaa1'
  const calls: string[] = []
  const { r } = reloaderFor([agent], g => generation(`g${g}`, log), {
    git: async (args) => { calls.push(args.join(' ')); if (args[0] === 'pull') head = 'bbbbbbb2'; return head }
  })
  assert.equal(await r.pullOnce(), true)
  assert.ok(calls.includes('pull --ff-only --quiet'))
  for (let i = 0; i < 20 && agent.generation === 0; i++) await new Promise(res => setTimeout(res, 10))
  assert.equal(agent.generation, 1)
  assert.equal(await r.pullOnce(), false, 'HEAD did not move again')
  await agent.stop()
})

test('reload action: owners only, never an LLM tool, reports when hot reload is off', async () => {
  const { agent } = await spawned(generation('g0', []))
  assert.ok(agent.getAction('reload'))
  assert.ok(!agent.actionCatalog().some(a => a.name === 'reload'), 'not offered to LLMs')
  assert.match((await agent.act('reload', {}, { caller: { kind: 'brain', name: 'llm' } })).message, /only owners/)
  assert.match((await agent.act('reload', {}, { caller: { kind: 'player', name: 'Owner' } })).message, /not available/)
  const { r } = reloaderFor([agent], g => generation(`g${g}`, []))
  assert.match((await agent.act('reload', { status: true }, { caller: { kind: 'player', name: 'Owner' } })).message, /code generation 0/)
  assert.match((await agent.act('reload', {}, { caller: { kind: 'player', name: 'Owner' } })).message, /reloaded/)
  assert.equal(r.generation, 1)
  await agent.stop()
})

// ------------------------------------------------------------------ the lint

test('reload-lint: direct bot.on / setInterval in reloadable code fail, scopes and short waits pass', () => {
  const src = [
    "bot.on('health', f)",
    "client?.on('spawn_entity', g)",
    'const t = setInterval(tick, 100)',
    "scope.on(bot, 'health', f)",
    "this.scope.interval(tick, 100)",
    "await new Promise(r => setTimeout(r, 50))",
    "child.on('close', f) // reload-ok: the process this owns",
    '// bot.on in a comment'
  ].join('\n')
  const hits = lintSource('src/skills/x.ts', src)
  assert.deepEqual(hits.map(h => h.line), [1, 2, 3])
  assert.deepEqual(lintSource('src/llm/p.ts', "// reload-ok-file: owns its children\nchild.on('x', f)"), [])
})

test('reload-lint: the tree is clean', () => {
  assert.deepEqual(lintTree().map(h => `${h.file}:${h.line} ${h.what}`), [])
})

import { quietMoment as qm } from '../src/core/reload/quiet.ts'
test('quiet: a bot in creative is calm while flying (Gex never got a reload)', () => {
  const calm = { airborne: true, submerged: false, burning: false, hostilesNear: 2, invulnerable: true }
  assert.equal(qm({ connected: true, action: null, calm, health: 20, hurtAgoMs: null } as never).quiet, true)
  assert.equal(qm({ connected: true, action: null, calm: { ...calm, invulnerable: false }, health: 20, hurtAgoMs: null } as never).quiet, false)
})
