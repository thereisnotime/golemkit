import { test } from 'node:test'
import assert from 'node:assert/strict'
import { propPath, fallsDown, type P3 } from '../src/skills/propPlan.ts'

const k = (p: P3) => `${p.x},${p.y},${p.z}`
const world = (solid: P3[]) => { const s = new Set(solid.map(k)); return (p: P3) => s.has(k(p)) }

test('props: none needed when the block already touches something', () => {
  const solid = world([{ x: 0, y: 0, z: 0 }])
  assert.deepEqual(propPath({ x: 0, y: 1, z: 0 }, solid, p => !solid(p)), [])
})

test('props: a diagonal wall block over a 2-high opening gets a chain down to the wall below', () => {
  // live: the ice palace tower at 88 75 -110: packed ice whose face neighbours are all empty
  // (the wall runs diagonally), over a 2-high opening, the wall going on at y 72
  const solid = world([{ x: 0, y: 0, z: 0 }, { x: 1, y: 3, z: -1 }, { x: -1, y: 3, z: 1 }])
  // with room beside it, one prop next to the wall does
  assert.equal(propPath({ x: 0, y: 3, z: 0 }, solid, p => !solid(p) && p.y >= 1)?.length, 1)
  // only the opening below free: a chain down to the wall below, the supported end first
  const chain = propPath({ x: 0, y: 3, z: 0 }, solid, p => p.x === 0 && p.z === 0 && p.y >= 1 && p.y <= 2)
  assert.deepEqual(chain, [{ x: 0, y: 1, z: 0 }, { x: 0, y: 2, z: 0 }])
})

test('props: only through free cells, and none past the limit', () => {
  const solid = world([{ x: 0, y: 0, z: 0 }])
  // the cells straight below are not free (part of the build): it goes round
  const busy = new Set(['0,1,0', '0,2,0'])
  const chain = propPath({ x: 0, y: 3, z: 0 }, solid, p => !solid(p) && !busy.has(k(p)))
  assert.ok(chain && chain.length > 2)
  assert.ok(chain.every(p => !busy.has(k(p))))
  const first = chain[0]!
  assert.ok([[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]].some(([dx, dy, dz]) => solid({ x: first.x + dx!, y: first.y + dy!, z: first.z + dz! })), 'starts on something solid')
  const last = chain[chain.length - 1]!
  assert.equal(Math.abs(last.x) + Math.abs(last.y - 3) + Math.abs(last.z), 1, 'ends beside the block')
  assert.equal(propPath({ x: 0, y: 20, z: 0 }, solid, p => !solid(p), 5), null)
})

test('props: blocks that fall are never props', () => {
  assert.equal(fallsDown('sand'), true)
  assert.equal(fallsDown('red_sand'), true)
  assert.equal(fallsDown('white_concrete_powder'), true)
  assert.equal(fallsDown('packed_ice'), false)
  assert.equal(fallsDown('sandstone'), false)
})
