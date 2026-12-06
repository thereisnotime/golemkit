// The group board on disk (src/core/group/boardStore.ts): settings, the atomic update under the
// lock, stale and dead locks broken, and several processes updating one board without losing a change.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileBoardStore, groupSettings, groupBoardPath, defaultGroupsDir } from '../src/core/group/boardStore.ts'
import { postJob, heartbeat, type Board } from '../src/core/group/boardPlan.ts'

const tmp = () => mkdtempSync(join(tmpdir(), 'golem-board-'))

test('settings: a name or an object; bad names mean no group; the directory defaults per user', () => {
  assert.equal(groupSettings(undefined), null)
  assert.equal(groupSettings('Bad Name'), null)
  const s = groupSettings('cathedral', { HOME: '/home/x' } as NodeJS.ProcessEnv)!
  assert.equal(s.name, 'cathedral')
  assert.equal(s.leaseMs, 60_000)
  assert.equal(s.renewMs, 15_000)
  assert.equal(groupSettings({ name: 'b', dir: '/srv/boards', leaseS: 30, renewS: 20 })!.renewMs, 10_000) // at most a third of the lease
  assert.equal(groupBoardPath({ name: 'b', dir: '/srv/boards' }), '/srv/boards/b/board.json')
  assert.equal(defaultGroupsDir({ GOLEMKIT_GROUPS_DIR: '/t/g' } as NodeJS.ProcessEnv), '/t/g')
  assert.equal(defaultGroupsDir({ XDG_DATA_HOME: '/d' } as NodeJS.ProcessEnv), '/d/golemkit/groups')
})

test('update: writes atomically, only when the board changed, and leaves no lock or temp file', async () => {
  const dir = tmp()
  try {
    const path = join(dir, 'g', 'board.json')
    const store = fileBoardStore(path, 'g')
    assert.equal(store.read().job, undefined)
    await store.update(b => ({ board: b, value: null }))
    assert.equal(existsSync(path), false) // nothing changed, nothing written
    const id = await store.update(b => { const r = postJob(b, { id: 'j1', kind: 'build', name: 'x', spec: {}, units: [], by: 'Jax', now: 1 }); return { board: r.board, value: r.job.id } })
    assert.equal(id, 'j1')
    assert.equal(store.read().job!.id, 'j1')
    assert.deepEqual(readdirSync(join(dir, 'g')), ['board.json'])
    // a broken file reads as an empty board
    writeFileSync(path, '{not json')
    assert.equal(store.read().job, undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('locks: a stale lock and a lock of a dead process are broken; a live fresh one makes the update wait', async () => {
  const dir = tmp()
  try {
    const path = join(dir, 'board.json')
    const store = fileBoardStore(path, 'g', { staleMs: 500, waitMs: 300 })
    // a lock of a process that is gone (this host)
    writeFileSync(`${path}.lock`, `999999999 ${(await import('node:os')).hostname()} x 0`)
    await store.update(b => ({ board: { ...b, history: [] }, value: null }))
    assert.equal(existsSync(`${path}.lock`), false)
    // a live one (this process) held: the update waits, then gives up
    writeFileSync(`${path}.lock`, `${process.pid} ${(await import('node:os')).hostname()} y ${Date.now()}`)
    await assert.rejects(store.update(b => ({ board: b, value: null })), /lock held too long/)
    // the same lock gone stale: broken
    const old = (Date.now() - 5_000) / 1000
    utimesSync(`${path}.lock`, old, old)
    await store.update(b => ({ board: b, value: null }))
    assert.equal(existsSync(`${path}.lock`), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('three processes updating one board 40 times each lose no change', async () => {
  const dir = tmp()
  try {
    const path = join(dir, 'board.json')
    const store = fileBoardStore(path, 'g')
    await store.update(b => { const r = postJob(b, { id: 'j', kind: 'build', name: 'x', spec: { n: 0 }, units: [], by: 'test', now: 1 }); return { board: r.board, value: null } })
    const worker = `
      import { fileBoardStore } from ${JSON.stringify(new URL('../src/core/group/boardStore.ts', import.meta.url).href)}
      const store = fileBoardStore(process.argv[1], 'g')
      for (let i = 0; i < 40; i++) {
        await store.update(b => ({ board: { ...b, job: { ...b.job, spec: { n: b.job.spec.n + 1 } } }, value: null }))
      }
    `
    const run = () => new Promise<number>((resolve, reject) => {
      const p = spawn(process.execPath, ['--input-type=module', '-e', worker, path], { stdio: ['ignore', 'ignore', 'inherit'] })
      p.on('exit', code => resolve(code ?? 1))
      p.on('error', reject)
    })
    const codes = await Promise.all([run(), run(), run()])
    assert.deepEqual(codes, [0, 0, 0])
    const b: Board = store.read()
    assert.equal(b.job!.spec.n, 120)
    assert.equal(heartbeat(b, 'x', 1).job!.members.x!.seen, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
