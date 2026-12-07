import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  migrateRegistry, normalizeRegistry, newJob, findJob, archive, nextJobSection, sectionOf, replanRemaining, jobProgress, fmtJobStatus,
  jobHeadline, applyJobOp, swapsFor, swapBlueprint, parseKnobText, upkeepDue, designPrint, upkeepJob, attributeChange, updateMarks, naturalChange,
  buildJobSettings, blockName, type BuildJob, type JobSection, type ChangeFacts
} from '../src/skills/buildJobPlan.ts'
import { loadJobs, updateJob, JOBS_KEY } from '../src/skills/buildJobStore.ts'
import { bigBuildPlan } from '../src/skills/bigBuild.ts'
import { designIcePalace, palaceBlueprint } from '../src/skills/icePalacePlan.ts'
import type { Blueprint } from '../src/skills/blueprint.ts'

// Gex's storage mid-build, exactly as it is on the live bot
const SITE = { x: 1200, y: 72, z: -340, facing: 'south', why: 'snowy_plains, flat' }
const PALACE_STATE = { phase: 'building', start: { x: 1100, z: -300 }, next: 3, site: SITE }
const PALACE_BUILD = { name: 'ice_palace', origin: { x: 1200, y: 69, z: -340 }, facing: 'south', sections: 29, done: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], startedAt: 1765000000000 }

function memStore (init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init))
  return { get: (k: string) => m.get(k), set: (k: string, v: unknown) => { m.set(k, structuredClone(v)) }, delete: (k: string) => { m.delete(k) }, raw: m }
}

test('migration: palace.build mid-build becomes the active job at the same section', () => {
  const { registry, migrated } = migrateRegistry(undefined, { palaceBuild: PALACE_BUILD, palaceState: PALACE_STATE })
  assert.equal(migrated, true)
  const j = registry.active!
  assert.ok(j)
  assert.equal(j.name, 'ice_palace')
  assert.equal(j.kind, 'palace')
  assert.equal(j.status, 'running')
  assert.deepEqual(j.origin, PALACE_BUILD.origin)
  assert.equal(j.facing, 'south')
  assert.equal(j.sections, 29)
  assert.deepEqual(j.done, PALACE_BUILD.done)
  assert.equal(j.startedAt, PALACE_BUILD.startedAt)
  assert.deepEqual(j.meta?.site, SITE)
  assert.equal(nextJobSection(j), 13)
  assert.equal(registry.history.length, 0)
})

test('migration: the store migrates once, saves build.jobs and keeps palace.build', () => {
  const storage = memStore({ 'palace.state': PALACE_STATE, 'palace.build': PALACE_BUILD })
  const agent = { storage }
  const reg = loadJobs(agent as never)
  assert.equal(reg.active?.done.length, 13)
  assert.ok(storage.raw.get(JOBS_KEY))
  assert.ok(storage.raw.get('palace.build'))
  // a later change to palace.build is not migrated again: the registry wins
  storage.set('palace.build', { ...PALACE_BUILD, done: [] })
  assert.equal(loadJobs(agent as never).active?.done.length, 13)
})

test('migration: the real palace plan has the same 29 sections, so the done list holds', () => {
  const bp = palaceBlueprint(designIcePalace({ scale: 1 }))
  const { sections } = bigBuildPlan(bp, PALACE_BUILD.origin, 'south', 1400)
  assert.equal(sections.length, PALACE_BUILD.sections)
})

test('migration: a finished palace goes to the history, nothing to migrate gives an empty registry', () => {
  const done = migrateRegistry(undefined, { palaceBuild: { ...PALACE_BUILD, finishedAt: 1765100000000 } })
  assert.equal(done.registry.active, undefined)
  assert.equal(done.registry.history[0]?.status, 'done')
  assert.deepEqual(migrateRegistry(undefined, {}).registry, { history: [] })
  const existing = { active: { ...done.registry.history[0]!, status: 'running' }, history: [] }
  assert.equal(migrateRegistry(existing, { palaceBuild: PALACE_BUILD }).migrated, false)
  assert.deepEqual(normalizeRegistry('junk'), { history: [] })
})

const plan3: JobSection[] = [
  { index: 0, y0: 0, y1: 1, x0: 0, x1: 9, blocks: 100 },
  { index: 1, y0: 2, y1: 3, x0: 0, x1: 9, blocks: 60 },
  { index: 2, y0: 4, y1: 5, x0: 0, x1: 9, blocks: 40 }
]
const job3 = (over: Partial<BuildJob> = {}): BuildJob => ({ ...newJob({ name: 'tower', kind: 'library', origin: { x: 0, y: 0, z: 0 }, facing: 'south', plan: plan3, now: 0 }), ...over })

test('progress: blocks in finished sections, the rate over recent sections and an ETA', () => {
  const j = job3({ done: [0], timings: { 0: { ms: 10 * 60_000, blocks: 100, at: 1 } }, missing: { 0: 3 }, current: 1 })
  const p = jobProgress(j, 20 * 60_000)
  assert.equal(p.placed, 100)
  assert.equal(p.total, 200)
  assert.equal(p.pct, 50)
  assert.equal(p.rate, 10)
  assert.equal(p.etaMin, 10)
  assert.equal(p.missing, 3)
  const line = fmtJobStatus(j, 20 * 60_000)
  assert.match(line, /building section 2\/3/)
  assert.match(line, /blocks 100\/200 \(50%\)/)
  assert.match(line, /ETA 10 min/)
  assert.match(line, /3 blocks missing/)
  assert.match(jobHeadline(j, 20 * 60_000), /build tower 50% \(1\/3 sections\), ETA 10 min/)
  // a migrated job without timings: the pace since the start
  const m = job3({ done: [0], startedAt: 0 })
  assert.equal(jobProgress(m, 50 * 60_000).rate, 2)
})

test('ops: pause, resume, stop, skip, redo, swap', () => {
  const j = job3({ done: [0] })
  const paused = applyJobOp(j, { op: 'pause' }, 5)
  assert.ok('job' in paused)
  assert.equal(paused.job.status, 'paused')
  assert.equal(paused.job.pausedAt, 5)
  const resumed = applyJobOp(paused.job, { op: 'resume' }, 6)
  assert.ok('job' in resumed && resumed.job.status === 'running')
  const skip = applyJobOp(j, { op: 'skip', section: 2 }, 7)
  assert.ok('job' in skip)
  assert.deepEqual(skip.job.skipped, [1])
  assert.equal(nextJobSection(skip.job), 2)
  assert.ok('error' in applyJobOp(j, { op: 'skip', section: 1 }, 7))
  assert.ok('error' in applyJobOp(j, { op: 'skip', section: 9 }, 7))
  const finished = job3({ done: [0, 1, 2], status: 'done', finishedAt: 9 })
  const redo = applyJobOp(finished, { op: 'redo', section: 2 }, 10)
  assert.ok('job' in redo)
  assert.equal(redo.job.status, 'running')
  assert.deepEqual(redo.job.done, [0, 2])
  const stop = applyJobOp(j, { op: 'stop' }, 11)
  assert.ok('job' in stop && stop.job.status === 'stopped' && stop.job.stoppedAt === 11)
  const swap = applyJobOp(j, { op: 'swap', from: 'Packed Ice', to: 'minecraft:blue_ice' }, 12)
  assert.ok('job' in swap)
  assert.deepEqual(swap.job.swaps, [{ from: 'packed_ice', to: 'blue_ice', sections: [1, 2] }])
  assert.deepEqual(swapsFor(swap.job, 0), {})
  assert.deepEqual(swapsFor(swap.job, 1), { packed_ice: 'blue_ice' })
  assert.equal(blockName('!!'), null)
})

test('swaps chain and change the blueprint roles only', () => {
  const j = job3({ swaps: [{ from: 'a', to: 'b', sections: [1] }, { from: 'b', to: 'c', sections: [1, 2] }] })
  assert.deepEqual(swapsFor(j, 1), { a: 'c', b: 'c' })
  assert.deepEqual(swapsFor(j, 2), { b: 'c' })
  const bp: Blueprint = { name: 't', description: '', facing: 'south', site: 'near', width: 1, depth: 1, height: 1, cells: [], roles: { wall: { default: 'packed_ice', accept: '^packed_ice$', kind: 'block', optional: false, material: false, wood: false, gather: true }, glass: { default: 'glass', kind: 'block', optional: false, material: false, wood: false, gather: true } } as Blueprint['roles'] }
  const out = swapBlueprint(bp, { packed_ice: 'blue_ice' })
  assert.equal(out.roles.wall!.default, 'blue_ice')
  assert.equal(out.roles.wall!.accept, undefined)
  assert.equal(out.roles.glass, bp.roles.glass)
})

test('change: built sections stay, the new design outside them is cut into new sections', () => {
  const j = job3({ done: [0, 1] })
  // a wider design: x 0..14, layers 0..7
  const cells = []
  for (let y = 0; y <= 7; y++) for (let x = 0; x <= 14; x++) cells.push({ x, y, z: 0, role: 'stone' })
  const re = replanRemaining(j, cells, 1)
  assert.deepEqual(re.done, [0, 1])
  assert.equal(re.plan[0]!.design, 0)
  assert.equal(re.plan[1]!.design, 0)
  assert.ok(re.plan.slice(2).every(s => s.design === 1))
  // kept boxes keep their cells; the rest belongs to the new sections
  assert.equal(sectionOf(re.plan, { x: 3, y: 1 }), 0)
  assert.equal(sectionOf(re.plan, { x: 3, y: 3 }), 1)
  assert.ok(sectionOf(re.plan, { x: 12, y: 1 }) >= 2)
  assert.ok(sectionOf(re.plan, { x: 3, y: 6 }) >= 2)
  const newBlocks = re.plan.slice(2).reduce((n, s) => n + s.blocks, 0)
  assert.equal(newBlocks, cells.length - 4 * 10)
  assert.equal(nextJobSection({ ...j, plan: re.plan, done: re.done }), 2)
})

test('knobs from text: numbers clamped, booleans, lists and unknown keys', () => {
  const knobs = { scale: { default: 1, min: 0.35, max: 1.5 }, useIce: { default: true, values: [true, false] } }
  assert.deepEqual(parseKnobText('scale=0.8 useIce=false', knobs).values, { scale: 0.8, useIce: false })
  assert.deepEqual(parseKnobText('scale 9', knobs).values, { scale: 1.5 })
  assert.match(parseKnobText('towers=3', knobs).problems[0]!, /unknown knob towers/)
  assert.ok(parseKnobText('', knobs).problems.length)
})

test('upkeep: due after the interval since the finish or the last check, only when on', () => {
  const j = job3({ status: 'done', finishedAt: 0 })
  assert.equal(upkeepDue(j, 29 * 60_000, { enabled: true, everyMin: 30 }), false)
  assert.equal(upkeepDue(j, 30 * 60_000, { enabled: true, everyMin: 30 }), true)
  assert.equal(upkeepDue(j, 30 * 60_000, { enabled: false, everyMin: 30 }), false)
  assert.equal(upkeepDue({ ...j, upkeep: { at: 25 * 60_000, checked: 1, missing: 0, repaired: 0, left: 0, kept: 0 } }, 30 * 60_000, { enabled: true, everyMin: 30 }), false)
  assert.equal(upkeepDue(job3(), 99 * 60_000, { enabled: true, everyMin: 1 }), false)
  // a pass cut short (cursor left) goes on right away, whenever the last one started
  assert.equal(upkeepDue({ ...j, upkeepCursor: 18, upkeep: { at: 29 * 60_000, checked: 1, missing: 0, repaired: 0, left: 0, kept: 0 } }, 30 * 60_000, { enabled: true, everyMin: 30 }), true)
  const reg = archive(archive({ history: [] }, j), { ...job3(), id: 'x', status: 'stopped' })
  assert.equal(upkeepJob(reg)?.id, j.id)
  assert.equal(findJob(reg, 'last')?.id, 'x')
  assert.equal(findJob(reg, '2')?.id, j.id)
})

test('settings: build job keys with defaults', () => {
  assert.deepEqual(buildJobSettings(undefined), { upkeep: false, upkeepMinutes: 30, watch: false, jobMinBlocks: 1500, sectionBlocks: 1400 })
  const s = buildJobSettings({ upkeep: true, upkeepMinutes: 10, watch: true, creativeMethod: 'hand' })
  assert.equal(s.upkeep, true)
  assert.equal(s.upkeepMinutes, 10)
  assert.equal(s.watch, true)
})

const facts = (over: Partial<ChangeFacts> = {}): ChangeFacts => ({ own: false, planned: false, botDist: 20, players: [], ...over })
const at = (from: string, to: string) => ({ pos: { x: 1, y: 2, z: 3 }, from, to, at: 0 })

test('who changed a block: a player within reach who swung, even for dirt, snow and ice', () => {
  const owner = [{ name: 'pe4ka', dist: 4, swungAgoMs: 300 }]
  assert.equal(attributeChange(at('air', 'dirt'), facts({ players: owner, botDist: 3 })), 'player')
  assert.equal(attributeChange(at('air', 'snow_block'), facts({ players: owner, botDist: 3 })), 'player')
  assert.equal(attributeChange(at('air', 'packed_ice'), facts({ players: owner, botDist: 3, planned: true })), 'player')
  // no swing seen, but the bot was too far to have done it
  assert.equal(attributeChange(at('air', 'stone'), facts({ players: [{ name: 'p', dist: 3 }], botDist: 30 })), 'player')
})

test('who changed a block: the bot, the world, or nothing worth keeping', () => {
  const near = [{ name: 'p', dist: 4 }]
  assert.equal(attributeChange(at('air', 'packed_ice'), facts({ own: true, players: [{ name: 'p', dist: 2, swungAgoMs: 10 }] })), 'bot')
  assert.equal(attributeChange(at('air', 'packed_ice'), facts({ botDist: 3, planned: true, players: near })), 'bot')
  assert.equal(attributeChange(at('water', 'ice'), facts({ players: near })), 'natural')
  assert.equal(attributeChange(at('dirt', 'grass_block'), facts({ players: near })), 'natural')
  assert.equal(attributeChange(at('air', 'snow'), facts({ players: near })), 'none')
  assert.equal(attributeChange(at('air', 'sand'), facts({ players: near })), 'natural')
  assert.equal(attributeChange(at('stone', 'air'), facts({ players: near })), 'none')
  assert.equal(attributeChange(at('stone', 'stone'), facts()), 'none')
  // nobody near: the bot if it was close, else the world
  assert.equal(attributeChange(at('air', 'cobblestone'), facts({ botDist: 2 })), 'bot')
  assert.equal(attributeChange(at('air', 'cobblestone'), facts({ botDist: 40 })), 'natural')
  // a player far off swinging does not count
  assert.equal(attributeChange(at('air', 'cobblestone'), facts({ botDist: 2, players: [{ name: 'p', dist: 30, swungAgoMs: 5 }] })), 'bot')
  assert.ok(naturalChange('oak_leaves', 'spruce_leaves'))
  assert.ok(!naturalChange('air', 'dirt'))
})

test('player-made marks: added for players, dropped when the cell empties or the bot builds there', () => {
  const ch = at('air', 'dirt')
  const a = updateMarks([], ch, 'player')
  assert.deepEqual(a, { marks: ['1,2,3'], changed: true })
  assert.equal(updateMarks(a.marks, ch, 'player').changed, false)
  assert.equal(updateMarks(a.marks, at('dirt', 'stone'), 'natural').changed, false)
  assert.deepEqual(updateMarks(a.marks, at('dirt', 'air'), 'none'), { marks: [], changed: true })
  assert.deepEqual(updateMarks(a.marks, at('dirt', 'packed_ice'), 'bot'), { marks: [], changed: true })
  assert.equal(updateMarks(['a', 'b'], { ...ch, pos: { x: 9, y: 9, z: 9 } }, 'player', 2).marks.length, 2)
})

test('store: a finished job moves to the history, a redone one comes back as active', () => {
  const storage = memStore()
  const agent = { storage }
  const j = job3()
  storage.set(JOBS_KEY, { active: j, history: [] })
  updateJob(agent as never, j.id, x => ({ ...x, status: 'done', finishedAt: 5 }))
  let reg = loadJobs(agent as never)
  assert.equal(reg.active, undefined)
  assert.equal(reg.history[0]?.status, 'done')
  updateJob(agent as never, j.id, x => ({ ...x, status: 'running', done: [0] }))
  reg = loadJobs(agent as never)
  assert.equal(reg.active?.id, j.id)
  assert.equal(reg.history.length, 0)
  assert.equal(updateJob(agent as never, 'nope', x => x), undefined)
})

test('upkeep is due at once when the design changed since the last pass', () => {
  const now = 10_000_000
  const job = { status: 'done' as const, finishedAt: now - 60_000, upkeep: { at: now - 60_000, checked: 1, missing: 0, repaired: 0, left: 0, kept: 0, design: 'aaa' } }
  assert.equal(upkeepDue(job, now, { enabled: true, everyMin: 30, design: 'aaa' }), false)
  assert.equal(upkeepDue(job, now, { enabled: true, everyMin: 30, design: 'bbb' }), true)
  assert.notEqual(designPrint({ width: 1, cells: [1] }), designPrint({ width: 1, cells: [2] }))
  assert.equal(designPrint({ width: 1, cells: [1], description: 'x' }), designPrint({ width: 1, cells: [1], description: 'y' }))
})

test('withAreaAir: unlisted cells of the box above the lowest solid layer become air', async () => {
  const { withAreaAir } = await import('../src/skills/buildJobStore.ts')
  const bp = { name: 't', cells: [{ x: 0, y: 0, z: 0, role: 'stone' }, { x: 2, y: 0, z: 0, role: 'stone' }, { x: 2, y: 2, z: 0, role: 'stone' }] } as any
  const out = withAreaAir(bp)
  const air = out.cells.filter((c: any) => c.role === 'air').map((c: any) => `${c.x},${c.y}`).sort()
  assert.deepEqual(air, ['0,1', '0,2', '1,1', '1,2', '2,1'])
  assert.ok(!air.includes('1,0'), 'the ground layer stays')
})
