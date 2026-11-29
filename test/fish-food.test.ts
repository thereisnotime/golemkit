// The fishing rod plan: carried, in a chest, craftable, string from a chest, or none.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rodPlan } from '../src/skills/fishPlan.ts'

test('rodPlan: carried, in a chest, craftable, string from a chest, or none', () => {
  assert.equal(rodPlan({ inv: { fishing_rod: 1 }, stored: {}, canCraft: true }).step, 'have')
  assert.deepEqual(rodPlan({ inv: {}, stored: { fishing_rod: 1 }, canCraft: false }).take, { fishing_rod: 1 })
  assert.equal(rodPlan({ inv: { string: 2, stick: 3 }, stored: {}, canCraft: true }).step, 'craft')
  assert.equal(rodPlan({ inv: { string: 2, spruce_planks: 2 }, stored: {}, canCraft: true }).step, 'craft')
  const w = rodPlan({ inv: { string: 1, stick: 8 }, stored: { string: 3 }, canCraft: true })
  assert.deepEqual([w.step, w.take], ['withdraw', { string: 1 }])
  const p = rodPlan({ inv: { string: 2 }, stored: { oak_planks: 10 }, canCraft: true })
  assert.deepEqual([p.step, p.take], ['withdraw', { oak_planks: 2 }])
  assert.equal(rodPlan({ inv: { string: 2, spruce_log: 1 }, stored: {}, canCraft: true }).step, 'craft')
  assert.equal(rodPlan({ inv: { stick: 3 }, stored: { string: 1 }, canCraft: true }).step, 'none')
  assert.equal(rodPlan({ inv: { string: 2, stick: 3 }, stored: {}, canCraft: false }).step, 'none')
})

