// generationCache.ts: module-level caches of the reloadable layer are emptied when the code
// generation that filled them goes (a hot reload disposes the agents' code scopes), so an old
// generation left in memory doesn't keep blueprints and world cells (docs/guide/hot-reload.md).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Scope } from '../src/core/index.ts'

type Mod = typeof import('../src/skills/generationCache.ts')
let n = 0
/** A fresh copy of the module (its registry is module state), untagged: generation 0. */
const fresh = async (): Promise<Mod> => await import(`../src/skills/generationCache.ts?copy=${++n}`) as Mod
const agentOn = (generation = 0) => ({ codeScope: new Scope(`gen${generation}`), generation })

test('caches without an owner (tests, the viewer) keep entries, oldest out past the limit', async () => {
  const m = await fresh()
  const c = m.generationCache<string, number>(2)
  c.set('a', 1); c.set('b', 2); c.set('c', 3)
  assert.deepEqual([...c.keys()], ['b', 'c'])
  assert.equal(c.get('c'), 3)
  assert.equal(m.cachesGone(), false)
})

test('the last code scope disposed empties every cache and keeps nothing after', async () => {
  const m = await fresh()
  const c = m.generationCache<string, number[]>(4)
  let single: number[] | null = [1]
  m.onCachesGone(() => { single = null })
  const a = agentOn(); const b = agentOn()
  m.holdCaches(a); m.holdCaches(b); m.holdCaches(a)
  c.set('design', [1, 2, 3])
  a.codeScope.dispose()
  assert.equal(c.size, 1, 'another agent of this generation still uses it')
  b.codeScope.dispose()
  assert.equal(c.size, 0)
  assert.equal(single, null)
  assert.equal(m.cachesGone(), true)
  // late code of the old generation (an aborted action finishing) stores nothing
  c.set('design', [4])
  assert.equal(c.get('design'), undefined)
})

test('an agent already on another generation does not hold this one', async () => {
  const m = await fresh()
  const c = m.generationCache<string, number>()
  const old = agentOn(0)
  m.holdCaches(old)
  c.set('x', 1)
  // the reload: old scope disposed, the agent moves to generation 3; old code runs late
  old.codeScope.dispose()
  const moved = agentOn(3)
  m.holdCaches(moved)
  assert.equal(m.cachesGone(), true)
  c.set('x', 2)
  assert.equal(c.size, 0)
})

test('a rollback to this generation caches again', async () => {
  const m = await fresh()
  const c = m.generationCache<string, number>()
  const first = agentOn(0)
  m.holdCaches(first)
  first.codeScope.dispose()
  assert.equal(m.cachesGone(), true)
  // the new generation failed to start: the old one is installed again with a new code scope
  m.holdCaches(agentOn(0))
  assert.equal(m.cachesGone(), false)
  c.set('x', 1)
  assert.equal(c.get('x'), 1)
})

test('a disposed scope or a plain object is ignored', async () => {
  const m = await fresh()
  const s = new Scope('gone'); s.dispose()
  m.holdCaches({ codeScope: s, generation: 0 })
  m.holdCaches({ settings: {} })
  m.holdCaches(null)
  const c = m.generationCache<string, number>()
  c.set('x', 1)
  assert.equal(c.get('x'), 1)
})
