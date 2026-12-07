import { test } from 'node:test'
import assert from 'node:assert/strict'

test('breather lets timers run inside a loop of settled awaits', async () => {
  const { breather } = await import('../src/core/action.ts')
  let fired = false
  setTimeout(() => { fired = true }, 0)
  const breathe = breather(5)
  const until = Date.now() + 60
  while (Date.now() < until) { await Promise.resolve(); await breathe() }
  assert.ok(fired, 'a timer fired while the loop ran')
})
