// The step guard (src/skills/stepGuard.ts): production Pax walked through a lava stream while
// fighting a zombie during defend and burned (06 Dec 2026, 557 66 3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stepGuard, saferDirection, keysDirection, directionKeys, columnsAhead, lavaNear, type BlockRead, type GuardBlock } from '../src/skills/stepGuard.ts'

const SOLID = new Set(['stone', 'grass_block', 'dirt', 'magma_block', 'cobblestone'])

/** A flat world: ground (stone) at y 63 and below, air above, with `blocks` overriding cells. */
function world (blocks: Record<string, string> = {}, floor = 63): BlockRead {
  return (x, y, z) => {
    if (y < -64) return null
    const n = blocks[`${x},${y},${z}`] ?? (y <= floor ? 'stone' : 'air')
    return { name: n, solid: SOLID.has(n) } satisfies GuardBlock
  }
}
const at = { x: 0.5, y: 64, z: 0.5 }
const EAST = { x: 1, z: 0 }

test('safe ground: allowed, walking and sprinting', () => {
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world(), health: 20 }).allow, true)
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world(), health: 20, reach: 2 }).allow, true)
})

test('lava ahead at the feet: denied', () => {
  const v = stepGuard({ pos: at, dir: EAST, read: world({ '1,64,0': 'lava' }), health: 20 })
  assert.equal(v.allow, false)
  assert.match(v.why!, /lava/)
})

test('lava two blocks ahead: only a sprint (reach 2) is denied, a walk is not into it', () => {
  const r = world({ '3,64,0': 'lava' })
  assert.equal(stepGuard({ pos: at, dir: EAST, read: r, health: 20, reach: 2 }).allow, false)
})

test('flowing lava beside the next cell: denied (within a block)', () => {
  const v = stepGuard({ pos: at, dir: EAST, read: world({ '2,64,1': 'lava' }), health: 20 })
  assert.equal(v.allow, false)
  assert.equal(v.why, 'lava within a block')
})

test('a lava pool flush with the ground next to the next cell: denied', () => {
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '2,63,0': 'lava' }), health: 20 }).allow, false)
})

test('lava under a 1 block drop: denied', () => {
  const v = stepGuard({ pos: at, dir: EAST, read: world({ '1,63,0': 'air', '1,62,0': 'lava' }), health: 20 })
  assert.equal(v.allow, false)
  assert.match(v.why!, /lava below a 1 block drop/)
})

test('fire, magma, powder snow, cobweb, cactus ahead: denied', () => {
  for (const [k, n] of [['1,64,0', 'fire'], ['1,64,0', 'powder_snow'], ['1,64,0', 'cobweb'], ['1,64,0', 'cactus'], ['1,64,0', 'sweet_berry_bush'], ['1,64,0', 'wither_rose'], ['1,63,0', 'magma_block'], ['1,63,0', 'powder_snow']] as const) {
    assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ [k]: n }), health: 20 }).allow, false, n)
  }
  // a step up onto magma
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '1,64,0': 'magma_block' }), health: 20 }).allow, false)
})

test('fire resistance: fire is fine, lava never', () => {
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '1,64,0': 'fire' }), health: 20, wear: { fireResistance: true } }).allow, true)
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '1,64,0': 'lava' }), health: 20, wear: { fireResistance: true } }).allow, false)
})

test('drops: by health and the margin, into water always, the void never, maxFall when asked', () => {
  const hole: Record<string, string> = {}
  for (let y = 63; y >= 54; y--) hole[`1,${y},0`] = 'air' // a 10 block drop
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world(hole), health: 20 }).allow, true, '7 damage leaves 13')
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world(hole), health: 10 }).allow, false, '7 damage at 10 health')
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ ...hole, '1,53,0': 'water' }), health: 4 }).allow, true)
  const voidCol: BlockRead = (x, y, z) => x === 1 && z === 0 ? (y >= -64 ? { name: 'air', solid: false } : null) : world()(x, y, z)
  assert.match(stepGuard({ pos: at, dir: EAST, read: voidCol, health: 20 }).why!, /void|deeper/)
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '1,63,0': 'air', '1,62,0': 'air' }), health: 20, maxFall: 1 }).allow, false)
})

test('a wall or a step up: allowed (the collision stops it)', () => {
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '1,64,0': 'stone', '1,65,0': 'stone' }), health: 20 }).allow, true)
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '1,64,0': 'stone' }), health: 20 }).allow, true)
})

test('unloaded: denied', () => {
  const r: BlockRead = (x, y, z) => x >= 1 ? null : world()(x, y, z)
  assert.equal(stepGuard({ pos: at, dir: EAST, read: r, health: 20 }).allow, false)
})

test('beside lava already: moving away is allowed, along it or closer is not', () => {
  const r = world({ '0,64,-1': 'lava' }) // lava north of the bot
  assert.equal(stepGuard({ pos: at, dir: { x: 0, z: 1 }, read: r, health: 20 }).allow, true, 'south, away')
  assert.equal(stepGuard({ pos: at, dir: EAST, read: r, health: 20 }).allow, false, 'east, still beside it')
})

test('in lava or fire already: every move is allowed (getting out comes first)', () => {
  assert.equal(stepGuard({ pos: at, dir: EAST, read: world({ '0,64,0': 'lava', '1,64,0': 'lava' }), health: 20 }).allow, true)
})

test('safer direction: the allowed one closest to the intended, within 90 degrees', () => {
  const r = world({ '1,64,0': 'lava', '1,64,1': 'lava', '1,64,-1': 'lava' }) // a lava line to the east
  const g = { pos: at, dir: EAST, read: r, health: 20 }
  const s = saferDirection(g)
  assert.ok(s)
  assert.ok(Math.abs(s!.x) < 1e-6 && Math.abs(Math.abs(s!.z) - 1) < 1e-6, `north or south, got ${JSON.stringify(s)}`)
  // no allowed direction within 90 degrees: lava on three sides at a distance
  const boxed = world({ '1,64,0': 'lava', '0,64,1': 'lava', '0,64,-1': 'lava' })
  assert.equal(saferDirection({ pos: at, dir: EAST, read: boxed, health: 20 }), null)
})

test('keys and directions agree (yaw 0 faces -z)', () => {
  const f = keysDirection({ forward: true }, 0)
  assert.ok(Math.abs(f.x) < 1e-9 && Math.abs(f.z + 1) < 1e-9)
  const r = keysDirection({ right: true }, 0)
  assert.ok(Math.abs(r.x - 1) < 1e-9, 'right of -z is +x')
  assert.deepEqual(directionKeys({ x: 1, z: 0 }, 0), { forward: false, back: false, left: false, right: true })
  assert.deepEqual(directionKeys({ x: -1, z: -1 }, 0), { forward: true, back: false, left: true, right: false })
  assert.equal(keysDirection({}, 1).x, 0)
})

test('columns ahead cover the 0.6 wide body; lavaNear counts the 3x3 from the floor to above the head', () => {
  const cols = columnsAhead({ x: 0.5, y: 64, z: 0.95 }, EAST, 1)
  assert.ok(cols.some(c => c.x === 1 && c.z === 1), 'the hitbox edge reaches the next row')
  assert.equal(lavaNear(world({ '1,63,1': 'lava', '-1,66,0': 'lava', '0,67,0': 'lava' }), 0, 64, 0), 2)
})

test('burning: water close by first, else clear ground away from the fire, nothing with a bucket or far from fire', async () => {
  const { burnRefuge, burnMove } = await import('../src/skills/stepGuard.ts')
  const r = burnRefuge(world({ '3,64,0': 'water', '1,64,1': 'lava' }), at)
  assert.deepEqual(r.water[0], { x: 3, y: 64, z: 0 })
  assert.equal(r.fireHere, true)
  assert.ok(r.clear.length > 0 && r.clear.every(c => Math.hypot(c.x - 1, c.z - 1) > 2), 'clear cells are 2+ from the lava')
  assert.equal(burnMove({ burning: true, hasBucket: false, water: 1, clear: 3, fireHere: true }), 'water')
  assert.equal(burnMove({ burning: true, hasBucket: false, water: 0, clear: 3, fireHere: true }), 'away')
  assert.equal(burnMove({ burning: true, hasBucket: false, water: 0, clear: 3, fireHere: false }), null, 'nothing to move away from')
  assert.equal(burnMove({ burning: true, hasBucket: true, water: 1, clear: 3, fireHere: true }), null, 'the water_bucket reflex')
  assert.equal(burnMove({ burning: false, hasBucket: false, water: 1, clear: 3, fireHere: true }), null)
})
