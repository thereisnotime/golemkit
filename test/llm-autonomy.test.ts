// The LLM brain and autonomy (src/llm/autonomy.ts, docs/guide/autonomy.md#asking-in-chat): the prompt
// mentions it only when available, request_fix is offered only then and only to an owner talking
// in this turn, it reports what happened, and the owner hears how the run ended.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeAgent } from '../src/llm/testing.ts'
import { LlmRuntime } from '../src/llm/runtime.ts'
import { autonomyHostOf, fixReply, type AutonomyHost } from '../src/llm/autonomy.ts'
import type { RunRecord } from '../src/core/autonomy/index.ts'
import type { LlmProvider, TurnInput, TurnResult } from '../src/llm/types.ts'

const dirs: string[] = []
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

class Scripted implements LlmProvider {
  readonly name = 'scripted'
  readonly needsMcp = false
  readonly billing = 'api' as const
  readonly model = 'claude-sonnet-5-5'
  inputs: TurnInput[] = []
  results: { ok: boolean, text: string }[] = []
  tools: string[][] = []
  script: (turn: TurnInput) => Promise<{ name: string, args: unknown } | null>
  constructor (script: Scripted['script']) { this.script = script }
  async check () { return null }
  async run (turn: TurnInput): Promise<TurnResult> {
    this.inputs.push(turn)
    this.tools.push(turn.tools.list().map(t => t.name))
    const call = await this.script(turn)
    if (call) this.results.push(await turn.tools.call(call.name, call.args))
    return { text: '', usage: { inputTokens: 1, outputTokens: 1 } }
  }
}

const rec = (over: Partial<RunRecord> = {}): RunRecord => ({ id: 'r1', startedAt: 0, endedAt: 1, fingerprint: 'manual:x', kind: 'manual', title: 'asked by an owner: x', manual: true, outcome: 'pushed', detail: 'ok', durationMs: 1, commit: 'abcdef1234567', ...over })

class FakeHost implements AutonomyHost {
  settings = { llmRequests: true }
  asked: { note: string, who: string, force?: boolean, evidence?: string[] }[] = []
  state: 'started' | 'queued' | 'paused' | 'refused' = 'started'
  finish!: (r: RunRecord) => void
  llmStatus () { return 'automatic runs on; last 24 h: 1/4 runs' }
  requestFix (note: string, opts: { who: string, force?: boolean, evidence?: string[] }) {
    this.asked.push({ note, ...opts })
    if (this.state === 'paused' || this.state === 'refused') return { state: this.state, message: 'not started: autonomy is paused by an owner' }
    const done = new Promise<RunRecord>(resolve => { this.finish = resolve })
    return { state: this.state, message: this.state === 'started' ? 'started a fix run on: x' : 'queued: waiting for the run going now', done }
  }
}

function setup (host: FakeHost | null, script: Scripted['script'], events = false) {
  const d = mkdtempSync(join(tmpdir(), 'golemkit-llm-autonomy-'))
  dirs.push(d)
  const agent = new FakeAgent({ dataDir: d })
  agent.owners = ['owner']
  const p = new Scripted(script)
  const rt = new LlmRuntime(agent, { provider: p, autonomy: () => host, triggers: { ownersOnly: false, ...(events ? { events: { death: true } } : {}) } })
  return { agent, p, rt }
}

const fixCall = async () => ({ name: 'request_fix', args: { problem: 'stuck on a frozen lake at night, kept retrying a bunker', force: false } })

test('prompt and tools: autonomy is mentioned and request_fix offered only when available', async () => {
  const off = setup(null, async () => null)
  await off.rt.start()
  off.rt.onChat({ from: 'owner', message: 'Buddy fix your code', whisper: false })
  await off.rt.idle()
  assert.doesNotMatch(off.p.inputs[0]!.system, /autonomy/i)
  assert.ok(!off.p.tools[0]!.includes('request_fix'))
  assert.doesNotMatch(off.p.inputs[0]!.userMessage, /## Autonomy/)
  await off.rt.stop()

  const host = new FakeHost()
  const on = setup(host, async () => null)
  await on.rt.start()
  on.rt.onChat({ from: 'owner', message: 'Buddy fix your code, this should not happen', whisper: false })
  await on.rt.idle()
  const sys = on.p.inputs[0]!.system
  assert.match(sys, /your code CAN be fixed/)
  assert.match(sys, /never say you can't change your own code/)
  assert.ok(on.p.tools[0]!.includes('request_fix'))
  assert.ok(!on.p.tools[0]!.includes('autonomy'), 'the ! command stays noTool')
  assert.match(on.p.inputs[0]!.userMessage, /## Autonomy \(fixing your code\)\nautomatic runs on; last 24 h: 1\/4 runs/)
  // a non-owner's turn carries no status line
  on.rt.onChat({ from: 'Steve', message: 'Buddy hi', whisper: false })
  await on.rt.idle()
  assert.doesNotMatch(on.p.inputs[1]!.userMessage, /## Autonomy/)
  await on.rt.stop()
  // the default host is agent.autonomy, and only with autonomy.llmRequests on
  assert.equal(autonomyHostOf({}), null)
  assert.equal(autonomyHostOf({ autonomy: host }), host)
  host.settings.llmRequests = false
  assert.equal(autonomyHostOf({ autonomy: host }), null)
})

test('request_fix: only an owner talking in this turn; evidence and the owner go to the host', async () => {
  const host = new FakeHost()
  const { p, rt } = setup(host, fixCall)
  await rt.start()
  rt.onChat({ from: 'Steve', message: 'Buddy fix your code', whisper: false })
  await rt.idle()
  assert.equal(host.asked.length, 0)
  assert.equal(p.results[0]!.ok, false)
  assert.match(p.results[0]!.text, /only an owner talking to you in this turn/)

  rt.onChat({ from: 'owner', message: 'Buddy fix your code, this should not happen', whisper: true })
  await rt.idle()
  assert.equal(host.asked.length, 1)
  assert.equal(host.asked[0]!.who, 'owner')
  assert.match(host.asked[0]!.note, /frozen lake/)
  assert.ok(host.asked[0]!.evidence!.some(l => /fix your code/.test(l)), 'recent chat goes along as evidence')
  assert.equal(p.results[1]!.ok, true)
  assert.match(p.results[1]!.text, /started a fix run.*whisper the owner the result/)
  await rt.stop()
})

test('request_fix: refused on a goal or event turn (no speaker)', async () => {
  const host = new FakeHost()
  const { p, rt } = setup(host, fixCall, true)
  await rt.start()
  rt.onEvent('death', 'died in lava', 'owner')
  await rt.idle()
  assert.equal(host.asked.length, 0)
  assert.match(p.results[0]!.text, /only an owner/)
  await rt.stop()
})

test('request_fix: the owner is whispered how the run ended (commit, PR, failure)', async () => {
  const host = new FakeHost()
  const { agent, rt } = setup(host, fixCall)
  await rt.start()
  rt.onChat({ from: 'owner', message: 'Buddy fix it', whisper: false })
  await rt.idle()
  host.finish(rec({ pr: 'https://github.com/x/golemkit/pull/9' }))
  await new Promise(r => setTimeout(r, 5))
  const notice = agent.said.find(s => s.to === 'owner')
  assert.ok(notice)
  assert.match(notice.msg, /pushed commit abcdef1234.*golemkit PR https:\/\/github.com\/x\/golemkit\/pull\/9/)
  await rt.stop()
})

test('request_fix replies: queued and paused say so', () => {
  assert.match(fixReply({ state: 'queued', message: 'queued: waiting for the gap between runs: 12 more min' }), /queued: waiting for the gap.*starts by itself/)
  assert.match(fixReply({ state: 'paused', message: 'not started: autonomy is paused by an owner' }), /paused.*nothing was queued/)
  assert.equal(fixReply({ state: 'refused', message: 'not queued: 3 owner requests are already waiting' }), 'not queued: 3 owner requests are already waiting')
})
