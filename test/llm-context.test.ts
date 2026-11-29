// Context management for the LLM brain: the core tool set with find_tool / describe_tool /
// run_tool (src/llm/toolset.ts), the history window, result truncation and transcript
// compaction (src/llm/contextWindow.ts), weighted budgets and lean turns (src/llm/budget.ts),
// and request sizes on the real companion catalog kept within targets (src/llm/requestSize.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { Agent, defineAction, ok, type BotDefinition } from '../src/core/index.ts'
import { loadProfile } from '../src/core/profile.ts'
import { FakeAgent, fakeActions } from '../src/llm/testing.ts'
import { Memory, type MemoryEvent } from '../src/llm/memory.ts'
import { BotTools } from '../src/llm/tools.ts'
import { LlmRuntime } from '../src/llm/runtime.ts'
import { Budget, weighTokens } from '../src/llm/budget.ts'
import { registerAutonomyTools, type AutonomyHost } from '../src/llm/autonomy.ts'
import { compactSchema, searchTools, selectTools, shortText, signature, DEFAULT_CORE } from '../src/llm/toolset.ts'
import { compactTranscript, summarizeEvents, truncateResult, windowEvents } from '../src/llm/contextWindow.ts'
import { breakdown, estimateTokens } from '../src/llm/requestSize.ts'
import type { LlmProvider, ToolSpec, TurnInput, TurnResult } from '../src/llm/types.ts'
import type { Trigger } from '../src/llm/prompt.ts'
import { contextFor, disposeContext } from '../src/context/handle.ts'
import { skillTools } from '../src/context/skills.ts'

const dirs: string[] = []
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'golemkit-llm-ctx-')); dirs.push(d); return d }
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const scope = { maxToolCalls: 10, maxChatMessages: 3 }

const spec = (name: string, description: string, props: Record<string, unknown> = {}, required: string[] = []): ToolSpec =>
  ({ name, description, inputSchema: { type: 'object', properties: props, required } })

// ------------------------------------------------------------------ toolset (pure)

test('shortText cuts at a sentence or word boundary', () => {
  assert.equal(shortText('Short one.', 50), 'Short one.')
  assert.equal(shortText('First sentence here. Second sentence that is long.', 30), 'First sentence here.')
  assert.match(shortText('one two three four five six seven eight', 20), /^one two three four\.\.\.$/)
})

test('signature and compactSchema', () => {
  const t = spec('chop_tree', 'Chop trees.', { count: { type: 'integer' }, kind: { type: 'string', enum: ['oak', 'birch'] }, at: { type: 'array', items: { type: 'number' } } }, ['count'])
  assert.equal(signature(t), 'chop_tree(count: integer, kind?: oak|birch, at?: number[])')
  const s = compactSchema({ type: 'object', properties: { a: { type: 'string', description: 'x'.repeat(200) } } }, 50) as any
  assert.ok(s.properties.a.description.length <= 53)
})

test('searchTools ranks name matches over description matches', () => {
  const cat = [spec('build', 'Build a structure from a blueprint.'), spec('chop_tree', 'Chop trees for logs.'), spec('start_farm', 'Plant a wheat farm.'), spec('blueprint_pick', 'Pick a blueprint for a request.')]
  assert.deepEqual(searchTools(cat, 'chop some trees').map(t => t.name), ['chop_tree'])
  assert.equal(searchTools(cat, 'blueprint')[0]!.name, 'blueprint_pick')
  assert.equal(searchTools(cat, 'farms')[0]!.name, 'start_farm')
  assert.deepEqual(searchTools(cat, 'hi there'), [])
  assert.deepEqual(searchTools(cat, 'a wheat thing', 10, 2), [], 'one description word is below a min score of 2')
})

test('selectTools: core mode lists builtins, core actions and meta tools; all mode lists everything', () => {
  const builtins = [spec('observe', 'Look.'), spec('recent_chat', 'Chat.')]
  const actions = [spec('come', 'Come.'), spec('jump', 'Jump.'), spec('build', 'B'.repeat(900))]
  const meta = [spec('find_tool', 'Find.'), spec('run_tool', 'Run.')]
  const core = selectTools(builtins, actions, meta).map(t => t.name)
  assert.deepEqual(core, ['observe', 'come', 'build', 'find_tool', 'run_tool'])
  assert.ok(selectTools(builtins, actions, meta).find(t => t.name === 'build')!.description.length <= 243)
  assert.deepEqual(selectTools(builtins, actions, meta, { mode: 'all' }).map(t => t.name), ['observe', 'recent_chat', 'come', 'jump', 'build'])
  assert.deepEqual(selectTools(builtins, actions, meta, { core: ['jump'] }).map(t => t.name), ['observe', 'jump', 'find_tool', 'run_tool'])
  assert.ok(DEFAULT_CORE.includes('stop'))
})

// ------------------------------------------------------------------ BotTools in core mode

function tools () {
  const agent = new FakeAgent({
    dataDir: tmp(),
    actions: [
      ...fakeActions(),
      defineAction({ name: 'dump', description: 'Return a lot of text.', params: z.object({}), exclusive: false, run: () => ok('A'.repeat(5000) + 'END') }),
      defineAction({ name: 'reload', description: 'Owner chat command only.', params: z.object({}), noTool: true, run: () => ok('reloaded') })
    ]
  })
  agent.owners = ['owner']
  const t = new BotTools(agent, new Memory(agent.storage), { startGraceMs: 30, actionTimeoutMs: 500 })
  return { agent, t }
}

test('core mode: unlisted actions run through run_tool and are recorded under their own name', async () => {
  const { agent, t } = tools()
  const names = t.list().map(x => x.name)
  assert.ok(names.includes('come') && names.includes('find_tool') && names.includes('run_tool') && names.includes('describe_tool'))
  assert.ok(!names.includes('jump'), 'jump is not core')
  assert.ok(!names.includes('recent_chat'), 'history is in the message')
  const s = t.begin({ ...scope, player: 'Steve' })
  const r = await t.call('run_tool', { name: 'jump', args: {} })
  assert.equal(r.ok, true)
  assert.match(r.text, /jumped/)
  assert.equal(s.calls[0]!.name, 'jump')
  assert.equal(agent.calls[0]!.name, 'jump')
  assert.equal((await t.call('run_tool', { name: 'run_tool', args: {} })).ok, false)
  assert.equal((await t.call('run_tool', { name: 'find_tool', args: {} })).ok, false)
  assert.equal((await t.call('run_tool', {})).ok, false)
  // a hidden builtin is still reachable
  assert.equal((await t.call('run_tool', { name: 'recent_chat', args: {} })).ok, true)
  t.end()
})

test('core mode: run_tool counts toward the per-turn tool limit', async () => {
  const { t } = tools()
  t.begin({ ...scope, maxToolCalls: 1 })
  assert.equal((await t.call('run_tool', { name: 'jump' })).ok, true)
  assert.match((await t.call('run_tool', { name: 'jump' })).text, /tool call limit/)
  t.end()
})

test('noTool commands stay out of reach, also through run_tool and find_tool', async () => {
  const { t } = tools()
  t.begin(scope)
  assert.match((await t.call('run_tool', { name: 'reload' })).text, /unknown tool/)
  assert.doesNotMatch((await t.call('find_tool', {})).text, /reload/)
  t.end()
})

test('find_tool and describe_tool', async () => {
  const { t } = tools()
  t.begin(scope)
  const f = await t.call('find_tool', { query: 'jump once' })
  assert.match(f.text, /\[run_tool\] jump\(\): Jump once/)
  assert.match((await t.call('find_tool', {})).text, /jump/)
  const d = await t.call('describe_tool', { name: 'follow' })
  assert.match(d.text, /follow\(player\?: string, distance\?: number\)/)
  assert.match(d.text, /schema: \{/)
  t.end()
})

test('per-turn hints list matching unlisted tools only', () => {
  const { t } = tools()
  assert.deepEqual(t.hintsFor('how are you?'), [])
  assert.match(t.hintsFor('can you jump for me')[0] ?? '', /^jump\(\)/)
  assert.deepEqual(t.hintsFor('come here'), [], 'come is listed already')
  t.configureSelection({ mode: 'all' })
  assert.deepEqual(t.hintsFor('jump'), [])
})

test('owner-only request_fix stays gated when called through run_tool', async () => {
  const { t } = tools()
  const asked: string[] = []
  const host: AutonomyHost = { settings: { llmRequests: true }, llmStatus: () => '', requestFix: (note) => { asked.push(note); return { state: 'queued', message: 'queued' } } }
  registerAutonomyTools(t, { host: () => host, isOwner: p => p === 'owner', whisper: () => {}, evidence: () => [] })
  t.begin({ ...scope, speaker: 'stranger', player: 'stranger' })
  const r = await t.call('run_tool', { name: 'request_fix', args: { problem: 'the bot keeps walking into lava' } })
  assert.equal(r.ok, false)
  assert.equal(asked.length, 0)
  t.end()
  t.begin({ ...scope, speaker: 'owner', player: 'owner' })
  assert.equal((await t.call('request_fix', { problem: 'the bot keeps walking into lava' })).ok, true)
  t.end()
})

test('long results are cut to head and tail, and fetch_result reads the rest', async () => {
  const { t } = tools()
  t.begin(scope)
  const r = await t.call('run_tool', { name: 'dump' })
  assert.ok(r.text.length <= 2100, `cut: ${r.text.length}`)
  assert.match(r.text, /END$/, 'tail kept')
  const id = Number(/fetch_result id=(\d+)/.exec(r.text)![1])
  const f1 = await t.call('fetch_result', { id })
  assert.match(f1.text, /more chars; fetch_result id=\d+ offset=4000/)
  const f2 = await t.call('fetch_result', { id, offset: 4000 })
  assert.match(f2.text, /END$/)
  assert.equal((await t.call('fetch_result', { id: 999 })).ok, false)
  t.end()
})

// ------------------------------------------------------------------ history window and transcript (pure)

const ev = (i: number, kind: MemoryEvent['kind'] = 'chat', text = `message number ${i} with some words in it`): MemoryEvent =>
  ({ at: Date.UTC(2026, 10, 29, 12, 0, i), kind, from: kind === 'chat' ? 'Owner' : undefined, text })

test('windowEvents keeps the newest events within the token budget, at least a few', () => {
  const events = Array.from({ length: 100 }, (_, i) => ev(i))
  const { kept, dropped } = windowEvents(events, 200)
  assert.equal(kept.length + dropped.length, 100)
  assert.equal(kept.at(-1), events.at(-1))
  assert.ok(kept.length < 20 && kept.length >= 4)
  assert.equal(windowEvents(events.slice(0, 3), 200).dropped.length, 0)
  assert.equal(windowEvents(events, 0).kept.length, 4, 'minEvents even with no budget')
})

test('summarizeEvents folds dropped events into one short line', () => {
  const s = summarizeEvents([ev(1), ev(2, 'action', 'goto (by you) failed: stuck'), ev(3, 'action', 'goto (by you) ok: arrived'), ev(4, 'self', 'on my way'), ev(5, 'chat', 'bring wheat')])
  assert.match(s, /^5 earlier lines: talked with Owner \(2\)/)
  assert.match(s, /last asked: "bring wheat"/)
  assert.match(s, /goto x2 \(1 failed\)/)
  assert.equal(summarizeEvents([]), '')
  assert.ok(summarizeEvents(Array.from({ length: 50 }, (_, i) => ev(i, 'chat', 'x'.repeat(300))), 200).length <= 200)
})

test('truncateResult keeps head and tail with a handle', () => {
  const text = 'H'.repeat(3000) + 'T'.repeat(3000)
  const out = truncateResult(text, 1000, 7)
  assert.ok(out.length <= 1000)
  assert.ok(out.startsWith('HHH') && out.endsWith('TTT'))
  assert.match(out, /5000 chars cut; fetch_result id=7/)
  assert.equal(truncateResult('short', 1000), 'short')
})

test('compactTranscript drops stale snapshots, cuts old results, bounds the total', () => {
  const big = 'x'.repeat(3000)
  const out = compactTranscript([
    { name: 'observe', text: big },
    { name: 'come', text: big },
    { name: 'observe', text: big },
    { name: 'craft', text: 'ok' },
    { name: 'goto', text: big }
  ])
  assert.match(out[0]!, /older observe result dropped/)
  assert.ok(out[1]!.length <= 300, 'old result cut')
  assert.equal(out[2], big, 'latest snapshot kept')
  assert.equal(out[4], big, 'newest kept')
  const many = compactTranscript(Array.from({ length: 30 }, (_, i) => ({ name: `a${i}`, text: 'y'.repeat(1000) })), { keepFull: 30, maxTotalChars: 8000 })
  assert.ok(many.reduce((a, s) => a + s.length, 0) <= 8000 + 1000)
  assert.equal(many.at(-1)!.length, 1000)
})

// ------------------------------------------------------------------ budget

test('weighTokens counts cache reads at their weight', () => {
  assert.equal(weighTokens({ inputTokens: 197_000, outputTokens: 352, cacheReadTokens: 188_000 }), 9000 + 18_800 + 352)
  assert.equal(weighTokens({ inputTokens: 1000, outputTokens: 0, cacheReadTokens: 1000 }, 1), 1000)
  assert.equal(weighTokens({ inputTokens: 1000, outputTokens: 0, cacheWriteTokens: 1000 }, 0.1, 1.25), 1250)
})

test('budget pressure and lean mode', () => {
  let now = 0
  const b = new Budget({ tokensPerHour: 10_000, turnsPerHour: 0, usdPerHour: 0, usdPerDay: 0 }, { now: () => now })
  assert.equal(b.lean, false)
  b.record({ inputTokens: 60_000, outputTokens: 0, cacheReadTokens: 60_000 }) // 6000 weighted
  assert.equal(b.blocked(), null)
  assert.ok(Math.abs(b.pressure() - 0.6) < 1e-9)
  assert.equal(b.lean, false)
  b.record({ inputTokens: 1000, outputTokens: 500 })
  assert.equal(b.lean, true)
  b.configure({ degradeAt: 1 })
  assert.equal(b.lean, false)
  now += 3_600_001
  assert.equal(b.pressure(), 0)
})

class Capture implements LlmProvider {
  readonly name = 'capture'
  readonly billing = 'subscription' as const
  readonly needsMcp = false
  inputs: TurnInput[] = []
  script: { name: string, args: unknown }[] = []
  usage = { inputTokens: 100, outputTokens: 10 }
  text = ''
  requests: number[] = []
  async check () { return null }
  async run (turn: TurnInput): Promise<TurnResult> {
    this.inputs.push(turn)
    const base = breakdown({ system: turn.system, userMessage: turn.userMessage, tools: turn.tools.list() }).total
    this.requests = [base]
    let transcript = 0
    for (const c of this.script) {
      const r = await turn.tools.call(c.name, c.args)
      transcript += estimateTokens(JSON.stringify(c), 'json') + 12 + estimateTokens(r.text) + 8
      this.requests.push(base + transcript)
    }
    return { text: this.text, usage: this.usage }
  }
}

test('near the budget turns run lean: fewer steps, shorter history, a note; refused only at the limit', async () => {
  const p = new Capture()
  const agent = new FakeAgent({ dataDir: tmp() })
  const rt = new LlmRuntime(agent, { provider: p, limits: { tokensPerHour: 10_000, turnsPerHour: 0, maxTurns: 20, maxToolCalls: 30 } })
  for (let i = 0; i < 60; i++) rt.memory.push({ kind: 'chat', from: 'Steve', text: `line ${i} ${'words '.repeat(10)}` })
  await rt.runTurn({ kind: 'chat', from: 'Steve', message: 'hi Buddy', whisper: false })
  const normal = p.inputs[0]!
  assert.equal(normal.maxTurns, 20)
  assert.doesNotMatch(normal.userMessage, /Running low/)
  rt.budget.record({ inputTokens: 7500, outputTokens: 0 })
  await rt.runTurn({ kind: 'chat', from: 'Steve', message: 'hi Buddy', whisper: false })
  const lean = p.inputs[1]!
  assert.equal(lean.maxTurns, 4)
  assert.match(lean.userMessage, /Running low on thinking budget/)
  assert.ok(lean.userMessage.length < normal.userMessage.length, 'shorter message')
  rt.budget.record({ inputTokens: 5000, outputTokens: 0 })
  const r = await rt.runTurn({ kind: 'chat', from: 'Steve', message: 'hi Buddy', whisper: false })
  assert.match(r.skipped ?? '', /token budget/)
  await rt.stop()
})

// ------------------------------------------------------------------ request sizes on the real companion

const ROOT = resolve(import.meta.dirname, '..')

async function paxRuntime (selection: Record<string, unknown> = {}) {
  const prof = loadProfile('pax', join(ROOT, 'profiles'))!
  const def = (await import(pathToFileURL(join(ROOT, 'variants', `${prof.profile.variant}.ts`)).href)).default as BotDefinition
  const agent = new Agent(def, { host: 'size.invalid', port: 25565, auth: 'offline', version: '1.21.1' }, { ...prof.options, dataDir: tmp(), owners: ['Owner'] } as any)
  ;(agent as any).isOwner = (p: string) => p === 'Owner'
  ;(agent as any).say = () => {}
  ;(agent as any).whisper = () => {}
  // a live-sized observation (brain fields on top of the world), over the 2400-char cap
  ;(agent as any).observe = () => ({ position: '560 67 -43', health: 20, food: 18, inventory: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`item_${i}`, i])), journal: Array.from({ length: 30 }, (_, i) => `t-${i}m: something happened near home number ${i}`) })
  const ctx = contextFor(agent)
  const p = new Capture()
  const s = (agent.settings.llm ?? {}) as Record<string, any>
  const rt = new LlmRuntime(agent as any, {
    provider: p,
    limits: { ...(s.budget ?? {}) },
    tools: { exclude: ['llm_usage', 'context_status'], extra: ctx && ctx.pack.skills.length ? skillTools(() => ctx.pack.skills) : [], selection },
    goals: s.goals ?? {},
    ...(ctx ? { context: () => ctx.promptContext() } : {})
  })
  return { rt, p, agent, done: async () => { await rt.stop(); disposeContext(agent) } }
}

const chat = (message: string): Trigger => ({ kind: 'chat', from: 'Owner', message, whisper: false })

test('request size targets on the pax companion: chat < 15k, tool turn < 30k, no growth', async () => {
  const { rt, p, done } = await paxRuntime()
  // plain chat answered with final text: one request
  p.script = []
  p.text = 'all good'
  await rt.runTurn(chat("pax how's it going?"))
  const chatTotal = p.requests.reduce((a, b) => a + b, 0)
  assert.ok(chatTotal < 15_000, `plain chat ${chatTotal}`)
  assert.ok(breakdown({ system: p.inputs[0]!.system, userMessage: '', tools: p.inputs[0]!.tools.list() }).tools.count < 40)
  // chat with the reply tool: two requests
  p.script = [{ name: 'reply', args: { text: 'fine' } }]
  await rt.runTurn(chat('pax what are you doing?'))
  const replyTotal = p.requests.reduce((a, b) => a + b, 0)
  assert.ok(replyTotal < 15_000, `reply chat ${replyTotal}`)
  // a typical tool turn: look, act, answer
  p.script = [{ name: 'observe', args: {} }, { name: 'run_tool', args: { name: 'chop_tree', args: {} } }, { name: 'reply', args: { text: 'done' } }]
  await rt.runTurn(chat('pax chop some trees'))
  const toolTotal = p.requests.reduce((a, b) => a + b, 0)
  assert.ok(toolTotal < 30_000, `tool turn ${toolTotal}`)
  assert.match(p.inputs.at(-1)!.userMessage, /Tools that may fit[\s\S]*chop_tree\(/, 'chop_tree suggested')
  // a long conversation: the request size stops growing once the window is full
  p.script = []
  const sizes: number[] = []
  for (let i = 0; i < 60; i++) {
    rt.memory.push({ kind: 'action', text: `goto (by you) ok: arrived at ${i} 64 ${i} after a long walk around the river and the hills` })
    await rt.runTurn(chat(`pax message ${i}: tell me about the farm and what you saw on the way, in detail please`))
    sizes.push(p.requests[0]!)
  }
  assert.ok(Math.max(...sizes.slice(30)) <= Math.max(...sizes.slice(0, 30)) + 100, `no growth once the window is full: ${sizes.join(' ')}`)
  assert.ok(Math.max(...sizes) < 9000, `max request ${Math.max(...sizes)}`)
  await done()
})

test('mode all keeps the full catalog listed (opt-out)', async () => {
  const { rt, p, done } = await paxRuntime({ mode: 'all' })
  p.text = 'hi'
  await rt.runTurn(chat('pax hi'))
  const tools = p.inputs[0]!.tools.list()
  assert.ok(tools.length > 100)
  assert.ok(!tools.some(t => t.name === 'run_tool'))
  assert.doesNotMatch(p.inputs[0]!.system, /find_tool/)
  await done()
})
