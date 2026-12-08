import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  adoptGroupJobs, groupTargetId, snapshotGroupMarks, keptJobs, upkeepPick, upkeepReason, upkeepStuck, findJob, archive, normalizeRegistry,
  fmtUpkeepList, ADOPTED_MAX, UPKEEP_STUCK_MAX, type BuildJob, type GroupHistoryJob, type JobRegistry, type UpkeepCandidate
} from '../src/skills/buildJobPlan.ts'
import { loadJobs, updateJob, jobById, JOBS_KEY } from '../src/skills/buildJobStore.ts'

const MIN = 60_000
const box = (x0: number, z0: number, x1: number, z1: number, y0 = 60, y1 = 100) => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } })

// the cathedral group's board history, as on the live board
const brasiliaSpec = { v: 2, design: 'brasilia_cathedral', knobs: { scale: 1, pool: true, bell_tower: true, statues: true, glass: 'peretti' }, origin: { x: 206, y: 57, z: -141 }, facing: 'south', maxBlocks: 1400, box: box(158, -184, 253, -98, 57, 100) }
const colosseumSpec = { v: 2, design: 'colosseum', knobs: { scale: 1, hypogeum: false, ruined: false, velarium: true }, origin: { x: 157, y: 62, z: -42 }, facing: 'south', maxBlocks: 1400, box: box(110, -81, 204, -3, 62, 97) }
const run = (id: string, spec: Record<string, unknown>, finishedAt: number, status = 'done'): GroupHistoryJob => ({ id, kind: 'build', name: String(spec.design), spec, status, postedAt: finishedAt - 100 * MIN, finishedAt })
const HISTORY = [
  run('brasilia_cathedral-1', brasiliaSpec, 1000 * MIN),
  run('brasilia_cathedral-2', brasiliaSpec, 1100 * MIN),
  run('brasilia_cathedral-3', brasiliaSpec, 1200 * MIN),
  run('brasilia_cathedral-4', brasiliaSpec, 1300 * MIN),
  run('colosseum-1', colosseumSpec, 1400 * MIN)
]

const palace = (o: Partial<BuildJob> = {}): BuildJob => ({
  id: 'ice_palace-1', name: 'ice_palace', kind: 'palace', origin: { x: 114, y: 60, z: -130 }, facing: 'south', sections: 29, done: [], status: 'done',
  startedAt: 0, finishedAt: 900 * MIN, generator: 'ice_palace', meta: { box: box(84, -160, 144, -100, 60, 133) }, plan: [], ...o
})

test('adoption: one job per design, place and facing, the newest run, with a stable id', () => {
  const r = adoptGroupJobs({ history: [] }, 'cathedral', HISTORY)
  const a = r.registry.adopted!
  assert.equal(a.length, 2)
  const b = a.find(j => j.name === 'brasilia_cathedral')!
  assert.equal(b.id, groupTargetId('cathedral', brasiliaSpec))
  assert.equal(b.id, 'group-cathedral-brasilia_cathedral-206_57_-141-south')
  assert.equal(b.kind, 'group')
  assert.equal(b.status, 'done')
  assert.equal(b.finishedAt, 1300 * MIN)
  assert.equal(b.generator, 'brasilia_cathedral')
  assert.deepEqual(b.designs, [brasiliaSpec.knobs])
  assert.deepEqual(b.meta?.box, brasiliaSpec.box)
  assert.equal(b.meta?.maxBlocks, 1400)
  assert.equal(b.plan, undefined)
  assert.equal((b.meta?.group as { run: string }).run, 'brasilia_cathedral-4')
  assert.deepEqual(r.added.sort(), a.map(j => j.id).sort())
  // the bot's own history is not touched
  assert.deepEqual(r.registry.history, [])
  // adopting again changes nothing (the same object back)
  const again = adoptGroupJobs(r.registry, 'cathedral', HISTORY)
  assert.equal(again.registry, r.registry)
  assert.deepEqual([again.added, again.updated], [[], []])
})

test('adoption: only finished build jobs with a whole spec', () => {
  const r = adoptGroupJobs({ history: [] }, 'g', [
    run('a', brasiliaSpec, 1, 'stopped'),
    { ...run('b', colosseumSpec, 2), kind: 'other' },
    run('c', { design: 'x', origin: { x: 1, y: 2, z: 3 }, facing: 'south' }, 3)
  ])
  assert.equal(r.registry.adopted, undefined)
})

test('adoption: player-made marks come from the snapshots saved while each run was live', () => {
  let snap = snapshotGroupMarks({}, { id: 'brasilia_cathedral-3', marks: ['1,2,3'] }, 10)
  snap = snapshotGroupMarks(snap, { id: 'brasilia_cathedral-4', marks: ['4,5,6', '1,2,3'] }, 20)
  const r = adoptGroupJobs({ history: [] }, 'cathedral', HISTORY, snap)
  const b = r.registry.adopted!.find(j => j.name === 'brasilia_cathedral')!
  assert.deepEqual(b.playerMade?.sort(), ['1,2,3', '4,5,6'])
  assert.equal(r.registry.adopted!.find(j => j.name === 'colosseum')!.playerMade, undefined)
})

test('adoption: a later run brings its marks and knobs, the upkeep record and marks noted since stay', () => {
  const first = adoptGroupJobs({ history: [] }, 'cathedral', HISTORY.slice(0, 2)).registry
  const id = groupTargetId('cathedral', brasiliaSpec)
  const kept = { ...first, adopted: first.adopted!.map(j => ({ ...j, playerMade: ['9,9,9'], plan: [{ index: 0, y0: 0, y1: 1, x0: 0, x1: 1, blocks: 5 }], upkeep: { at: 5, checked: 1, missing: 0, repaired: 0, left: 3, kept: 1, design: 'p' } })) }
  const snap = snapshotGroupMarks({}, { id: 'brasilia_cathedral-4', marks: ['7,7,7'] }, 1)
  const r = adoptGroupJobs(kept, 'cathedral', HISTORY.slice(0, 4), snap)
  assert.deepEqual(r.updated, [id])
  const b = r.registry.adopted!.find(j => j.id === id)!
  assert.equal(b.finishedAt, 1300 * MIN)
  assert.deepEqual(b.playerMade?.sort(), ['7,7,7', '9,9,9'])
  assert.equal(b.upkeep?.left, 3)
  assert.equal(b.plan?.length, 1) // same knobs: the plan stays
  // the same place with other knobs: the plan is worked out again
  const other = { ...brasiliaSpec, knobs: { ...brasiliaSpec.knobs, scale: 0.8 } }
  const r2 = adoptGroupJobs(r.registry, 'cathedral', [...HISTORY, run('brasilia_cathedral-5', other, 1500 * MIN)])
  const b2 = r2.registry.adopted!.find(j => j.id === id)!
  assert.deepEqual(b2.designs, [other.knobs])
  assert.equal(b2.plan, undefined)
  assert.equal(b2.upkeep?.left, 3)
})

test('adoption: an adopted build stays after it leaves the board history, and the list has its own cap', () => {
  const r = adoptGroupJobs({ history: [] }, 'cathedral', HISTORY).registry
  const later = adoptGroupJobs(r, 'cathedral', [run('colosseum-1', colosseumSpec, 1400 * MIN)])
  assert.equal(later.registry.adopted!.length, 2)
  const many = Array.from({ length: ADOPTED_MAX + 3 }, (_, i) => run(`j${i}`, { ...colosseumSpec, origin: { x: i * 500, y: 60, z: 0 } }, i * MIN))
  const big = adoptGroupJobs({ history: [] }, 'g', many).registry
  assert.equal(big.adopted!.length, ADOPTED_MAX)
  assert.equal(big.adopted![0]!.finishedAt, 3 * MIN) // the oldest went
  // the ones cut off are not added again on every sync
  const again = adoptGroupJobs(big, 'g', many)
  assert.equal(again.registry, big)
  // own finished jobs and adopted ones don't push each other out
  let reg: JobRegistry = big
  for (let i = 0; i < 12; i++) reg = archive(reg, palace({ id: `own-${i}`, origin: { x: i, y: 0, z: 0 } }))
  assert.equal(reg.history.length, 10)
  assert.equal(reg.adopted!.length, ADOPTED_MAX)
  assert.equal(normalizeRegistry(JSON.parse(JSON.stringify(reg))).adopted!.length, ADOPTED_MAX)
})

test('mark snapshots: saved per group job, unchanged marks change nothing, the newest kept', () => {
  const a = snapshotGroupMarks({}, { id: 'x', marks: [] }, 1)
  assert.deepEqual(a, {})
  const b = snapshotGroupMarks(a, { id: 'x', marks: ['1,1,1'] }, 2)
  assert.equal(snapshotGroupMarks(b, { id: 'x', marks: ['1,1,1'] }, 3), b)
  const c = snapshotGroupMarks(b, { id: 'x', marks: [] }, 4) // a mark taken off again
  assert.deepEqual(c.x?.marks, [])
  let s = c
  for (let i = 0; i < 20; i++) s = snapshotGroupMarks(s, { id: `j${i}`, marks: ['0,0,0'] }, 10 + i)
  assert.equal(Object.keys(s).length, 12)
  assert.ok(s.j19 && !s.x)
})

test('kept jobs: own finished ones (newest per target) and adopted ones; an older build under a newer one is left out', () => {
  const adopted = adoptGroupJobs({ history: [] }, 'cathedral', HISTORY).registry.adopted!
  const reg: JobRegistry = {
    history: [palace({ id: 'old-palace', finishedAt: 100 * MIN }), palace(), palace({ id: 'stopped', status: 'stopped', origin: { x: 0, y: 0, z: 0 } })],
    adopted
  }
  const kept = keptJobs(reg)
  assert.deepEqual(kept.map(j => j.name), ['ice_palace', 'brasilia_cathedral', 'colosseum'])
  assert.equal(kept[0]!.id, 'ice_palace-1')
  // a newer build over part of the colosseum's site: the colosseum is no longer kept up
  const over = palace({ id: 'statue', name: 'statue', origin: { x: 150, y: 62, z: -40 }, finishedAt: 2000 * MIN, meta: { box: box(150, -45, 155, -40, 62, 70) } })
  assert.deepEqual(keptJobs({ ...reg, history: [...reg.history, over] }).map(j => j.name), ['ice_palace', 'brasilia_cathedral', 'statue'])
})

test('findJob: adopted builds by id and name, never as "active", "last" or a number', () => {
  const adopted = adoptGroupJobs({ history: [] }, 'cathedral', HISTORY).registry.adopted!
  const reg: JobRegistry = { history: [palace()], adopted }
  assert.equal(findJob(reg)?.id, 'ice_palace-1')
  assert.equal(findJob(reg, 'last')?.id, 'ice_palace-1')
  assert.equal(findJob(reg, '1')?.id, 'ice_palace-1')
  assert.equal(findJob(reg, 'group-cathedral-colosseum-157_62_-42-south')?.name, 'colosseum')
  assert.equal(findJob(reg, 'brasilia')?.name, 'brasilia_cathedral')
  assert.ok(fmtUpkeepList(keptJobs(reg), 2000 * MIN, 30).includes('colosseum at 157 62 -42 (group)'))
})

const upk = (at: number, o: Partial<NonNullable<BuildJob['upkeep']>> = {}) => ({ at, checked: 1, missing: 0, repaired: 0, left: 0, kept: 0, design: 'p', ...o })
const cand = (job: BuildJob, o: Partial<UpkeepCandidate> = {}): UpkeepCandidate => ({ job, design: 'p', dist: 50, ran: false, ...o })

test('rotation: the most overdue job in range first, each on its own clock', () => {
  const now = 1000 * MIN
  const a = palace({ id: 'a', upkeep: upk(now - 40 * MIN) })
  const b = palace({ id: 'b', upkeep: upk(now - 90 * MIN) })
  const c = palace({ id: 'c', upkeep: upk(now - 10 * MIN) })
  const o = { everyMin: 30, range: 160 }
  assert.equal(upkeepPick([cand(a), cand(b), cand(c)], now, o)?.job.id, 'b')
  assert.equal(upkeepPick([cand(a), cand(b, { dist: 200 }), cand(c)], now, o)?.job.id, 'a')
  assert.equal(upkeepPick([cand(c)], now, o), null)
  // no print yet: waits a round
  assert.equal(upkeepPick([cand(b, { design: undefined }), cand(a)], now, o)?.job.id, 'a')
  // under a build in progress: left alone
  assert.equal(upkeepPick([cand(b)], now, { ...o, busy: [box(100, -150, 120, -140)] }), null)
  // a pass cut short goes first, then a changed design, then the clock
  const cut = palace({ id: 'cut', upkeepCursor: 3, upkeep: upk(now - 1 * MIN) })
  const changed = palace({ id: 'changed', upkeep: upk(now - 1 * MIN, { design: 'old' }) })
  assert.equal(upkeepPick([cand(b), cand(changed), cand(cut)], now, o)?.reason, 'resume')
  assert.deepEqual(upkeepPick([cand(b), cand(changed)], now, o) && upkeepPick([cand(b), cand(changed)], now, o)!.job.id, 'changed')
  // never checked: due by its finish
  const fresh = palace({ id: 'fresh', upkeep: undefined, finishedAt: now - 500 * MIN })
  assert.equal(upkeepPick([cand(fresh, { ran: true }), cand(b, { ran: true })], now, o)?.job.id, 'fresh')
})

test('rotation: a job that always leaves blocks is retried once per code load, not before the others, and gives up when stuck', () => {
  const now = 1000 * MIN
  const o = { everyMin: 30, range: 160 }
  const brasilia = palace({ id: 'brasilia', upkeep: upk(now - 5 * MIN, { left: 1187 }) })
  const colosseum = palace({ id: 'colosseum', upkeep: upk(now - 40 * MIN) })
  // the leftover retry waits behind a job due by its clock
  assert.equal(upkeepPick([cand(brasilia), cand(colosseum)], now, o)?.job.id, 'colosseum')
  assert.deepEqual(upkeepPick([cand(brasilia), cand(colosseum, { ran: true, job: { ...colosseum, upkeep: upk(now) } })], now, o), { job: brasilia, reason: 'retry' })
  // once it ran in this load, only its clock brings it back
  assert.equal(upkeepPick([cand(brasilia, { ran: true })], now, o), null)
  assert.equal(upkeepPick([cand({ ...brasilia, upkeep: upk(now - 31 * MIN, { left: 1187 }) }, { ran: true })], now, o)?.reason, 'due')
  // the same blocks left pass after pass: no retry on a new load any more
  const stuck = { ...brasilia, upkeep: upk(now - 5 * MIN, { left: 1187, stuck: UPKEEP_STUCK_MAX }) }
  assert.equal(upkeepReason(stuck, now, { everyMin: 30, design: 'p', retryLeft: true }), null)
  assert.equal(upkeepStuck(undefined, 1187, 'p'), 0)
  assert.equal(upkeepStuck(upk(0, { left: 1187 }), 1187, 'p'), 1)
  assert.equal(upkeepStuck(upk(0, { left: 1187, stuck: 1 }), 1190, 'p'), 2)
  assert.equal(upkeepStuck(upk(0, { left: 1187, stuck: 1 }), 900, 'p'), 0)
  assert.equal(upkeepStuck(upk(0, { left: 1187, stuck: 1 }), 1187, 'q'), 0)
  assert.equal(upkeepStuck(upk(0, { left: 1187, stuck: 1 }), 0, 'p'), 0)
})

function memStore (init: Record<string, unknown> = {}) {
  const m = new Map(Object.entries(init))
  return { get: (k: string) => m.get(k), set: (k: string, v: unknown) => { m.set(k, structuredClone(v)) }, delete: (k: string) => { m.delete(k) } }
}

test('store: adopted jobs are found and updated in their own list, the own registry untouched', () => {
  const reg = adoptGroupJobs({ history: [palace()] }, 'cathedral', HISTORY).registry
  const storage = memStore({ [JOBS_KEY]: reg })
  const agent = { storage }
  const id = groupTargetId('cathedral', colosseumSpec)
  assert.equal(jobById(agent as never, id)?.name, 'colosseum')
  updateJob(agent as never, id, j => ({ ...j, upkeepCursor: 4 }))
  const after = loadJobs(agent as never)
  assert.equal(after.adopted!.find(j => j.id === id)?.upkeepCursor, 4)
  assert.equal(after.history.length, 1)
  assert.equal(after.active, undefined)
  // an own job finishing keeps the adopted list
  storage.set(JOBS_KEY, { ...after, active: palace({ id: 'new', status: 'running' }) })
  updateJob(agent as never, 'new', j => ({ ...j, status: 'done' }))
  assert.equal(loadJobs(agent as never).adopted!.length, 2)
})
