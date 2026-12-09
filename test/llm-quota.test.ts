// Provider quota pauses are tied to the account they were hit on (src/llm/account.ts, runtime.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeAgent } from '../src/llm/testing.ts'
import { LlmRuntime } from '../src/llm/runtime.ts'
import { accountFingerprint, fingerprint, quotaState, readQuotaPause } from '../src/llm/account.ts'
import { ClaudeSubscriptionProvider } from '../src/llm/providers/claude.ts'
import { llmAction } from '../src/brains/llm.ts'
import { ProviderError, type LlmProvider, type TurnInput, type TurnResult } from '../src/llm/types.ts'

const dirs: string[] = []
function tmp (): string {
  const d = mkdtempSync(join(tmpdir(), 'golemkit-quota-'))
  dirs.push(d)
  return d
}
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const WEEKLY = "You've hit your weekly limit · resets 12pm (Europe/Sofia)"

class AccountProvider implements LlmProvider {
  readonly name = 'claude-subscription'
  readonly needsMcp = false
  readonly billing = 'subscription' as const
  account = 'aaaaaaaaaaaa'
  fail: string | null = null
  turns = 0
  async check () { return null }
  accountId () { return this.account }
  async run (_turn: TurnInput): Promise<TurnResult> {
    this.turns++
    if (this.fail) throw new ProviderError(this.name, this.fail)
    return { text: 'ok' }
  }
}

function setup () {
  const agent = new FakeAgent({ dataDir: tmp() })
  const provider = new AccountProvider()
  let resumed = 0
  const make = () => new LlmRuntime(agent, { provider, retry: { attempts: 0, backoffMs: [0, 0] }, onResume: () => { resumed++ } })
  return { agent, provider, make, resumed: () => resumed }
}

async function hitQuota (rt: LlmRuntime, provider: AccountProvider) {
  provider.fail = WEEKLY
  rt.onChat({ from: 'Steve', message: 'hi', whisper: true })
  await rt.idle()
  provider.fail = null
}

test('fingerprints: 12 hex chars, never the credential, stable per account', () => {
  const token = 'sk-ant-oat01-secret-token-value'
  const f = fingerprint(token)
  assert.match(f, /^[0-9a-f]{12}$/)
  assert.ok(!token.includes(f) && !f.includes('secret'))
  assert.equal(accountFingerprint('claude-subscription', token, '/p'), f, 'the token wins over the profile')
  assert.notEqual(accountFingerprint('claude-subscription', undefined, '/a'), accountFingerprint('claude-subscription', undefined, '/b'))
  assert.notEqual(accountFingerprint('codex'), accountFingerprint('claude-subscription'))
})

test('stored pause: old plain numbers have no account; states', () => {
  const now = 1_000_000
  assert.deepEqual(readQuotaPause(now + 5), { until: now + 5, account: null })
  assert.deepEqual(readQuotaPause({ until: now + 5, account: 'abc' }), { until: now + 5, account: 'abc' })
  assert.equal(readQuotaPause('junk'), null)
  assert.equal(readQuotaPause(undefined), null)
  assert.equal(quotaState(null, 'abc', now), 'none')
  assert.equal(quotaState({ until: now - 1, account: 'abc' }, 'abc', now), 'expired')
  assert.equal(quotaState({ until: now + 1, account: 'abc' }, 'abc', now), 'active')
  assert.equal(quotaState({ until: now + 1, account: 'xyz' }, 'abc', now), 'other')
  assert.equal(quotaState({ until: now + 1, account: null }, 'abc', now), 'unknown')
})

test('claude-subscription accountId follows the token file, without exposing the token', () => {
  const saved = process.env.CLAUDE_CODE_OAUTH_TOKEN
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  try {
    const dir = tmp()
    const file = join(dir, '.env')
    writeFileSync(file, 'TOKEN_A=first-secret\nTOKEN_B=second-secret\n')
    const a = new ClaudeSubscriptionProvider({ oauthTokenVar: 'TOKEN_A', oauthTokenFile: file, login: join(dir, 'auth') })
    const b = new ClaudeSubscriptionProvider({ oauthTokenVar: 'TOKEN_B', oauthTokenFile: file, login: join(dir, 'auth') })
    assert.equal(a.accountId(), fingerprint('first-secret'))
    assert.notEqual(a.accountId(), b.accountId())
    writeFileSync(file, 'TOKEN_A=rotated-secret\n')
    assert.equal(a.accountId(), fingerprint('rotated-secret'), 'read again on every call')
    const login = new ClaudeSubscriptionProvider({ login: join(dir, 'auth') })
    assert.equal(login.accountId(), accountFingerprint('claude-subscription', undefined, join(dir, 'auth')))
  } finally {
    if (saved !== undefined) process.env.CLAUDE_CODE_OAUTH_TOKEN = saved
  }
})

test('a quota error pauses the account that hit it and survives a restart on the same account', async () => {
  const { agent, provider, make } = setup()
  const rt = make()
  await rt.start()
  await hitQuota(rt, provider)
  assert.match(rt.blockedReason() ?? '', /provider quota used up until/)
  const stored = agent.storage.get<{ until: number, account: string }>('llm.quotaUntil')
  assert.equal(stored?.account, 'aaaaaaaaaaaa')
  assert.ok(stored!.until > Date.now())
  await rt.stop()

  const again = make()
  await again.start()
  assert.match(again.blockedReason() ?? '', /provider quota/, 'same account: still paused')
  const before = provider.turns
  again.onChat({ from: 'Alex', message: 'hi', whisper: true })
  await again.idle()
  assert.equal(provider.turns, before, 'no turn sent while paused')
  await again.stop()
})

test('switching account clears the pause at startup', async () => {
  const { agent, provider, make } = setup()
  const rt = make()
  await rt.start()
  await hitQuota(rt, provider)
  await rt.stop()

  provider.account = 'bbbbbbbbbbbb'
  const next = make()
  await next.start()
  assert.equal(next.blockedReason(), null)
  assert.equal(agent.storage.get('llm.quotaUntil'), undefined, 'stale pause deleted')
  next.onChat({ from: 'Alex', message: 'hi', whisper: true })
  await next.idle()
  assert.equal(agent.said.at(-1)?.msg, 'ok', 'the new account answers')
  await next.stop()
})

test('an old plain-number pause is dropped as an unknown account', async () => {
  const { agent, make } = setup()
  agent.storage.set('llm.quotaUntil', Date.now() + 3_600_000)
  const rt = make()
  await rt.start()
  assert.equal(rt.blockedReason(), null)
  assert.equal(agent.storage.get('llm.quotaUntil'), undefined)
  await rt.stop()
})

test('a token change while running lifts the pause before the next turn, no restart', async () => {
  const { agent, provider, make, resumed } = setup()
  const rt = make()
  await rt.start()
  await hitQuota(rt, provider)
  assert.ok(rt.blockedReason())
  provider.account = 'cccccccccccc'
  assert.equal(rt.blockedReason(), null, 'checked against the account in use now')
  assert.equal(resumed(), 1, 'NPC mode is told the brain is back')
  assert.equal(agent.storage.get('llm.quotaUntil'), undefined)
  rt.onChat({ from: 'Alex', message: 'hi again', whisper: true })
  await rt.idle()
  assert.equal(agent.said.at(-1)?.msg, 'ok')
  await rt.stop()
})

test('!llm: owners only, never an LLM tool; resume lifts the pause', async () => {
  assert.equal(llmAction.noTool, true)
  const agent = new FakeAgent({ dataDir: tmp() })
  agent.owners = ['owner']
  const call = async (params: Record<string, unknown>, caller: { kind: string, name: string }) => {
    const r = await llmAction.run({ agent, caller } as any, params as any)
    return typeof r === 'string' ? r : (r as { message: string }).message
  }
  assert.match(await call({ cmd: 'resume' }, { kind: 'brain', name: 'llm' }), /only owners/)
  assert.match(await call({ cmd: 'resume' }, { kind: 'player', name: 'Stranger' }), /only owners/)
  assert.match(await call({ cmd: 'resume' }, { kind: 'player', name: 'Owner' }), /no LLM brain/)

  const { provider, make } = setup()
  const rt = make()
  await rt.start()
  await hitQuota(rt, provider)
  assert.ok(rt.blockedReason())
  assert.match(rt.status(), /account aaaaaaaaaaaa: provider quota used up/)
  assert.equal(rt.liftQuota('resumed by Owner'), true)
  assert.equal(rt.blockedReason(), null)
  assert.equal(rt.liftQuota('again'), false, 'nothing left to lift')
  await rt.stop()
})

test('quotaUntil: a weekly limit with a date', async () => {
  const { quotaUntil } = await import('../src/llm/runtime.ts')
  const now = new Date(2026, 11, 7, 15, 24).getTime()
  const t = quotaUntil("claude-subscription: turn failed: You've hit your weekly limit · resets Dec 11, 3am (Europe/Sofia)", now)!
  const d = new Date(t)
  assert.deepEqual([d.getMonth(), d.getDate(), d.getHours()], [11, 11, 3])
})

test('llm.enabled false: no turns, blockedReason says so, and it comes back live', async () => {
  const { agent, provider } = setup()
  const rt = new LlmRuntime(agent, { provider, enabled: false, retry: { attempts: 0, backoffMs: [0, 0] } })
  assert.match(rt.blockedReason() ?? '', /switched off/)
  rt.onChat({ from: 'Steve', message: 'hi', whisper: true })
  await rt.idle()
  assert.equal(provider.turns, 0, 'no provider call while off')
  rt.applySettings({ enabled: true })
  assert.equal(rt.blockedReason(), null)
  rt.onChat({ from: 'Alex', message: 'hi', whisper: true })
  await rt.idle()
  assert.equal(provider.turns, 1)
  rt.applySettings({ enabled: false })
  assert.match(rt.blockedReason() ?? '', /switched off/)
  await rt.stop()
})
