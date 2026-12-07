// The group work board (src/core/group/boardPlan.ts): posting and joining, claims, leases, expiry,
// refused renewals, dependencies, failures, the final check, marks, and a restart (the board as
// JSON on disk and back).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyBoard, normalizeBoard, postJob, claimUnit, renewLease, completeUnit, releaseUnit, claimFinal, renewFinal, finishJob,
  controlJob, updateBoardMarks, groupProgress, fmtGroupStatus, readyUnits, allUnitsFinished, type Board, type BoardUnit
} from '../src/core/group/boardPlan.ts'

const L = 60_000
// two levels of two strips: units 2 and 3 sit on 0 and 1
const units = (): BoardUnit[] => [
  { i: 0, level: 0, deps: [], weight: 100, state: 'todo', area: { x0: 0, x1: 9 } },
  { i: 1, level: 0, deps: [], weight: 100, state: 'todo', area: { x0: 10, x1: 19 } },
  { i: 2, level: 1, deps: [0, 1], weight: 50, state: 'todo', area: { x0: 0, x1: 9 } },
  { i: 3, level: 1, deps: [1], weight: 50, state: 'todo', area: { x0: 10, x1: 19 } }
]
const spec = { design: 'brasilia_cathedral', at: '0,60,0' }
const same = (a: Record<string, unknown>, b: Record<string, unknown>) => a.design === b.design && a.at === b.at
const post = (b: Board, by: string, now: number, s: Record<string, unknown> = spec) => postJob(b, { id: `j${now}`, kind: 'build', name: 'cathedral', spec: s, units: units(), by, orderedBy: 'pe4ka', now, same })
const claim = (b: Board, bot: string, now: number) => claimUnit(b, bot, now, { leaseMs: L })

test('posting: the first post wins, the same order from another bot joins, a different job later replaces', () => {
  let { board, outcome } = post(emptyBoard('cathedral'), 'Jax', 1000)
  assert.equal(outcome, 'posted')
  const r = post(board, 'Rax', 1500)
  assert.equal(r.outcome, 'joined')
  assert.equal(r.board.job!.id, 'j1000')
  assert.deepEqual(Object.keys(r.board.job!.members).sort(), ['Jax', 'Rax'])
  // another bot posting a slightly different spot within the join window is the same order
  assert.equal(post(r.board, 'Rax', 2000, { design: 'brasilia_cathedral', at: '1,60,0' }).outcome, 'joined')
  // later, another place: replaced, the old one archived as stopped
  const later = post(r.board, 'Rax', 100_000, { design: 'brasilia_cathedral', at: '500,60,0' })
  assert.equal(later.outcome, 'replaced')
  assert.equal(later.board.history.at(-1)!.status, 'stopped')
  board = later.board
  assert.equal(board.job!.postedBy, 'Rax')
  ;({ board, outcome } = post(board, 'Jax', 200_000, { design: 'brasilia_cathedral', at: '500,60,0' }))
  assert.equal(outcome, 'joined')
})

test('claims: two bots take different units of the lowest level, spread apart; deps hold the next level', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  const a = claim(b, 'Jax', 10); b = a.board
  const r = claim(b, 'Rax', 20); b = r.board
  assert.equal(a.unit!.i, 0)
  assert.equal(r.unit!.i, 1)
  assert.equal(claim(b, 'Pip', 30).unit, undefined) // nothing ready: 2 and 3 wait for 0 and 1
  b = completeUnit(b, 'Rax', 1, 40).board
  // 3 rests on 1 only: ready; 2 still waits for 0
  assert.deepEqual(readyUnits(b.job!, 50).map(u => u.i), [3])
  const r2 = claim(b, 'Rax', 50); b = r2.board
  assert.equal(r2.unit!.i, 3)
  // claiming again returns the unit it holds, with a fresh lease
  const again = claim(b, 'Rax', 60)
  assert.equal(again.unit!.i, 3)
  assert.equal(again.renewed, true)
  assert.equal(again.unit!.leaseUntil, 60 + L)
})

test('spread: among ready units of the lowest level the score picks the one far from the others', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  b = { ...b, job: { ...b.job!, units: [0, 1, 2, 3].map(i => ({ i, level: 0, deps: [], weight: 1, state: 'todo' as const, area: { x0: i * 10, x1: i * 10 + 9 } })) } }
  b = claim(b, 'Jax', 1).board
  const score = (u: BoardUnit, others: BoardUnit[]) => Math.min(...others.map(o => Math.abs(o.area!.x0! - u.area!.x0!)))
  const r = claimUnit(b, 'Rax', 2, { leaseMs: L, score })
  assert.equal(r.unit!.i, 3)
})

test('leases: renewal keeps the unit, an expired lease puts it back, the old holder is refused and drops it', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  b = claim(b, 'Jax', 0).board
  let rn = renewLease(b, 'Jax', 0, 15_000, L)
  assert.ok(rn.ok)
  b = rn.board
  assert.equal(b.job!.units[0]!.leaseUntil, 15_000 + L)
  // Jax dies: nobody renews; past the lease Rax takes unit 0 (it is the lowest)
  const t = 15_000 + L + 1
  const r = claim(b, 'Rax', t)
  assert.equal(r.unit!.i, 0)
  b = r.board
  rn = renewLease(b, 'Jax', 0, t + 1, L)
  assert.equal(rn.ok, false)
  // and a late release by Jax does nothing to Rax's claim
  assert.equal(releaseUnit(b, 'Jax', 0, t + 2).job!.units[0]!.holder, 'Rax')
  // an expired lease nobody took yet is still refused: the unit went back on the board
  let c = claim(post(emptyBoard('g'), 'Jax', 0).board, 'Jax', 0).board
  assert.equal(renewLease(c, 'Jax', 0, L + 5, L).ok, false)
  c = claim(c, 'Jax', L + 5).board
  assert.equal(c.job!.units[0]!.holder, 'Jax')
})

test('done is done: completing a unit someone else holds counts, completing twice is harmless', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  b = claim(b, 'Jax', 0).board
  b = completeUnit(b, 'Rax', 0, 5, { ms: 5 }).board
  assert.equal(b.job!.units[0]!.state, 'done')
  assert.equal(b.job!.units[0]!.doneBy, 'Rax')
  assert.equal(b.job!.units[0]!.holder, undefined)
  const again = completeUnit(b, 'Jax', 0, 6)
  assert.ok(again.ok)
  assert.equal(again.board.job!.units[0]!.doneBy, 'Rax')
})

test('failures back off, doubling, and the unit is skipped after maxFails', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  b = claim(b, 'Jax', 0).board
  b = releaseUnit(b, 'Jax', 0, 100, { failed: true, backoffMs: 1000, maxFails: 3 })
  assert.equal(b.job!.units[0]!.notBefore, 1100)
  assert.equal(claim(b, 'Jax', 500).unit!.i, 1) // 0 is backing off
  b = claim(b, 'Rax', 1200).board
  assert.equal(b.job!.units[0]!.holder, 'Rax')
  b = releaseUnit(b, 'Rax', 0, 1300, { failed: true, backoffMs: 1000, maxFails: 3 })
  assert.equal(b.job!.units[0]!.notBefore, 3300)
  b = claim(b, 'Rax', 3400).board
  b = releaseUnit(b, 'Rax', 0, 3500, { failed: true, backoffMs: 1000, maxFails: 3 })
  assert.equal(b.job!.units[0]!.state, 'skipped')
  // a release that is not a failure just puts it back
  let c = claim(post(emptyBoard('g'), 'Jax', 0).board, 'Jax', 0).board
  c = releaseUnit(c, 'Jax', 0, 10)
  assert.equal(claim(c, 'Rax', 11).unit!.i, 0)
})

test('the final check: one bot under a lease once every unit is finished, then the job is done', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  assert.equal(claimFinal(b, 'Jax', 1).ok, false)
  for (const i of [0, 1, 2, 3]) b = completeUnit(b, 'Jax', i, 10 + i).board
  assert.ok(allUnitsFinished(b.job!))
  const f = claimFinal(b, 'Jax', 20, L)
  assert.ok(f.ok)
  b = f.board
  assert.equal(claimFinal(b, 'Rax', 30, L).ok, false)
  assert.ok(renewFinal(b, 'Jax', 40, L).ok)
  // Jax gone: past the lease Rax takes the final check over
  const r = claimFinal(b, 'Rax', 20 + L + 1, L)
  assert.ok(r.ok)
  b = finishJob(r.board, 'Rax', 20 + L + 100, '100/100 blocks')
  assert.equal(b.job, undefined)
  assert.equal(b.history.at(-1)!.status, 'done')
  assert.equal(b.history.at(-1)!.final?.result, '100/100 blocks')
})

test('stop, pause and resume: nothing is claimed while paused; renewals are refused after a stop', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  b = claim(b, 'Jax', 0).board
  let r = controlJob(b, 'pause', 10)
  b = r.board
  assert.equal(b.job!.status, 'paused')
  assert.equal(claim(b, 'Rax', 11).unit, undefined)
  assert.equal(renewLease(b, 'Jax', 0, 12, L).ok, false)
  // asking for the same job again resumes it
  const again = post(b, 'Rax', 13)
  assert.equal(again.outcome, 'resumed')
  r = controlJob(again.board, 'stop', 20)
  assert.equal(r.board.job, undefined)
  assert.equal(r.board.history.at(-1)!.status, 'stopped')
  assert.match(controlJob(r.board, 'stop', 30).message, /no group job/)
})

test('marks: player-made cells are added once, removed when built over, kept to the cap', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  let r = updateBoardMarks(b, ['1,2,3', '4,5,6'])
  assert.ok(r.changed)
  b = r.board
  r = updateBoardMarks(b, ['1,2,3'])
  assert.equal(r.changed, false)
  r = updateBoardMarks(b, [], ['1,2,3'])
  assert.deepEqual(r.board.job!.marks, ['4,5,6'])
})

test('a restart: the board survives as JSON; done units stay done, leases run on the clock', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  b = completeUnit(claim(b, 'Jax', 0).board, 'Jax', 0, 100, { ms: 100 }).board
  b = claim(b, 'Rax', 200).board
  const back = normalizeBoard(JSON.parse(JSON.stringify(b)), 'g')
  assert.deepEqual(back, JSON.parse(JSON.stringify(b)))
  assert.equal(back.job!.units[0]!.state, 'done')
  // Rax restarted after its lease ran out: it claims again and gets a ready unit
  const r = claim(back, 'Rax', 200 + L + 1)
  assert.equal(r.unit!.i, 1)
  assert.deepEqual(normalizeBoard('garbage', 'g'), emptyBoard('g'))
  assert.deepEqual(normalizeBoard(null, 'g'), emptyBoard('g'))
})

test('progress: units, percent by weight, who works on what, an ETA once something is done', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  assert.equal(groupProgress(b.job!, 0).etaMin, null)
  b = completeUnit(claim(b, 'Jax', 0).board, 'Jax', 0, 60_000, { ms: 60_000 }).board
  b = claim(b, 'Rax', 60_000).board
  const p = groupProgress(b.job!, 60_000)
  assert.equal(p.done, 1)
  assert.equal(p.total, 4)
  assert.equal(p.pct, 33)
  assert.deepEqual(p.workers.map(w => [w.bot, w.unit]), [['Rax', 1]])
  assert.equal(p.etaMin, 2)
  const line = fmtGroupStatus(b.job!, 60_000, 'cathedral')
  assert.match(line, /1\/4 units/)
  assert.match(line, /Rax on unit 2/)
  assert.match(line, /ETA ~2 min/)
})

test('redo puts units back to todo; redo_skipped only the skipped ones', () => {
  let b = post(emptyBoard('g'), 'Jax', 0).board
  const units = b.job!.units.map((u, i) => i === 0 ? { ...u, state: 'skipped' as const, fails: 5, doneBy: 'Rax' } : { ...u, state: 'done' as const, doneBy: 'Jax' })
  b = { ...b, job: { ...b.job!, units, final: { holder: 'Rax', leaseUntil: 99 } } }
  const s = controlJob(b, 'redo_skipped', 10)
  assert.equal(s.board.job!.units.filter(u => u.state === 'todo').length, 1)
  assert.equal(s.board.job!.units[0]!.fails, undefined)
  assert.equal(s.board.job!.final, undefined)
  const all = controlJob(b, 'redo', 10)
  assert.ok(all.board.job!.units.every(u => u.state === 'todo' && !u.doneBy))
  assert.match(all.message, /redo \d+ unit/)
  assert.match(controlJob(all.board, 'redo_skipped', 11).message, /nothing to redo/)
})
