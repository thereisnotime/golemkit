// Falls and spawn protection (src/skills/descendPlan.ts); the way down from a tree top is
// localPlan's (test/local-plan.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fallDamage, safeFall, dynamicMaxDropDown, descendSettings, DESCEND_DEFAULTS, spawnSquare, inSquare
} from '../src/skills/descendPlan.ts'

test('fall damage: 3 blocks free, then one per block; water none, hay a fifth, slime none, leaves full', () => {
  assert.equal(fallDamage(3), 0)
  assert.equal(fallDamage(4), 1)
  assert.equal(fallDamage(10), 7)
  assert.equal(fallDamage(30, { kind: 'water' }), 0)
  assert.equal(fallDamage(13, { kind: 'solid', name: 'hay_block' }), 2)
  assert.equal(fallDamage(20, { kind: 'solid', name: 'slime_block' }), 0)
  assert.equal(fallDamage(7, { kind: 'leaves', name: 'oak_leaves' }), 4)
})

test('a fall is safe when it leaves the margin', () => {
  assert.ok(safeFall(3, 20, 6))
  assert.ok(safeFall(14, 20, 6))
  assert.ok(!safeFall(15, 20, 6))
  assert.ok(safeFall(0, 2, 6), 'no damage is always fine')
  assert.ok(!safeFall(1, 6.5, 6))
})

test('dynamic maxDropDown: bigger drops at full health, the default 4 at low health, capped', () => {
  assert.equal(dynamicMaxDropDown(20, 6, 10), 11, 'a 10 block fall (7 damage) leaves 13')
  assert.equal(dynamicMaxDropDown(20, 6, 40), 18, 'a 17 block fall leaves 6')
  assert.equal(dynamicMaxDropDown(8, 6, 10), 6, 'a 5 block fall leaves 6')
  assert.equal(dynamicMaxDropDown(4, 6, 10), 4, 'never under the library default')
  assert.equal(dynamicMaxDropDown(20, 6, 3), 4)
})

test('settings: defaults and bounds', () => {
  assert.deepEqual(descendSettings(undefined), DESCEND_DEFAULTS)
  assert.deepEqual(descendSettings({ enabled: false, healthMargin: 4, maxDrop: 6 }), { enabled: false, healthMargin: 4, maxDrop: 6 })
  assert.equal(descendSettings({ maxDrop: 99 }).maxDrop, DESCEND_DEFAULTS.maxDrop)
})

test('spawn square: inferred from a refusal near world spawn, not from one far away', () => {
  const spawn = { x: 545, z: 45 }
  const sq = spawnSquare([{ x: 542, z: 42 }], spawn, 16)
  assert.deepEqual(sq, { x: 545, z: 45, radius: 16 })
  assert.ok(inSquare({ x: 547, z: 33 }, sq), 'the spruce Pax was stuck on')
  assert.ok(inSquare({ x: 561, z: 61 }, sq))
  assert.ok(!inSquare({ x: 562, z: 45 }, sq))
  assert.equal(spawnSquare([{ x: 900, z: 45 }], spawn, 16), null)
  assert.equal(spawnSquare([{ x: 542, z: 42 }], null, 16), null)
  assert.equal(spawnSquare([{ x: 542, z: 42 }], spawn, 0), null, 'radius 0: no spawn protection')
  assert.equal(spawnSquare([], spawn, 16), null)
})

test('spawn square: a break the server let through inside it proves the guess wrong (Pax, 543 84 67)', async () => {
  const { spawnSquare } = await import('../src/skills/descendPlan.ts')
  const zones = [{ x: 542, z: 42 }]
  const spawn = { x: 546, z: 58 }
  assert.deepEqual(spawnSquare(zones, spawn, 16), { x: 546, z: 58, radius: 16 })
  assert.equal(spawnSquare(zones, spawn, 16, 4, [{ x: 543, z: 67 }]), null)
  // one outside the square changes nothing
  assert.deepEqual(spawnSquare(zones, spawn, 16, 4, [{ x: 600, z: 67 }]), { x: 546, z: 58, radius: 16 })
})
