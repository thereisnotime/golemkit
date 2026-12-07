import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clearJob } from '../src/skills/bigBuild.ts'

// a fake world: an old quartz wall at x 0, water at x 1, a player's marked block at x 2, stone at x 3
const world: Record<string, string> = { '0,60,0': 'quartz_block', '1,60,0': 'water', '2,60,0': 'sea_lantern', '3,60,0': 'stone' }
const ctx = { bot: { entity: { position: { set: (x: number, y: number, z: number) => ({ x, y, z }), clone () { return this } } }, blockAt: (v: { x: number, y: number, z: number }) => ({ name: world[`${Math.floor(v.x)},${Math.floor(v.y)},${Math.floor(v.z)}`] ?? 'air' }) } } as any
const plan = { bp: { name: 'x', cells: [] }, cells: [], was: new Map(), roles: {} } as any
const at = (x: number) => ({ x, y: 60, z: 0 })

test('owner-ordered clear units take any unmarked block in an air cell; others leave non-natural ones', () => {
  const marks = new Set(['2,60,0'])
  const o = { label: 'c', origin: at(0), facing: 'south' as const, cells: [], marks }
  const owner = clearJob(ctx, plan, { ...o, ownerOrdered: true })
  assert.equal(owner.owns(at(0)), true, 'the old wall goes')
  assert.equal(owner.owns(at(2)), false, "a player's marked block stays")
  assert.equal(owner.leave!(at(1)), false, 'water is never left')
  const plain = clearJob(ctx, plan, o)
  assert.equal(plain.owns(at(0)), false)
  assert.equal(plain.leave!(at(0)), true, 'not owner-ordered: a non-natural block is left')
  assert.equal(plain.leave!(at(3)), false, 'natural ground is cleared either way')
})
