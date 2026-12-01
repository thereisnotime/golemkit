// Scenarios (docs/guide/scenarios.md): seeded randomness, scorecards and baseline comparison, the
// local-test-server guard, problem categories, the run loop with a fake game, the Minecraft
// generators (deterministic, well-formed, inside their area), goals and the RCON packet codec.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  seededRng, deriveSeed, scorecard, compareToBaseline, formatScorecard, makeBaseline, mergeBaseline, scenarioDiff, notTestServer, assertTestServer,
  classifyProblem, runScenario, ScenarioMeter, CATEGORIES, type ScenarioResult, type ScenarioSpec, type ScenarioSession
} from '../src/core/scenarios/index.ts'
import { scenarioVerdict, gateCategory, AUTONOMY_DEFAULTS, buildBrief, STANDING_RULES, type Problem } from '../src/core/autonomy/index.ts'
import { GENERATORS } from '../scripts/scenarios/generators/index.ts'
import { planScenarios, scenarioById, fill, goalHolds, boxHas, commandError, cellOrigin, seqStage, type GoalView, type McScenario, type McGoal } from '../scripts/scenarios/mc.ts'
import { encodePacket, decodePackets } from '../scripts/scenarios/rcon.ts'

// ------------------------------------------------------------------ rng

test('rng: the same seed gives the same numbers; derived seeds differ per category and index', () => {
  const a = seededRng(42)
  const b = seededRng(42)
  const xs = Array.from({ length: 20 }, () => a.next())
  assert.deepEqual(xs, Array.from({ length: 20 }, () => b.next()))
  assert.ok(xs.every(x => x >= 0 && x < 1))
  const r = seededRng(7)
  for (let i = 0; i < 200; i++) { const n = r.int(3, 5); assert.ok(n >= 3 && n <= 5 && Number.isInteger(n)) }
  assert.notEqual(deriveSeed(1, 'movement', 0), deriveSeed(1, 'movement', 1))
  assert.notEqual(deriveSeed(1, 'movement', 0), deriveSeed(1, 'safety', 0))
  assert.equal(deriveSeed(9, 'needs', 3), deriveSeed(9, 'needs', 3))
  assert.deepEqual(seededRng(3).shuffle([1, 2, 3, 4, 5]).sort(), [1, 2, 3, 4, 5])
})

// ------------------------------------------------------------------ scoring

const R = (category: 'movement' | 'safety' | 'needs', kind: string, passed: boolean, over: Partial<ScenarioResult> = {}): ScenarioResult => ({
  id: `${category}/${kind}#${Math.floor(Math.random() * 1e9)}`, category, kind, seed: 1, title: kind, passed, reason: '', timeToGoalS: passed ? 30 : null,
  durationS: 40, damageTaken: 2, deaths: passed ? 0 : 1, stuckS: 5, ...over
})

test('score: per category pass rate, means over passed runs, harness errors left out', () => {
  const card = scorecard([R('movement', 'tree_top', true), R('movement', 'shaft', false), R('movement', 'shaft', false, { error: 'setup: boom' }), R('safety', 'mob_group', true, { timeToGoalS: 10 })])
  assert.equal(card.movement!.runs, 2)
  assert.equal(card.movement!.passRate, 0.5)
  assert.equal(card.movement!.errors, 1)
  assert.equal(card.movement!.meanTimeS, 30)
  assert.deepEqual(card.movement!.failedKinds, { shaft: 1 })
  assert.equal(card.safety!.passRate, 1)
  assert.equal(card.needs, undefined)
  const table = formatScorecard(card)
  assert.match(table, /movement\s+1\/2\s+50%/)
  assert.match(table, /movement failed: shaft x1/)
})

test('score: a category regresses only beyond maxDrop and with enough runs; merge keeps other categories', () => {
  const base = makeBaseline([R('movement', 'a', true), R('movement', 'b', true), R('movement', 'c', true), R('movement', 'd', false), R('safety', 's', true), R('safety', 's', true)], { bot: 'pax', seed: 1, runs: 4, now: new Date(0) })
  assert.equal(base.categories.movement!.passRate, 0.75)
  const worse = scorecard([R('movement', 'a', true), R('movement', 'b', false), R('movement', 'c', false), R('movement', 'd', false)])
  const cmp = compareToBaseline(worse, base, { maxDrop: 0.2 })
  assert.equal(cmp[0]!.regressed, true)
  assert.match(cmp[0]!.note, /fell 50%/)
  const slightly = scorecard([R('movement', 'a', true), R('movement', 'b', true), R('movement', 'c', false), R('movement', 'd', false)])
  assert.equal(compareToBaseline(slightly, base, { maxDrop: 0.3 })[0]!.regressed, false)
  const one = scorecard([R('movement', 'a', false)])
  assert.equal(compareToBaseline(one, base, { maxDrop: 0.1, minRuns: 2 })[0]!.regressed, false, 'one run is too few to judge')
  assert.equal(compareToBaseline(worse, null)[0]!.note, 'no baseline')
  const better = scorecard([R('safety', 's', true), R('safety', 's', true), R('safety', 's', true)])
  assert.equal(compareToBaseline(better, base)[0]!.improved, false, 'unchanged at 100%')
  const merged = mergeBaseline(base, makeBaseline([R('movement', 'x', true)], { bot: 'pax', seed: 1, runs: 1 }))
  assert.equal(merged.categories.movement!.passRate, 1)
  assert.equal(merged.categories.safety!.passRate, 1, 'safety kept')
  const fixed = R('movement', 'a', true, { id: 'movement/a#1' })
  const diff = scenarioDiff({ ...base, results: [{ id: 'movement/a#1', passed: false }, { id: 'movement/b#2', passed: true }] }, [fixed, R('movement', 'b', false, { id: 'movement/b#2' })])
  assert.deepEqual(diff, { newlyFailing: ['movement/b#2'], newlyPassing: ['movement/a#1'] })
})

// ------------------------------------------------------------------ guard

test('guard: only the local test server, on its own port', () => {
  const T = { host: '127.0.0.1', port: 25570 }
  assert.equal(notTestServer({ host: 'localhost', port: 25570 }, T), null)
  assert.equal(notTestServer({ host: '127.0.0.1', port: 25570 }, T), null)
  assert.match(notTestServer({ host: 'mc02.example.net', port: 25570 }, T)!, /only run against the local test server/)
  assert.match(notTestServer({ host: '10.0.0.5', port: 25570 }, T)!, /local test server/)
  assert.match(notTestServer({ host: 'localhost', port: 25565 }, T)!, /port 25570/, 'a tunnel to a real server on 25565 does not pass')
  assert.throws(() => assertTestServer({ host: 'fenrir', port: 25570 }, T))
  assert.match(notTestServer({ host: 'localhost', port: 25570 }, { host: 'mc02', port: 25570 })!, /must be on localhost/)
})

// ------------------------------------------------------------------ categories

const P = (kind: string, title: string, evidence: string[] = []): Problem => ({ kind: kind as Problem['kind'], fingerprint: `${kind}:x`, title, severity: 1, evidence })

test('classify: movement, safety, needs or other from kind and words', () => {
  assert.equal(classifyProblem(P('stuck', 'stuck for 40 min at 10 64 3', ['goto failed: No path to the goal'])).category, 'movement')
  assert.equal(classifyProblem(P('failures', 'goto failed 8 times: could not get down from the tree top')).category, 'movement')
  assert.equal(classifyProblem(P('death_loop', '3 deaths in 30 min (zombie)', ['died: slain by Zombie at night'])).category, 'safety')
  assert.equal(classifyProblem(P('deaths', '6 deaths: drowning')).category, 'safety')
  assert.equal(classifyProblem(P('idle_blocked', 'idle 95 min, blocked: no planks')).category, 'needs')
  assert.equal(classifyProblem(P('stuck', 'stuck: no planks', ['12:00 stuck, blocked: no planks'])).category, 'needs', 'a missing item beats the stuck status')
  assert.equal(classifyProblem(P('manual', 'asked by an owner: it keeps waiting forever for a pickaxe')).category, 'needs')
  assert.equal(classifyProblem(P('crash', 'the process crashed: TypeError x is undefined')).category, 'other')
  assert.equal(classifyProblem(P('manual', 'asked by an owner: change your greeting')).category, 'other')
})

// ------------------------------------------------------------------ the run loop

function fakeDriver (script: { pos: number[], health?: number[], goalAt?: number, dieAt?: number, violationAt?: number, setupError?: string }) {
  let t = 0
  let stopped = false
  const deathFns: (() => void)[] = []
  const clock = { now: () => t * 1000, sleep: async () => { t++; if (script.dieAt === t) deathFns.forEach(f => f()) } }
  const driver = {
    async start (): Promise<ScenarioSession> {
      if (script.setupError) throw new Error(script.setupError)
      return {
        sample: () => ({ alive: true, health: script.health?.[Math.min(t, script.health.length - 1)] ?? 20, pos: { x: script.pos[Math.min(t, script.pos.length - 1)]!, y: 1, z: 0 } }),
        goal: () => script.goalAt !== undefined && t >= script.goalAt,
        violation: () => script.violationAt !== undefined && t >= script.violationAt ? 'dug in the zone' : null,
        onDeath: fn => { deathFns.push(fn) },
        details: () => ({ t }),
        stop: async () => { stopped = true }
      }
    }
  }
  return { driver, clock, stopped: () => stopped }
}

const spec = (pass: 'reach' | 'survive', timeLimitS = 30): ScenarioSpec => ({ id: 'movement/x#1', category: 'movement', kind: 'x', seed: 1, title: 'x', timeLimitS, pass, setup: {}, goal: {} })

test('run: reach passes when the goal holds, fails at the time limit, on a death or a violation; survive passes at the limit', async () => {
  const ok = fakeDriver({ pos: [0, 1, 2, 3, 4, 5, 6], goalAt: 5 })
  const r1 = await runScenario(spec('reach'), ok.driver, { ...ok.clock })
  assert.equal(r1.passed, true)
  assert.equal(r1.timeToGoalS, 5)
  assert.ok(ok.stopped())
  const slow = fakeDriver({ pos: [0] })
  const r2 = await runScenario(spec('reach', 10), slow.driver, { ...slow.clock, stuck: { radius: 1, windowS: 4 } })
  assert.equal(r2.passed, false)
  assert.match(r2.reason, /time limit/)
  assert.ok(r2.stuckS >= 9 && r2.stuckS <= 10, `stuck ${r2.stuckS}`)
  const dead = fakeDriver({ pos: [0, 1, 2, 3], health: [20, 14, 6, 0], dieAt: 3 })
  const r3 = await runScenario(spec('survive'), dead.driver, { ...dead.clock })
  assert.equal(r3.passed, false)
  assert.equal(r3.deaths, 1)
  assert.equal(r3.damageTaken, 20)
  const alive = fakeDriver({ pos: [0, 2, 4, 6, 8, 10, 12, 14] })
  const r4 = await runScenario(spec('survive', 6), alive.driver, { ...alive.clock })
  assert.equal(r4.passed, true)
  assert.match(r4.reason, /survived 6 s/)
  const broke = fakeDriver({ pos: [0, 1, 2], violationAt: 2 })
  const r5 = await runScenario(spec('reach'), broke.driver, { ...broke.clock })
  assert.equal(r5.passed, false)
  assert.equal(r5.reason, 'dug in the zone')
  const bad = fakeDriver({ pos: [0], setupError: 'fill failed' })
  const r6 = await runScenario(spec('reach'), bad.driver, { ...bad.clock })
  assert.equal(r6.error, 'setup: fill failed')
})

test('meter: damage sums drops, a respawn does not count as healing damage; stuck needs the window', () => {
  const m = new ScenarioMeter({ radius: 1, windowS: 3 })
  const at = (i: number, x: number, health: number, alive = true) => m.add({ alive, health, pos: { x, y: 0, z: 0 } }, i * 1000, true)
  at(0, 0, 20); at(1, 0, 15); at(2, 0, 18); at(3, 0, 10); at(4, 0, 0, false); at(5, 50, 20)
  assert.equal(m.damage, 5 + 8 + 10)
  const s = new ScenarioMeter({ radius: 1, windowS: 3 })
  for (let i = 0; i <= 6; i++) s.add({ alive: true, health: 20, pos: { x: 0.2 * (i % 2), y: 0, z: 0 } }, i * 1000, true)
  assert.equal(s.stuckS, 6)
})

// ------------------------------------------------------------------ generators

const allGens = (n = 6): McScenario[] => GENERATORS.flatMap(g => Array.from({ length: n }, (_, i) => scenarioById(GENERATORS, `${g.category}/${g.kind}#${1000 + i * 7919}`)!))

test('generators: every category has some; the same seed builds the same scenario; ids replay', () => {
  for (const c of CATEGORIES) assert.ok(GENERATORS.filter(g => g.category === c).length >= 4, c)
  const a = planScenarios(GENERATORS, ['movement', 'safety', 'needs'], 5, 77)
  const b = planScenarios(GENERATORS, ['movement', 'safety', 'needs'], 5, 77)
  assert.deepEqual(a, b)
  assert.equal(a.length, 15)
  assert.notDeepEqual(planScenarios(GENERATORS, ['movement'], 5, 78), planScenarios(GENERATORS, ['movement'], 5, 77))
  for (const s of a) assert.deepEqual(scenarioById(GENERATORS, s.id), s)
  assert.equal(new Set(planScenarios(GENERATORS, ['safety'], 7, 1).map(s => s.kind)).size, 7, 'runs up to the generator count cover each one')
  assert.equal(planScenarios(GENERATORS, ['movement'], 3, 1, 'shaft').every(s => s.kind === 'shaft'), true)
})

test('generators: commands are well-formed, fills fit the server limit, the bot and goal are inside the area, far from world spawn', () => {
  for (const s of allGens()) {
    const st = s.setup
    assert.ok(s.timeLimitS >= 60 && s.timeLimitS <= 600, s.id)
    assert.ok(Math.abs(st.origin.x) >= 1000 || Math.abs(st.origin.z) >= 1000, `${s.id} is near world spawn`)
    for (const c of [...st.build, ...st.afterSpawn]) {
      assert.match(c, /^(fill|setblock|summon) /, `${s.id}: ${c}`)
      assert.doesNotMatch(c, /NaN|undefined/, `${s.id}: ${c}`)
      const m = /^fill (-?\d+) (-?\d+) (-?\d+) (-?\d+) (-?\d+) (-?\d+) /.exec(c)
      if (m) {
        const [x1, y1, z1, x2, y2, z2] = m.slice(1).map(Number) as [number, number, number, number, number, number]
        assert.ok((Math.abs(x2 - x1) + 1) * (Math.abs(y2 - y1) + 1) * (Math.abs(z2 - z1) + 1) <= 32768, `${s.id}: ${c}`)
      }
    }
    assert.ok(boxHas(st.area, st.bot.pos), `${s.id}: bot outside its area`)
    if (s.goal.type === 'reach') assert.ok(boxHas(st.area, s.goal.pos), `${s.id}: goal outside its area`)
    if (st.bot.home) assert.ok(boxHas(st.area, st.bot.home), `${s.id}: home outside its area`)
    assert.ok((st.area.x2 - st.area.x1) <= 160 && (st.area.z2 - st.area.z1) <= 160, `${s.id}: area wider than a cell (forceload and neighbours)`)
    for (const line of st.bot.inventory) assert.match(line, /^[a-z_]+( \d+)?$/)
    if (st.task) assert.equal(typeof st.task.action, 'string')
    if (s.pass === 'reach') assert.notEqual(s.goal.type, 'never', `${s.id}: a reach scenario needs a goal`)
  }
  assert.notDeepEqual(cellOrigin(1), cellOrigin(2))
})

test('fill: big boxes are split into pieces of at most 32768 blocks that cover the box once', () => {
  const box = { x1: -40, y1: -24, z1: -40, x2: 40, y2: 40, z2: 40 }
  const cmds = fill(box, 'air')
  let total = 0
  for (const c of cmds) {
    const [x1, y1, z1, x2, y2, z2] = c.split(' ').slice(1, 7).map(Number) as [number, number, number, number, number, number]
    const n = (x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1)
    assert.ok(n <= 32768)
    total += n
  }
  assert.equal(total, 81 * 65 * 81)
  assert.equal(fill({ x1: 0, y1: 0, z1: 0, x2: 200, y2: 0, z2: 200 }, 'stone').length > 1, true, 'a layer too big is cut into strips')
  assert.equal(fill({ x1: 0, y1: 0, z1: 0, x2: 0, y2: 0, z2: 0 }, 'water', 'replace air')[0], 'fill 0 0 0 0 0 0 water replace air')
})

test('goals: reach, items, food, tagGone, bed, all/any', async () => {
  const v = (over: Partial<GoalView> = {}): GoalView => ({ pos: { x: 10.5, y: 1, z: 5.5 }, items: ['stone_pickaxe', 'oak_log'], food: 12, bedNear: () => false, tagCount: async () => 0, ...over })
  assert.equal(await goalHolds({ type: 'reach', pos: { x: 10, y: 1, z: 7 }, radius: 2 }, v()), true)
  assert.equal(await goalHolds({ type: 'reach', pos: { x: 10, y: 1, z: 9 }, radius: 2 }, v()), false)
  assert.equal(await goalHolds({ type: 'reach', pos: { x: 10, y: 10, z: 5 }, radius: 2, maxDy: 2 }, v()), false)
  const tools = { type: 'items' as const, all: [['^stone_pickaxe$', '^iron_pickaxe$'], ['^stone_sword$']] }
  assert.equal(await goalHolds(tools, v()), false)
  assert.equal(await goalHolds(tools, v({ items: ['iron_pickaxe', 'stone_sword'] })), true)
  assert.equal(await goalHolds({ type: 'food', atLeast: 12 }, v()), true)
  assert.equal(await goalHolds({ type: 'tagGone', tag: 'scn1' }, v({ tagCount: async () => 2 })), false)
  assert.equal(await goalHolds({ type: 'bed', near: { x: 0, y: 1, z: 0 }, radius: 8 }, v({ items: ['red_bed'] })), true)
  assert.equal(await goalHolds({ type: 'bed', near: { x: 0, y: 1, z: 0 }, radius: 8 }, v({ bedNear: () => true })), true)
  assert.equal(await goalHolds({ type: 'any', of: [{ type: 'never' }, { type: 'food', atLeast: 1 }] }, v()), true)
  assert.equal(await goalHolds({ type: 'all', of: [{ type: 'never' }, { type: 'food', atLeast: 1 }] }, v()), false)
})

test('setup answers: errors are told from harmless ones', () => {
  assert.equal(commandError('Successfully filled 512 block(s)'), null)
  assert.equal(commandError('No blocks were filled'), null)
  assert.equal(commandError('Summoned new Zombie'), null)
  assert.ok(commandError('That position is not loaded'))
  assert.ok(commandError('Unknown or incomplete command, see below for error'))
  assert.ok(commandError('Too many blocks in the specified area (maximum 32768, specified 40000)'))
})

test('rcon: packets encode and decode, split across chunks', () => {
  const p = encodePacket(7, 2, 'list')
  assert.equal(p.readInt32LE(0), 14)
  const two = Buffer.concat([encodePacket(1, 0, 'hello'), encodePacket(2, 0, 'wörld')])
  const first = decodePackets(two.subarray(0, 20))
  assert.equal(first.packets.length, 1)
  assert.equal(first.packets[0]!.body, 'hello')
  const rest = decodePackets(Buffer.concat([first.rest, two.subarray(20)]))
  assert.deepEqual(rest.packets.map(x => [x.id, x.body]), [[2, 'wörld']])
  assert.equal(rest.rest.length, 0)
})

// ------------------------------------------------------------------ autonomy

test('autonomy scenario gate: the category from the problem; exit codes; no server is skipped unless required', () => {
  const s = { ...AUTONOMY_DEFAULTS.scenarios, enabled: true }
  assert.equal(gateCategory(P('stuck', 'stuck: no path to the goal')), 'movement')
  assert.equal(scenarioVerdict('movement', { code: 0, timedOut: false, output: 'movement 3/3' }, s).ok, true)
  const reg = scenarioVerdict('safety', { code: 1, timedOut: false, output: 'safety: pass rate fell 67%' }, s)
  assert.equal(reg.ok, false)
  assert.match(reg.detail, /dropped below the baseline/)
  const none = scenarioVerdict('needs', { code: 3, timedOut: false, output: '' }, s)
  assert.deepEqual([none.ok, none.skipped], [true, true])
  assert.equal(scenarioVerdict('needs', { code: 3, timedOut: false, output: '' }, { ...s, requireServer: true }).ok, false)
  assert.equal(scenarioVerdict('needs', { code: null, timedOut: true, output: '' }, s).ok, false)
  assert.equal(scenarioVerdict('needs', { code: 2, timedOut: false, output: 'boom' }, s).ok, false)
})

test('autonomy brief: classify, fix in the category planner, extend a generator, explain in the commit', () => {
  const brief = buildBrief({
    runId: 'r1', problem: P('stuck', 'stuck: no planks'), instance: { name: 'pax', dir: '/x' }, golemkitRoot: '/g', recentCommits: [], rules: STANDING_RULES,
    checkCommand: 'node /g/src/cli.ts check /x', commitMsgFile: '.golem/commit-msg', proposalFile: '.golem/FRAMEWORK_PROPOSAL.md', frameworkWorktree: null, category: 'needs', scenarioGate: true
  })
  assert.match(brief, /category \(a first guess.*\): needs/)
  assert.match(brief, /Classify the problem first: movement/)
  assert.match(brief, /inside that category's planner/)
  assert.match(brief, /Do not add a new special-case behaviour/)
  assert.match(brief, /scripts\/scenarios\/generators\/<category>\.ts/)
  assert.match(brief, /commit message body says the category/)
  assert.match(brief, /refuses the commit when the pass rate drops/)
  assert.match(brief, /only exception is scenario setup/)
})

test('goals: seq holds once each stage held in turn; block checks a block and its properties', async () => {
  const progress = new Map<McGoal, number>()
  let at = { x: 0.5, y: 1, z: 0.5 }
  let door = { name: 'iron_door', props: { open: true } as Record<string, unknown> }
  const v = (): GoalView => ({ pos: at, items: [], food: 20, bedNear: () => false, tagCount: async () => 0, block: () => door, progress })
  const home = { type: 'reach' as const, pos: { x: 0, y: 1, z: 0 }, radius: 1 }
  const out = { type: 'reach' as const, pos: { x: 20, y: 1, z: 0 }, radius: 1 }
  const shut = { type: 'block' as const, pos: { x: 5, y: 1, z: 0 }, name: 'iron_door', props: { open: false } }
  const g: McGoal = { type: 'seq', of: [home, { type: 'all', of: [out, shut] }] }
  // out first doesn't count: home has to hold first
  at = { x: 20.5, y: 1, z: 0.5 }
  door = { name: 'iron_door', props: { open: false } }
  assert.equal(await goalHolds(g, v()), false)
  assert.equal(seqStage(g, progress), 0)
  at = { x: 0.5, y: 1, z: 0.5 }
  assert.equal(await goalHolds(g, v()), false)
  assert.equal(seqStage(g, progress), 1)
  // out with the door left open: not yet
  at = { x: 20.5, y: 1, z: 0.5 }
  door = { name: 'iron_door', props: { open: true } }
  assert.equal(await goalHolds(g, v()), false)
  door = { name: 'iron_door', props: { open: false } }
  assert.equal(await goalHolds(g, v()), true)
  assert.equal(await goalHolds(shut, { ...v(), block: () => ({ name: 'oak_door', props: { open: false } }) }), false)
})

test('gate scenarios: a walled yard with the gate it knows, in then out, the wall kept', () => {
  for (const kind of ['gate_iron', 'gate_wood']) {
    for (const s of planScenarios(GENERATORS, ['movement'], 4, 11, kind)) {
      const st = s.setup
      const gate = st.storage!['base.gate'] as { door: { x: number, y: number, z: number }, inside: { x: number, z: number }, outside: { x: number, z: number }, box: { x0: number, z0: number, x1: number, z1: number } }
      const inBoxXZ = (p: { x: number, z: number }) => p.x >= gate.box.x0 && p.x <= gate.box.x1 && p.z >= gate.box.z0 && p.z <= gate.box.z1
      assert.ok(inBoxXZ(gate.inside) && !inBoxXZ(gate.outside) && !inBoxXZ(gate.door), s.id)
      assert.ok(st.bot.home && inBoxXZ(st.bot.home), `${s.id}: home inside`)
      assert.ok(!inBoxXZ(st.bot.pos), `${s.id}: starts outside`)
      assert.deepEqual(st.tasks!.map(t => t.action), ['go_home', 'goto'])
      assert.equal(s.goal.type, 'seq')
      // the door, and for iron the two levers beside it on both faces, are built
      const door = st.build.filter(c => c.includes(`${gate.door.x} ${gate.door.y} ${gate.door.z} `))
      assert.ok(door.some(c => kind === 'gate_iron' ? /iron_door\[.*half=lower/.test(c) : /oak_door\[.*half=lower/.test(c)), s.id)
      const levers = st.build.filter(c => /lever\[face=wall/.test(c))
      assert.equal(levers.length, kind === 'gate_iron' ? 2 : 0, s.id)
      // the wall (and the door) may not be dug
      assert.ok(st.noDig!.some(b => boxHas(b, gate.door)), s.id)
    }
  }
})
