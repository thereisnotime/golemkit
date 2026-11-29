// What the LLM brain sends per turn, without calling a model: builds a profile's bot (default
// pax) on a fake world, runs real LlmRuntime turns against a capture provider that executes a
// scripted tool sequence through the real tools, and prints the size of each request part and
// the input over the turn's round trips (each round trip resends everything so far).
//
//   node scripts/llm-context.ts            # profile pax
//   node scripts/llm-context.ts --profile example --json
//
// Token numbers are estimates (src/llm/requestSize.ts). CLI providers add their own overhead on
// top (Claude Code's wrapper around tool definitions, system reminders); compare with the live
// `llm turn:` log lines.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Agent, type BotDefinition } from '../src/core/index.ts'
import { loadProfile } from '../src/core/profile.ts'
import { LlmRuntime } from '../src/llm/runtime.ts'
import { contextFor, disposeContext } from '../src/context/handle.ts'
import { skillTools } from '../src/context/skills.ts'
import type { LlmProvider, TurnInput, TurnResult, ToolSpec } from '../src/llm/types.ts'
import type { Trigger } from '../src/llm/prompt.ts'
import { breakdown, estimateTokens, systemParts, toolsText, userParts, type SimStep } from '../src/llm/requestSize.ts'
import { fakeBot, WORLDS } from '../test/fake-world.ts'
import { attachFakeBot } from '../test/fake-attach.ts'

const { values: args } = parseArgs({ options: { profile: { type: 'string', default: 'pax' }, json: { type: 'boolean', default: false } } })
const ROOT = resolve(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'golemkit-ctx-'))

/** Executes `script` through the real tools and records each request as the provider would build it. */
class CaptureProvider implements LlmProvider {
  readonly name = 'capture'
  readonly billing = 'subscription' as const
  readonly needsMcp = false
  script: { name: string, args: unknown }[] = []
  finalText = ''
  requests: number[] = []
  last: { system: string, user: string, tools: ToolSpec[] } | null = null
  async check (): Promise<string | null> { return null }
  async run (turn: TurnInput): Promise<TurnResult> {
    const tools = turn.tools.list()
    this.last = { system: turn.system, user: turn.userMessage, tools }
    const base = breakdown({ system: turn.system, userMessage: turn.userMessage, tools }).total
    this.requests = [base]
    let transcript = 0
    for (const c of this.script) {
      const r = await turn.tools.call(c.name, c.args)
      transcript += estimateTokens(JSON.stringify({ name: c.name, input: c.args }), 'json') + 12 + estimateTokens(r.text) + 8
      this.requests.push(base + transcript)
    }
    const total = this.requests.reduce((a, b) => a + b, 0)
    return { text: this.finalText, usage: { inputTokens: total, outputTokens: 50 } }
  }
}

async function main (): Promise<void> {
  const prof = loadProfile(args.profile!, join(ROOT, 'profiles'))
  if (!prof) throw new Error(`no profile ${args.profile}`)
  const def = (await import(pathToFileURL(join(ROOT, 'variants', `${prof.profile.variant}.ts`)).href)).default as BotDefinition
  const agent = new Agent(def, { host: 'ctx.invalid', port: 25565, auth: 'offline', version: '1.21.1' }, { ...prof.options, dataDir: join(tmp, 'a'), owners: ['Owner'] } as any)
  attachFakeBot(agent, fakeBot({ ...WORLDS.survivalDay!, username: agent.username }))
  const owner = 'Owner'
  ;(agent as any).isOwner = (p: string) => p === owner
  const ctx = contextFor(agent)
  const provider = new CaptureProvider()
  const s = (agent.settings.llm ?? {}) as Record<string, any>
  const extra = ctx && ctx.pack.skills.length ? skillTools(() => ctx.pack.skills) : []
  const rt = new LlmRuntime(agent as any, {
    provider,
    limits: { ...(s.budget ?? {}) },
    memory: ctx?.pack.memory ? { store: ctx.pack.memory } : {},
    tools: { exclude: ['llm_usage', 'context_status'], extra, selection: s.tools ?? {} },
    goals: s.goals ?? {},
    window: s.window ?? {},
    ...(ctx ? { context: () => ctx.promptContext() } : {})
  } as any)
  // A realistic recent history: an owner conversation with actions in between.
  for (let i = 0; i < 30; i++) {
    rt.memory.push({ kind: 'chat', from: owner, text: `pax can you check the farm and bring me some wheat, message ${i}` })
    rt.memory.push({ kind: 'action', text: `goto (by you) ok: arrived at 560 67 -43 after walking ${i * 3} blocks around the river` })
    rt.memory.push({ kind: 'self', text: `on my way, the farm has ${i} wheat ready` })
  }
  // The live observe() carries brain fields (behaviours, needs, goals, llm) on top of the world.
  const baseObserve = agent.observe.bind(agent)
  ;(agent as any).observe = () => ({
    ...baseObserve(),
    behaviors: { armed: ['keep_fed', 'stay_safe', 'collect_drops', 'keep_tools_upgraded', 'light_home', 'anti_afk'], running: 'collect_drops', lastFailure: 'chop_wood_loop: no natural tree within 32 blocks' },
    needs: [{ need: 'food', level: 'ok' }, { need: 'gear', level: 'low', detail: 'no iron armour; iron ore seen at 610 40 -12' }, { need: 'light', level: 'ok' }],
    places: { home: '560 67 -43', farm: '552 66 -50', pantry: '559 69 -47', mine: '600 40 -10' },
    journal: Array.from({ length: 12 }, (_, i) => `t-${i}m: did something worth noting number ${i} near home`)
  })

  const turns: { name: string, trigger: Trigger, script: { name: string, args: unknown }[], text?: string, goal?: boolean }[] = [
    { name: 'plain chat (final text)', trigger: { kind: 'chat', from: owner, message: "pax how's it going?", whisper: false }, script: [], text: 'All good, just tidying the farm.' },
    { name: 'plain chat (reply tool)', trigger: { kind: 'chat', from: owner, message: 'pax what are you up to?', whisper: false }, script: [{ name: 'reply', args: { text: 'Tending the farm.' } }] },
    { name: 'tool turn (observe, come, reply)', trigger: { kind: 'chat', from: owner, message: 'pax come here', whisper: false }, script: [{ name: 'observe', args: {} }, { name: 'come', args: {} }, { name: 'reply', args: { text: 'coming' } }] },
    { name: 'goal turn (status, gather, update)', goal: true, trigger: { kind: 'goal', reason: 'continue', player: owner }, script: [{ name: 'goal_status', args: {} }, { name: 'gather_materials', args: { template: 'small_house' } }, { name: 'update_goal', args: { done: [1] } }] }
  ]

  const out: Record<string, unknown> = {}
  for (const t of turns) {
    if (t.goal) rt.goals.set('build a small house by the farm', ['gather materials', 'build small_house', 'tell Owner'], owner)
    provider.script = t.script
    provider.finalText = t.text ?? ''
    await rt.runTurn(t.trigger)
    const last = provider.last!
    const b = breakdown({ system: last.system, userMessage: last.user, tools: last.tools })
    out[t.name] = { base: b, requests: provider.requests, totalInput: provider.requests.reduce((a, c) => a + c, 0) }
    if (t === turns[0] || t.goal) {
      out[`${t.name}: system parts`] = systemParts(last.system)
      out[`${t.name}: user parts`] = userParts(last.user)
      out[`${t.name}: largest tools`] = last.tools.map(x => ({ name: x.name, tokens: estimateTokens(toolsText([x]), 'json') })).sort((a, c) => c.tokens - a.tokens).slice(0, 8)
    }
  }
  if (args.json) console.log(JSON.stringify(out, null, 2))
  else print(out)
  disposeContext(agent)
  await rt.stop()
}

function print (out: Record<string, any>): void {
  for (const [name, v] of Object.entries(out)) {
    if (Array.isArray(v)) {
      console.log(`  ${name}`)
      for (const p of v) console.log(`    ${(p.part ?? p.name).padEnd(42)} ${String(p.tokens).padStart(6)} tok${p.chars !== undefined ? `  (${p.chars} chars)` : ''}`)
      continue
    }
    const b = v.base
    console.log(`\n${name}`)
    console.log(`  per request: system ${b.system.tokens} + tools ${b.tools.tokens} (${b.tools.count} tools) + user ${b.user.tokens} = ${b.total} tok`)
    console.log(`  requests: ${v.requests.join(' + ')} = ${v.totalInput} input tok over the turn`)
  }
}

main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => rmSync(tmp, { recursive: true, force: true }))
