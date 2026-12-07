// Owner and target presence (pe4ka, 2026-12-07: "he needs to be aware of when his target or master
// leaves the server"): the pure planner, the Presence tracker, the agent stopping actions about a
// player who left and holding whispers for them, and goals counting "on my own" from the leave.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import {
  Agent, Storage, Presence, defineVariant, defineAction, ok, sleep, KNOWN_CAPABILITIES,
  actionTarget, awayReport, chatRoute, endsWithLeave, fmtAway, holdLine, onlineIn, ownerFacts, resolveOnline,
  type Capability, type GameAdapter, type AdapterEvents
} from '../src/core/index.ts'
import { GoalStore, continuationDecision, resolveGoalOptions } from '../src/llm/goals.ts'

const dirs: string[] = []
function tmp (): string {
  const d = mkdtempSync(join(tmpdir(), 'golemkit-presence-'))
  dirs.push(d)
  return d
}
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

// ---------------------------------------------------------------- planner

test('presence plan: names resolve case-insensitively and by a unique prefix', () => {
  assert.equal(resolveOnline(['Pax', 'pe4ka'], 'PE4KA'), 'pe4ka')
  assert.equal(resolveOnline(['Pax', 'pe4ka'], 'pe4'), 'pe4ka')
  assert.equal(resolveOnline(['pe4ka', 'pe4kb'], 'pe4'), null)
  assert.equal(resolveOnline(null, 'pe4ka'), undefined)
  assert.equal(onlineIn(['Pax'], 'pe4ka'), false)
  assert.equal(onlineIn(undefined, 'pe4ka'), null)
})

test('presence plan: the action target is params.player, else the player it runs for, only when declared', () => {
  assert.equal(actionTarget(true, { player: 'Bob' }, 'pe4ka'), 'Bob')
  assert.equal(actionTarget(true, {}, 'pe4ka'), 'pe4ka')
  assert.equal(actionTarget(true, { player: '  ' }, 'pe4ka'), 'pe4ka')
  assert.equal(actionTarget(false, { player: 'Bob' }, 'pe4ka'), undefined)
  assert.equal(actionTarget(undefined, {}, 'pe4ka'), undefined)
})

test('presence plan: a leave ends actions about that player, or a short name nobody online still answers to', () => {
  assert.ok(endsWithLeave('PE4KA', 'pe4ka', ['Pax']))
  assert.ok(endsWithLeave('pe4', 'pe4ka', ['Pax']))
  assert.ok(!endsWithLeave('pe4', 'pe4ka', ['Pax', 'pe4kb']))
  assert.ok(!endsWithLeave('Bob', 'pe4ka', ['Bob']))
  assert.ok(!endsWithLeave(undefined, 'pe4ka', []))
})

test('presence plan: lines to offline players are held for owners, dropped for others, sent when online or unknown', () => {
  assert.equal(chatRoute({ online: true, owner: false }), 'send')
  assert.equal(chatRoute({ online: null, owner: false }), 'send')
  assert.equal(chatRoute({ online: false, owner: true }), 'hold')
  assert.equal(chatRoute({ online: false, owner: false }), 'drop')
  assert.equal(chatRoute({ online: false, owner: false, hold: true }), 'hold')
  assert.equal(chatRoute({ online: false, owner: true, hold: false }), 'drop')
})

test('presence plan: held lines dedupe, keep the newest per player and forget old ones', () => {
  let held = holdLine([], { to: 'pe4ka', text: 'a', at: 0 })
  held = holdLine(held, { to: 'Bob', text: 'x', at: 1 })
  held = holdLine(held, { to: 'PE4KA', text: 'a', at: 2 })
  assert.deepEqual(held.map(h => h.text), ['x', 'a'])
  for (let i = 0; i < 10; i++) held = holdLine(held, { to: 'pe4ka', text: `n${i}`, at: 10 + i }, { perPlayer: 3 })
  assert.deepEqual(held.filter(h => h.to.toLowerCase() === 'pe4ka').map(h => h.text), ['n7', 'n8', 'n9'])
  assert.ok(held.some(h => h.to === 'Bob'))
  held = holdLine(held, { to: 'pe4ka', text: 'late', at: 90_000_000 })
  assert.deepEqual(held.map(h => h.text), ['late'])
})

test('presence plan: the away report is one short line, newest first, with a count of the rest', () => {
  assert.equal(awayReport([], 600_000), null)
  const r = awayReport(['one', 'two', 'two', 'three', 'four'], 40 * 60_000)!
  assert.equal(r, 'while you were away (40 min): four | three | two (+1 more)')
  const long = awayReport(['x'.repeat(200)], undefined)!
  assert.ok(long.startsWith('while you were away: ') && long.endsWith('...') && long.length < 120)
  assert.equal(fmtAway(30_000), '1 min')
  assert.equal(fmtAway(135 * 60_000), '2 h 15 min')
  assert.equal(fmtAway(9 * 3_600_000), '9 h')
})

test('presence plan: owner facts say who is online and how long ago the others left', () => {
  const left = (n: string) => n === 'pe4ka' ? { name: 'pe4ka', at: 0 } : undefined
  assert.deepEqual(ownerFacts(['pe4ka', 'robin'], ['Robin', 'Pax'], left, 12 * 60_000), [
    { name: 'pe4ka', online: false, leftMinutesAgo: 12 },
    { name: 'Robin', online: true }
  ])
  assert.deepEqual(ownerFacts(['pe4ka'], null, left, 0), [{ name: 'pe4ka', online: true }])
})

// ---------------------------------------------------------------- tracker

test('presence: leave, hold, return with a report that includes the reporters', () => {
  let now = 1_000_000
  let players: string[] = ['Pax', 'pe4ka']
  const host = { owners: ['pe4ka'], storage: new Storage(tmp()), inSession: true, adapter: { players: () => players } }
  const p = new Presence(host, () => now)
  assert.equal(p.isOnline('pe4ka'), true)
  players = ['Pax']
  p.left('pe4ka')
  assert.equal(p.isOnline('pe4ka'), false)
  assert.equal(p.ownerFacts()[0]!.online, false)
  p.hold('pe4ka', 'I died at 1 2 3: zombie')
  now += 30 * 60_000
  const off = p.addReporter(name => name === 'pe4ka' ? 'goal "house" 2/4 steps, still on it' : null)
  players = ['Pax', 'pe4ka']
  p.joined('pe4ka')
  assert.equal(p.lastAway('pe4ka'), 30 * 60_000)
  assert.equal(p.leftAt('pe4ka'), undefined)
  assert.equal(p.takeReport('pe4ka'), 'while you were away (30 min): I died at 1 2 3: zombie | goal "house" 2/4 steps, still on it')
  assert.equal(p.heldFor('pe4ka').length, 0)
  // only the reporter: a line after a real absence, nothing after a short one
  p.left('pe4ka'); now += 10 * 60_000; p.joined('pe4ka')
  assert.match(p.takeReport('pe4ka') ?? '', /goal "house"/)
  p.left('pe4ka'); now += 60_000; p.joined('pe4ka')
  assert.equal(p.takeReport('pe4ka'), null)
  off()
})

test('presence: reconcile marks owners gone while the bot was away, and unknown means online', () => {
  const host = { owners: ['pe4ka'], storage: new Storage(tmp()), inSession: false, adapter: { players: () => ['Pax'] } }
  const p = new Presence(host, () => 5)
  assert.equal(p.isOnline('pe4ka'), null)
  ;(host as { inSession: boolean }).inSession = true
  p.reconcile()
  assert.deepEqual(p.leftAt('pe4ka'), { name: 'pe4ka', at: 5, approx: true })
})

// ---------------------------------------------------------------- agent

/** A game whose events the test fires by hand; players() is the list the test sets. */
function scriptedGame () {
  const handlers = new Map<string, Set<(...a: any[]) => void>>()
  const sent: { text: string, to?: string }[] = []
  const state = { players: ['Pax', 'pe4ka'] }
  const adapter: GameAdapter = {
    game: 'test-game',
    capabilities: new Set<Capability>(KNOWN_CAPABILITIES),
    attach () {},
    async connect () {},
    async disconnect () {},
    endSession () {},
    connected: true,
    client: {} as any,
    self: () => null,
    observe: () => ({ version: 1, game: 'test-game', self: { username: 'Pax', position: { x: 0, y: 0, z: 0 }, health: 20, food: 20, heldItem: null, game: {} } as any, time: { timeOfDay: 0, isDay: true }, players: state.players.filter(p => p !== 'Pax'), nearby: [], inventory: {} }),
    chat: async (text: string, to?: string) => { sent.push({ text, ...(to ? { to } : {}) }) },
    command: async () => {},
    players: () => state.players,
    on (e: string, fn: any) { if (!handlers.has(e)) handlers.set(e, new Set()); handlers.get(e)!.add(fn) },
    off (e: string, fn: any) { handlers.get(e)?.delete(fn) }
  }
  const fire = <E extends keyof AdapterEvents>(e: E, ...a: Parameters<AdapterEvents[E]>) => { for (const fn of handlers.get(e) ?? []) fn(...a) }
  return { adapter, fire, sent, state }
}

const followLike = defineAction({
  name: 'stick_with',
  description: 'test: stays with a player until stopped',
  params: z.object({ player: z.string().optional() }),
  longRunning: true,
  targetsPlayer: true,
  async run ({ signal }, { player }) {
    while (!signal.aborted) await sleep(20, signal).catch(() => {})
    return ok(`stopped sticking with ${player}`)
  }
})
const chores = defineAction({
  name: 'chores',
  description: 'test: work that is not about a player',
  params: z.object({}),
  async run ({ signal }) { await sleep(80, signal).catch(() => {}); return ok('chores done') }
})

async function spawnedAgent () {
  const g = scriptedGame()
  const agent = new Agent(defineVariant({ name: 'presence', skills: [], brains: [] }), { host: 'presence.invalid', port: 25565, auth: 'offline', version: '1.21.1' },
    { username: 'Pax', owners: ['pe4ka'], dataDir: tmp(), adapter: () => g.adapter })
  agent.registerAction(followLike)
  agent.registerAction(chores)
  void (agent as any).runSession()
  await new Promise(r => setImmediate(r))
  g.fire('spawn')
  return { agent, ...g }
}

test('agent: an action about a player stops with "<name> left the server" when they leave', async () => {
  const { agent, fire, state } = await spawnedAgent()
  const left: string[] = []
  agent.on('playerLeft', n => left.push(n))
  const run = agent.act('stick_with', { player: 'pe4ka' }, { caller: { kind: 'player', name: 'pe4ka' } })
  await sleep(30)
  state.players = ['Pax']
  fire('playerLeft', 'pe4ka')
  const r = await run
  assert.deepEqual([r.ok, r.message], [false, 'pe4ka left the server'])
  assert.deepEqual(left, ['pe4ka'])
  assert.equal(agent.currentAction, null)
  // and it won't start one about them while they're gone
  const again = await agent.act('stick_with', {}, { caller: { kind: 'player', name: 'pe4ka' } })
  assert.equal(again.ok, false)
  assert.match(again.message, /^pe4ka is not on the server \(left \d+ min ago\)$/)
  fire('end', 'ended')
})

test('agent: work that is not about the player keeps going when they leave', async () => {
  const { agent, fire, state } = await spawnedAgent()
  const run = agent.act('chores', {}, { caller: { kind: 'player', name: 'pe4ka' } })
  await sleep(20)
  state.players = ['Pax']
  fire('playerLeft', 'pe4ka')
  const r = await run
  assert.deepEqual([r.ok, r.message], [true, 'chores done'])
  fire('end', 'ended')
})

test('agent: whispers to an offline owner are held and reported on return; to others dropped', async () => {
  const { agent, fire, state, sent } = await spawnedAgent()
  state.players = ['Pax']
  fire('playerLeft', 'pe4ka')
  agent.whisper('pe4ka', 'I died at 10 64 -3: zombie')
  agent.whisper('Stranger', 'hello?')
  assert.deepEqual(agent.presence.heldFor('pe4ka').map(h => h.text), ['I died at 10 64 -3: zombie'])
  const owners = agent.observe().owners as { name: string, online: boolean }[]
  assert.equal(owners[0]!.online, false)
  await sleep(1300)
  assert.deepEqual(sent, [])
  state.players = ['Pax', 'pe4ka']
  fire('playerJoined', 'pe4ka')
  await sleep(4000 + 300)
  assert.deepEqual(sent, [{ text: 'while you were away: I died at 10 64 -3: zombie', to: 'pe4ka' }])
  fire('end', 'ended')
})

// ---------------------------------------------------------------- goals

test('goals: the on-my-own limits count from when the owner left, and say so', () => {
  let now = 0
  const store = new GoalStore(new Storage(tmp()), { timeoutMin: 120, maxTurns: 80 }, () => now)
  store.set('build a house', ['walls', 'roof'], 'pe4ka')
  now = 100 * 60_000
  assert.equal(store.ownerLeft('Bob'), false)
  assert.equal(store.ownerLeft('PE4KA'), true)
  const g = store.active!
  assert.equal(g.deadlineAt, now + 120 * 60_000)
  assert.equal(g.ownerLeftAt, now)
  const s = { now: now + 121 * 60_000, busy: false, acting: false, connected: true, budgetBlocked: null, hour: { turns: 0, tokens: 0 }, limits: { turnsPerHour: 0, tokensPerHour: 0 } }
  assert.deepEqual(continuationDecision(store.active, resolveGoalOptions({ timeoutMin: 120 }), s), { go: false, stop: 'ran for 120 min on my own since you left' })
  store.isOnline = () => false
  now += 5 * 60_000
  assert.match(store.fmtPrompt()!, /pe4ka is NOT on the server right now \(left 5 min ago\)/)
  assert.equal(store.awayLine(), 'goal "build a house" 0/2 steps, still on it')
  assert.equal(store.ownerBack('pe4ka'), true)
  assert.equal(store.active!.ownerLeftAt, undefined)
})
