import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clusters, fmtScan } from '../src/skills/scanPlan.ts'

test('scan: touching cells are one cluster, biggest first, with their box', () => {
  const pool = Array.from({ length: 10 }, (_, i) => ({ x: i, y: 61, z: 0 }))
  const puddle = [{ x: 50, y: 59, z: 50 }, { x: 51, y: 60, z: 51 }] // diagonal: still one
  const cs = clusters([...puddle, ...pool])
  assert.equal(cs.length, 2)
  assert.deepEqual(cs[0], { count: 10, min: { x: 0, y: 61, z: 0 }, max: { x: 9, y: 61, z: 0 } })
  assert.equal(cs[1]!.count, 2)
  assert.equal(fmtScan('water', []), 'no water there')
  assert.match(fmtScan('water', [...pool, ...puddle]), /^12 water in 2 places: 10 at 0 61 0 \.\. 9 61 0; 2 at 50 59 50 \.\. 51 60 51$/)
})
