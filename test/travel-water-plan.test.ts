// Long trips across water (src/skills/travelWaterPlan.ts): every air break makes water dearer for
// the rest of the trip, breaks are remembered by place, and a trip gives up after maxAirBreaks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { travelWaterSettings, newTravelWaterMemory, recordTravelAirBreak, recentAirBreaksNear, pruneTravelWater, waterCostAfter, afterAirBreak, TRAVEL_WATER_DEFAULTS } from '../src/skills/travelWaterPlan.ts'

const s = TRAVEL_WATER_DEFAULTS
const MIN = 60_000

test('travel settings: defaults and per-key fallback', () => {
  assert.deepEqual(travelWaterSettings(undefined), { maxAirBreaks: 4, waterCostFactor: 4, maxWaterCost: 80, rememberMinutes: 30, rememberRadius: 48 })
  assert.deepEqual(travelWaterSettings({ maxAirBreaks: 2, waterCostFactor: 0, rememberRadius: 'far' }), { ...s, maxAirBreaks: 2 })
  assert.deepEqual(travelWaterSettings([3]), s)
})

test('water gets dearer with every air break, capped, never below the base', () => {
  for (const base of [1, 3, 12]) {
    let last = base
    for (let b = 1; b <= 6; b++) {
      const c = waterCostAfter(base, b, s)
      assert.ok(c >= last, `base ${base}, ${b} breaks: ${c} >= ${last}`)
      assert.ok(c <= Math.max(base, s.maxWaterCost))
      last = c
    }
  }
  assert.equal(waterCostAfter(3, 0, s), 3)
  assert.equal(waterCostAfter(3, 1, s), 12)
  assert.equal(waterCostAfter(3, 5, s), 80)
  assert.equal(waterCostAfter(200, 2, s), 200)
  assert.equal(waterCostAfter(3, 4, { ...s, waterCostFactor: 1 }), 3)
})

test('gives up after maxAirBreaks of its own; remembered breaks only raise the cost', () => {
  for (let max = 1; max <= 6; max++) {
    const t = { ...s, maxAirBreaks: max }
    for (let b = 1; b <= max; b++) {
      const r = afterAirBreak({ tripBreaks: b, recentBreaks: 9, base: 3 }, t)
      assert.equal(r.giveUp, b >= max)
      assert.equal(r.liquidCost, waterCostAfter(3, b + 9, t))
    }
  }
  // the first break of a retry from a shore where trips sank already: dearer water, not a give-up
  const retry = afterAirBreak({ tripBreaks: 1, recentBreaks: 3, base: 3 }, s)
  assert.equal(retry.giveUp, false)
  assert.ok(retry.liquidCost > afterAirBreak({ tripBreaks: 1, recentBreaks: 0, base: 3 }, s).liquidCost || retry.liquidCost === s.maxWaterCost)
})

test('air breaks are remembered by place for rememberMinutes', () => {
  const mem = newTravelWaterMemory()
  // random spots: breaks within the radius count, those outside or too old don't
  let seed = 7
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
  for (let i = 0; i < 50; i++) {
    const m = newTravelWaterMemory()
    const at = { x: Math.round(rnd() * 2000 - 1000), z: Math.round(rnd() * 2000 - 1000) }
    const d = rnd() * 2 * s.rememberRadius
    const a = rnd() * Math.PI * 2
    recordTravelAirBreak(m, { x: at.x + Math.cos(a) * d, z: at.z + Math.sin(a) * d }, 0, s)
    assert.equal(recentAirBreaksNear(m, at, MIN, s), d <= s.rememberRadius ? 1 : 0)
    assert.equal(recentAirBreaksNear(m, at, s.rememberMinutes * MIN, s), 0)
  }
  recordTravelAirBreak(mem, { x: 786, z: -8 }, 0, s)
  recordTravelAirBreak(mem, { x: 783, z: 0 }, MIN, s)
  assert.equal(recentAirBreaksNear(mem, { x: 790, z: -5 }, 2 * MIN, s), 2)
  pruneTravelWater(mem, 30.5 * MIN, s)
  assert.equal(mem.breaks.length, 1)
  const off = { ...s, rememberMinutes: 0 }
  const none = newTravelWaterMemory()
  recordTravelAirBreak(none, { x: 0, z: 0 }, 0, off)
  assert.equal(recentAirBreaksNear(none, { x: 0, z: 0 }, 0, off), 0)
})
