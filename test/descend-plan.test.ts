// Getting down from a height (src/skills/descendPlan.ts): Pax sat on top of a spruce at world
// spawn (547 76 33) with no tools, spawn protection refused every leaf, and goto ended "stuck".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fallDamage, safeFall, dynamicMaxDropDown, descendSettings, DESCEND_DEFAULTS, spawnSquare, inSquare,
  planDescent, elevated, groundBelow, type DCell, type DescendView, type CellKind
} from '../src/skills/descendPlan.ts'

/** A little world: ground (grass) at dy = -groundAt - 1 everywhere, plus the cells given. */
function world (cells: Record<string, DCell | CellKind>, groundAt = 6, under: DCell = { kind: 'solid', name: 'grass_block' }) {
  return (dx: number, dy: number, dz: number): DCell => {
    const c = cells[`${dx},${dy},${dz}`]
    if (c) return typeof c === 'string' ? { kind: c, name: c } : c
    if (dy === -groundAt - 1) return under
    if (dy < -groundAt - 1) return { kind: 'solid', name: 'stone' }
    return { kind: 'air' }
  }
}

/** A spruce: trunk under the bot down to the ground, a 3x3 top layer of leaves it stands on, wider leaves lower down. */
function spruce (extra: Record<string, DCell | CellKind> = {}): Record<string, DCell | CellKind> {
  const c: Record<string, DCell | CellKind> = {}
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) c[`${dx},-1,${dz}`] = 'leaves'
  for (let dy = -2; dy >= -6; dy--) c[`0,${dy},0`] = 'log'
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) if (dx || dz) c[`${dx},-4,${dz}`] = 'leaves'
  return { ...c, ...extra }
}

const view = (at: DescendView['at'], o: Partial<DescendView> = {}): DescendView => ({ at, health: 20, margin: 6, canDig: false, ...o })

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
  assert.deepEqual(descendSettings({ enabled: false, healthMargin: 4, maxDrop: 6, radius: 8 }), { enabled: false, healthMargin: 4, maxDrop: 6, radius: 8 })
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

test('the tree top: elevated, walks to the canopy edge and drops (protected, no digging)', () => {
  const at = world(spruce())
  const v = view(at, { canDig: true, noBreak: () => true })
  assert.equal(groundBelow(v), 6)
  assert.ok(elevated(v))
  const s = planDescent(v)
  assert.equal(s.act, 'drop')
  if (s.act !== 'drop') return
  assert.equal(s.path.length, 1, 'one step onto the edge leaf')
  assert.equal(Math.abs(s.edge.dx) + Math.abs(s.edge.dz), 2, 'off the side of the top layer')
  assert.equal(s.edge.dy, 0)
  // the lower leaves reach out to 2: it lands on them unhurt, another round takes it from there
  assert.equal(s.fall, 3)
  assert.equal(s.damage, 0)
  assert.ok(!s.ground)
})

test('the tree top, no tools, no digging: it still gets down in rounds', () => {
  // plain 3x3 top on a bare trunk: one drop of 6 to the grass, 3 damage
  const c: Record<string, CellKind> = {}
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) c[`${dx},-1,${dz}`] = 'leaves'
  for (let dy = -2; dy >= -6; dy--) c[`0,${dy},0`] = 'log'
  const s = planDescent(view(world(c)))
  assert.equal(s.act, 'drop')
  if (s.act !== 'drop') return
  assert.equal(s.fall, 6)
  assert.equal(s.damage, 3)
  assert.ok(s.ground)
  assert.equal(s.landing.dy, -6)
})

test('digging through the leaves underfoot beats a damaging drop when it may dig', () => {
  const c: Record<string, CellKind> = {}
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) c[`${dx},-1,${dz}`] = 'leaves'
  // no trunk under the middle: dig the leaf and fall 6 onto... too much damage vs walking; put a leaf 2 below
  c['0,-3,0'] = 'leaves'
  const s = planDescent(view(world(c), { canDig: true }))
  assert.equal(s.act, 'dig')
  if (s.act !== 'dig') return
  assert.deepEqual(s.at, { dx: 0, dy: -1, dz: 0 })
  assert.equal(s.fall, 2)
  assert.ok(!s.ground)
})

test('health margin: a drop that would leave less than the margin is refused', () => {
  const c: Record<string, CellKind> = { '0,-1,0': 'leaves' }
  for (let dy = -2; dy >= -11; dy--) c[`0,${dy},0`] = 'log'
  const at = world(c, 11) // a 11 block fall off any side: 8 damage
  assert.equal(planDescent(view(at, { health: 20 })).act, 'drop')
  const low = planDescent(view(at, { health: 12 }))
  assert.equal(low.act, 'none')
  if (low.act === 'none') assert.match(low.why, /11 block fall/)
})

test('water landing: a long drop into water is fine at any health', () => {
  const c: Record<string, CellKind> = { '0,-1,0': 'solid' }
  for (let dy = -2; dy >= -20; dy--) c[`0,${dy},0`] = 'solid'
  const at = world(c, 20, { kind: 'water', name: 'water' })
  const s = planDescent(view(at, { health: 5 }))
  assert.equal(s.act, 'drop')
  if (s.act === 'drop') { assert.ok(s.water); assert.equal(s.damage, 0) }
})

test('hazards: never onto lava, powder snow, or beside a cactus', () => {
  const pillar = (under: DCell) => {
    const c: Record<string, CellKind> = { '0,-1,0': 'solid' }
    for (let dy = -2; dy >= -5; dy--) c[`0,${dy},0`] = 'solid'
    return world(c, 5, under)
  }
  assert.equal(planDescent(view(pillar({ kind: 'lava', name: 'lava' }))).act, 'none')
  assert.equal(planDescent(view(pillar({ kind: 'hazard', name: 'powder_snow' }))).act, 'none')
  // cactus next to every landing cell (at landing feet height, beside the 4 drop columns)
  const c: Record<string, CellKind> = { '0,-1,0': 'solid' }
  for (let dy = -2; dy >= -5; dy--) c[`0,${dy},0`] = 'solid'
  for (const [x, z] of [[2, 0], [-2, 0], [0, 2], [0, -2], [1, 1], [1, -1], [-1, 1], [-1, -1]]) c[`${x},-5,${z}`] = 'hazard'
  const s = planDescent(view(world(c, 5), { radius: 1 }))
  assert.equal(s.act, 'none')
})

test('on the ground: nothing to do', () => {
  assert.equal(planDescent(view(world({}, 0))).act, 'done')
  assert.ok(!elevated(view(world({}, 0))))
})

test('a log floor one block up is no tree top', () => {
  const c: Record<string, CellKind> = { '0,-1,0': 'log', '1,-1,0': 'log', '-1,-1,0': 'log', '0,-1,1': 'log', '0,-1,-1': 'log' }
  assert.ok(!elevated(view(world(c, 1))))
})

test('a pillar: drops on every side are elevated', () => {
  const c: Record<string, CellKind> = {}
  for (let dy = -1; dy >= -8; dy--) c[`0,${dy},0`] = 'solid'
  const v = view(world(c, 8))
  assert.ok(elevated(v))
  const s = planDescent(v)
  assert.equal(s.act, 'drop')
  if (s.act === 'drop') { assert.equal(s.fall, 8); assert.equal(s.path.length, 0) }
})
