// The local movement planner (src/skills/localPlan.ts) on hand-built voxel worlds: the cases that
// each had their own special case before (a tree top in spawn protection, a flooded shaft with
// water over the lid, a frozen lake, powder snow, a pit with no blocks, a cliff over water).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  planLocal, situation, unstickGoals, localMoveSettings, windowAround, fallHurt, escalations, Grid, AIR_MAX, LOCAL_MOVE_DEFAULTS,
  type LCell, type LocalWorld, type LocalOptions, type LocalPlan, type V, type LocalGoal, type LocalMoveSettings
} from '../src/skills/localPlan.ts'

const STONE: LCell = { kind: 'solid', name: 'stone', digMs: 400 }
const DIRT: LCell = { kind: 'solid', name: 'dirt', digMs: 750 }
const GRASS: LCell = { kind: 'solid', name: 'grass_block', digMs: 900 }
const AIR: LCell = { kind: 'air', name: 'air' }
const WATER: LCell = { kind: 'water', name: 'water' }
const LAVA: LCell = { kind: 'lava', name: 'lava' }
const LEAVES: LCell = { kind: 'solid', name: 'spruce_leaves', digMs: 300 }
const LOG: LCell = { kind: 'solid', name: 'spruce_log', digMs: 3000 }
const ICE: LCell = { kind: 'solid', name: 'ice', digMs: 150 } // an iron pickaxe
const POWDER: LCell = { kind: 'hazard', name: 'powder_snow', digMs: 375 }
const BEDROCK: LCell = { kind: 'solid', name: 'bedrock' }
const LADDER: LCell = { kind: 'climb', name: 'ladder', digMs: 600 }

/** A world 17 x 24 x 17 around x/z 0: grass at y = ground - 1 and stone below, air above, plus the cells set. */
class World {
  cells = new Map<string, LCell>()
  ground: number
  origin: V
  size: V
  constructor (ground = 0, origin: V = { x: -8, y: -6, z: -8 }, size: V = { x: 17, y: 24, z: 17 }) { this.ground = ground; this.origin = origin; this.size = size }
  set (x: number, y: number, z: number, c: LCell) { this.cells.set(`${x},${y},${z}`, c); return this }
  box (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: LCell) {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) this.set(x, y, z, c)
    return this
  }
  get (x: number, y: number, z: number): LCell {
    const c = this.cells.get(`${x},${y},${z}`)
    if (c) return c
    if (y === this.ground - 1) return GRASS
    if (y < this.ground - 1) return STONE
    return AIR
  }
  view (o: Partial<LocalWorld> = {}): LocalWorld {
    return { origin: this.origin, size: this.size, cell: (x, y, z) => this.get(x, y, z), ...o }
  }
}

const opts = (o: Partial<LocalOptions> = {}): LocalOptions => ({
  canDig: true, blocks: 0, air: AIR_MAX, health: 20, healthMargin: 6, allowDamage: true, canSprint: true, digCapMs: 10_000, maxNodes: 50_000, ...o
})
const moves = (p: LocalPlan) => p.steps.map(s => s.move)
const end = (p: LocalPlan, start: V) => p.steps.length ? p.steps[p.steps.length - 1]!.to : start
const digs = (p: LocalPlan) => p.steps.flatMap(s => s.dig)

test('fall damage: three blocks free, then one a block; hay a fifth, slime none, water none', () => {
  assert.equal(fallHurt(3), 0)
  assert.equal(fallHurt(4), 1)
  assert.equal(fallHurt(10), 7)
  assert.equal(fallHurt(13, 'hay_block'), 2)
  assert.equal(fallHurt(20, 'slime_block'), 0)
  assert.equal(fallHurt(30, 'stone', true), 0)
  assert.equal(fallHurt(8, 'red_bed'), 3)
})

test('open ground: walks straight to the cell, no digging', () => {
  const w = new World()
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 5, y: 0, z: 0 } }, opts())
  assert.ok(p.ok && p.complete)
  assert.deepEqual(end(p, { x: 0, y: 0, z: 0 }), { x: 5, y: 0, z: 0 })
  assert.ok(moves(p).every(m => m === 'walk'))
  assert.equal(digs(p).length, 0)
})

test('already there: an empty plan', () => {
  const p = planLocal(new World().view(), { x: 0, y: 0, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete)
  assert.equal(p.steps.length, 0)
})

/** A spruce: trunk from the ground to y 5, a 3x3 top layer of leaves at y 6 (the bot stands on it at y 7), a 5x5 ring at y 4. */
function spruce (w: World) {
  w.box(0, 0, 0, 0, 5, 0, LOG)
  w.box(-1, 6, -1, 1, 6, 1, LEAVES)
  for (let x = -2; x <= 2; x++) for (let z = -2; z <= 2; z++) if (x || z) w.set(x, 4, z, LEAVES)
  return w
}

test('tree top inside spawn protection: walks off the canopy and drops, never digs', () => {
  const w = spruce(new World())
  const noDig = w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true, noPlace: true }) })
  const p = planLocal(noDig, { x: 0, y: 7, z: 0 }, { kind: 'ground' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.equal(digs(p).length, 0)
  assert.ok(moves(p).includes('drop'))
  assert.equal(end(p, { x: 0, y: 7, z: 0 }).y, 0)
  assert.ok(p.damage <= 14)
})

test('tree top: too hurt to take any fall and no digging: no plan', () => {
  const w = spruce(new World())
  const noDig = w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) })
  const p = planLocal(noDig, { x: 0, y: 7, z: 0 }, { kind: 'ground' }, opts({ health: 6 }))
  assert.equal(p.ok, false)
})

test('tree top with digging allowed and low health: digs down through leaves and log instead of a hurting fall', () => {
  const w = spruce(new World())
  const p = planLocal(w.view(), { x: 0, y: 7, z: 0 }, { kind: 'ground' }, opts({ health: 6 }))
  assert.ok(p.ok && p.complete, p.why)
  assert.equal(p.damage, 0)
  assert.ok(digs(p).length > 0)
})

test('allowDamage off: no fall that hurts', () => {
  const w = new World()
  w.box(0, 0, 0, 0, 9, 0, STONE) // a 1x1 pillar, top at y 9, the bot stands at y 10
  const noDig = w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) })
  assert.ok(planLocal(noDig, { x: 0, y: 10, z: 0 }, { kind: 'ground' }, opts()).ok)
  assert.equal(planLocal(noDig, { x: 0, y: 10, z: 0 }, { kind: 'ground' }, opts({ allowDamage: false })).ok, false)
})

test('cliff over water at 5 health: drops into the water and swims ashore', () => {
  const w = new World(0, { x: -8, y: -6, z: -8 }, { x: 17, y: 30, z: 17 })
  w.box(-8, 0, -8, 8, 19, -1, STONE) // the cliff: z < 0, top at y 19
  w.box(-8, -3, 0, 8, -1, 4, WATER) // a pond in front of it
  const p = planLocal(w.view(), { x: 0, y: 20, z: -1 }, { kind: 'cell', at: { x: 0, y: 0, z: 6 } }, opts({ health: 5 }))
  assert.ok(p.ok && p.complete, p.why)
  const drop = p.steps.find(s => s.move === 'drop')!
  assert.ok(drop, 'it drops')
  assert.equal(drop.damage, 0)
  assert.equal(p.damage, 0)
  assert.ok(end(p, { x: 0, y: 20, z: -1 }).z > 4, 'ends on the far bank')
})

test('never drops into lava or powder snow, nor lands beside lava', () => {
  for (const floor of [LAVA, POWDER]) {
    const w = new World()
    w.box(-8, -1, -8, 8, -1, 8, floor)
    w.box(0, -1, 0, 0, 5, 0, STONE) // a 1x1 pillar standing in it
    const p = planLocal(w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) }), { x: 0, y: 6, z: 0 }, { kind: 'ground' }, opts())
    assert.equal(p.ok, false, String(floor.name))
  }
})

test('never digs next to lava', () => {
  const w = new World()
  w.box(-8, 0, -8, 8, 3, 8, STONE) // buried: the bot in a 1x2 hole
  w.set(0, 0, 0, AIR).set(0, 1, 0, AIR)
  w.box(-8, 2, -8, 8, 2, 8, LAVA) // lava sheet right over the hole
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'sky' }, opts())
  for (const d of digs(p)) assert.ok(d.y !== 1 && d.y !== 2, `dug ${d.x} ${d.y} ${d.z}`)
})

/** A 1x1 shaft at x/z 0 in stone from y `bottom` up to the surface (ground 10). */
function shaft (bottom: number, ground = 10) {
  const w = new World(ground, { x: -8, y: bottom - 2, z: -8 }, { x: 17, y: 24, z: 17 })
  for (let y = bottom; y < ground; y++) w.set(0, y, 0, AIR)
  return w
}

test('sealed bunker by day, with blocks: digs the lid and pillars or steps out to the sky', () => {
  const w = shaft(7)
  w.set(0, 9, 0, DIRT) // the seal
  const p = planLocal(w.view(), { x: 0, y: 7, z: 0 }, { kind: 'sky' }, opts({ blocks: 16 }))
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(digs(p).some(d => d.x === 0 && d.y === 9 && d.z === 0), 'the lid is dug')
  assert.ok(end(p, { x: 0, y: 7, z: 0 }).y >= 10)
})

test('pit with stone walls and no blocks: carves stairs up', () => {
  const w = shaft(6)
  const p = planLocal(w.view(), { x: 0, y: 6, z: 0 }, { kind: 'sky' }, opts({ blocks: 0 }))
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(!moves(p).includes('pillar'))
  assert.ok(moves(p).includes('up'))
  assert.ok(digs(p).length > 0)
  assert.equal(end(p, { x: 0, y: 6, z: 0 }).y, 10)
})

test('pit with no blocks and no digging: no way; bedrock walls with blocks: pillars', () => {
  const w = shaft(6)
  assert.equal(planLocal(w.view(), { x: 0, y: 6, z: 0 }, { kind: 'sky' }, opts({ canDig: false })).ok, false)
  const b = planLocal(w.view({ cell: (x, y, z) => { const c = w.get(x, y, z); return c.kind === 'solid' ? BEDROCK : c } }), { x: 0, y: 6, z: 0 }, { kind: 'sky' }, opts({ blocks: 8 }))
  assert.ok(b.ok && b.complete, b.why)
  assert.equal(moves(b).filter(m => m === 'pillar').length, 3)
})

test('flooded shaft, rim too high, no blocks: swims up and digs a step into the wall', () => {
  const w = shaft(4)
  for (let y = 4; y <= 8; y++) w.set(0, y, 0, WATER) // water up to y 8, the wall goes up to y 9
  const p = planLocal(w.view(), { x: 0, y: 4, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).includes('swimUp'))
  assert.ok(moves(p).includes('up'))
  assert.ok(end(p, { x: 0, y: 4, z: 0 }).y >= 10)
})

test('bunker lid under water: with air it digs the lid and swims up; never runs out of air', () => {
  const w = shaft(7)
  w.set(0, 9, 0, DIRT)
  w.box(-2, 10, -2, 2, 10, 2, WATER) // a pond over the lid
  const full = planLocal(w.view(), { x: 0, y: 7, z: 0 }, { kind: 'sky' }, opts())
  assert.ok(full.ok && full.complete, full.why)
  // a bot that is out of air must not swim: it carves its way out through dry stone instead
  const low = planLocal(w.view(), { x: 0, y: 7, z: 0 }, { kind: 'sky' }, opts({ air: 10 }))
  assert.ok(low.ok && low.complete, low.why)
  assert.ok(!moves(low).includes('swimUp'))
})

/** A flooded 1x1 shaft sealed with a lid (the movement/shaft scenario): water from `bottom` to ground - 2, the lid at ground - 1. */
function floodedSealed (bottom: number, lid: LCell, wall: LCell = STONE_PICK, ground = 10) {
  const w = shaft(bottom, ground)
  w.box(-3, bottom - 1, -3, 3, ground - 2, 3, wall)
  for (let y = bottom; y < ground - 1; y++) w.set(0, y, 0, WATER)
  w.set(0, ground - 1, 0, lid)
  return w
}
const STONE_PICK: LCell = { kind: 'solid', name: 'stone', digMs: 600 } // a stone pickaxe
const STONE_HAND: LCell = { kind: 'solid', name: 'stone', digMs: 7500 }
const COBBLE_PICK: LCell = { kind: 'solid', name: 'cobblestone', digMs: 750 } // a stone pickaxe, standing dry
const COBBLE_HAND: LCell = { kind: 'solid', name: 'cobblestone', digMs: 10_000 }

test('flooded sealed shaft in walls it can\'t dig, with blocks: raises the floor and digs the lid standing, within its air', () => {
  const w = floodedSealed(2, COBBLE_PICK, BEDROCK)
  const p = planLocal(w.view(), { x: 0, y: 2, z: 0 }, { kind: 'breath' }, opts({ blocks: 12 }))
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).filter(m => m === 'pillar').length >= 4, moves(p).join(' '))
  assert.ok(digs(p).some(d => d.y === 9), 'the lid is dug')
  const out = planLocal(w.view(), { x: 0, y: 2, z: 0 }, { kind: 'sky' }, opts({ blocks: 12 }))
  assert.ok(out.ok && out.complete, out.why)
})

test('flooded sealed shaft, no blocks: the lid is too slow to dig afloat (25 times), so it digs stairs up through the wall standing', () => {
  // at 10 health it can't take the drowning that would cost
  const p = planLocal(floodedSealed(2, COBBLE_PICK, BEDROCK).view(), { x: 0, y: 2, z: 0 }, { kind: 'breath' }, opts({ blocks: 0, health: 10 }))
  assert.ok(!p.complete, moves(p).join(' '))
  // at full health it would: about 11 points of drowning
  const hurt = planLocal(floodedSealed(2, COBBLE_PICK, BEDROCK).view(), { x: 0, y: 2, z: 0 }, { kind: 'breath' }, opts({ blocks: 0 }))
  assert.ok(hurt.complete && hurt.damage > 5, `${hurt.damage}`)
  const stairs = planLocal(floodedSealed(2, COBBLE_PICK).view(), { x: 0, y: 2, z: 0 }, { kind: 'breath' }, opts({ blocks: 0 }))
  assert.ok(stairs.ok && stairs.complete, stairs.why)
  assert.ok(digs(stairs).some(d => d.x !== 0 || d.z !== 0), 'through the wall')
  // bare hands in stone under a cobblestone lid: no way with the air it has
  const hand = planLocal(floodedSealed(2, COBBLE_HAND, STONE_HAND).view(), { x: 0, y: 2, z: 0 }, { kind: 'breath' }, opts({ blocks: 12 }))
  assert.ok(!hand.complete)
})

test('digging is counted where it happens: a lid dug afloat with the head under water costs more air than it has, and the drowning more than 10 health allows', () => {
  // a shallow shaft: swimming up is cheap, but the lid takes 15 ticks x 25 afloat, more than the air
  const p = planLocal(floodedSealed(6, COBBLE_PICK, BEDROCK).view(), { x: 0, y: 6, z: 0 }, { kind: 'breath' }, opts({ blocks: 0, health: 10 }))
  assert.ok(!p.complete, moves(p).join(' '))
})

test('breath: already in air is an empty plan; a short flooded shaft with open water above swims up', () => {
  assert.equal(planLocal(new World().view(), { x: 0, y: 0, z: 0 }, { kind: 'breath' }, opts()).steps.length, 0)
  const w = shaft(4)
  for (let y = 4; y <= 8; y++) w.set(0, y, 0, WATER)
  const p = planLocal(w.view(), { x: 0, y: 4, z: 0 }, { kind: 'breath' }, opts({ air: 100 }))
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).every(m => m === 'swimUp'), moves(p).join(' '))
})

test('under the ice of a frozen lake: breaks the ice above and climbs onto it', () => {
  const w = new World(0)
  w.box(-8, -4, -8, 8, -2, 8, WATER)
  w.box(-8, -1, -8, 8, -1, 8, ICE)
  const p = planLocal(w.view(), { x: 0, y: -3, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(digs(p).some(d => d.y === -1), 'the ice is broken')
  assert.equal(end(p, { x: 0, y: -3, z: 0 }).y, 0)
})

test('under the ice with bare hands: swims to a hole instead (breaking ice afloat takes 25 times as long)', () => {
  const w = new World(0)
  w.box(-8, -4, -8, 8, -2, 8, WATER)
  w.box(-8, -1, -8, 8, -1, 8, { ...ICE, digMs: 750 })
  w.set(4, -1, 0, WATER) // a hole
  w.box(-8, -4, 6, 8, -1, 8, STONE)
  const p = planLocal(w.view(), { x: 0, y: -3, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.equal(digs(p).filter(d => d.y === -1).length, 0, 'no ice broken')
})

test('island in a frozen lake: walks over the ice to the shore', () => {
  const w = new World(0)
  w.box(-8, -4, -8, 8, -2, 8, WATER)
  w.box(-8, -1, -8, 8, -1, 8, ICE)
  w.box(-1, -1, -1, 1, -1, 1, DIRT)
  w.box(-8, -4, 6, 8, -1, 8, STONE) // the shore at z 6
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 0, y: 0, z: 7 } }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).every(m => m === 'walk'))
})

test('stuck in a powder snow field: gets out onto dry ground, never steps onto powder snow from outside', () => {
  const w = new World(0)
  w.box(-3, 0, -3, 3, 0, 3, POWDER)
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  const e = end(p, { x: 0, y: 0, z: 0 })
  assert.ok(Math.max(Math.abs(e.x), Math.abs(e.z)) >= 4, 'out of the field')
})

test('powder snow in a hollow: digs the snow ahead and steps up out of it (it can\'t jump while in it)', () => {
  const w = new World(0)
  w.box(-2, -1, -2, 2, -1, 2, POWDER) // a 5x5 patch sunk one block into the ground
  const p = planLocal(w.view(), { x: 0, y: -1, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).includes('up'), moves(p).join(' '))
  assert.equal(end(p, { x: 0, y: -1, z: 0 }).y, 0)
})

test('deep powder snow: sinks to the floor by digging the snow under it, then climbs out', () => {
  for (const depth of [2, 3, 4]) {
    const w = new World(0)
    w.box(-2, -depth, -2, 2, -1, 2, POWDER) // a 5x5 pit full of powder snow
    const p = planLocal(w.view(), { x: 0, y: -1, z: 0 }, { kind: 'dry' }, opts({ blocks: 8 }))
    assert.ok(p.ok && p.complete, `depth ${depth}: ${p.why}`)
    assert.equal(end(p, { x: 0, y: -1, z: 0 }).y, 0, `depth ${depth}: out on the ground`)
  }
})

test('powder snow in a one-block shaft: clears it where it stands and pillars out', () => {
  const w = new World(0)
  w.box(0, -3, 0, 0, -1, 0, POWDER)
  const p = planLocal(w.view(), { x: 0, y: -1, z: 0 }, { kind: 'dry' }, opts({ blocks: 8, canDig: false }))
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).includes('pillar'), moves(p).join(' '))
})

test('dry ground beside powder snow counts: a field of patches is not a trap', () => {
  const w = new World(0)
  // powder snow in every other row across the window: every dry cell has powder snow beside it
  for (let x = -8; x <= 8; x += 2) w.box(x, 0, -8, x, 0, 8, POWDER)
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'dry' }, opts())
  assert.ok(p.ok && p.complete, p.why)
  const e = end(p, { x: 0, y: 0, z: 0 })
  assert.notEqual(w.get(e.x, e.y, e.z).kind, 'hazard')
})

test('gap: sprint-jumps a 3 block gap when there is no other way', () => {
  const w = new World(0)
  w.box(-8, -6, 1, 8, -1, 3, AIR) // a trench at z 1..3, 5 deep
  w.box(-8, -6, 1, 8, -6, 3, LAVA)
  const p = planLocal(w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) }), { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 0, y: 0, z: 6 } }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).includes('gap'))
  // without sprinting (hungry) a 3 block gap is too far
  assert.equal(planLocal(w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) }), { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 0, y: 0, z: 6 } }, opts({ canSprint: false })).ok, false)
})

test('bridge: places blocks across a gap too wide to jump, counting them down', () => {
  const w = new World(0)
  w.box(-8, -6, 1, 8, -1, 5, AIR)
  w.box(-8, -6, 1, 8, -6, 5, LAVA)
  const noDig = w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) })
  const p = planLocal(noDig, { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 0, y: 0, z: 7 } }, opts({ blocks: 8 }))
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).filter(m => m === 'bridge').length >= 2)
  assert.equal(planLocal(noDig, { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 0, y: 0, z: 7 } }, opts({ blocks: 1 })).ok, false, 'one block is not enough')
})

test('ladder: climbs up a wall', () => {
  const w = new World(0)
  w.box(-8, 0, 2, 8, 7, 8, STONE) // a wall, top at y 7
  for (let y = 0; y <= 7; y++) w.set(0, y, 1, LADDER)
  const p = planLocal(w.view({ cell: (x, y, z) => ({ ...w.get(x, y, z), noBreak: true }) }), { x: 0, y: 0, z: 0 }, { kind: 'cell', at: { x: 0, y: 8, z: 4 } }, opts())
  assert.ok(p.ok && p.complete, p.why)
  assert.ok(moves(p).includes('climbUp'))
})

test('a deep shaft beyond the window: a partial plan up, toward the sky', () => {
  const w = shaft(-30, 10)
  w.origin = { x: -8, y: -32, z: -8 }
  const p = planLocal(w.view(), { x: 0, y: -30, z: 0 }, { kind: 'sky' }, opts({ blocks: 0 }))
  assert.ok(p.ok, p.why)
  assert.equal(p.complete, false)
  assert.ok(end(p, { x: 0, y: -30, z: 0 }).y > -20)
})

test('home straight above a shaft (Pax sat 54 blocks under its home): a partial plan heads up', () => {
  const w = shaft(-30, 10)
  w.origin = { x: -8, y: -32, z: -8 }
  const p = planLocal(w.view(), { x: 0, y: -30, z: 0 }, { kind: 'cell', at: { x: 1, y: 24, z: 0 }, range: 2 }, opts({ blocks: 32 }))
  assert.ok(p.ok && !p.complete, p.why)
  assert.ok(end(p, { x: 0, y: -30, z: 0 }).y > -16)
})

test('toward a far target: gets closer and stops at the window edge', () => {
  const w = new World(0)
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'toward', at: { x: 100, y: 0, z: 0 }, within: 3 }, opts())
  assert.ok(p.ok && !p.complete)
  assert.equal(end(p, { x: 0, y: 0, z: 0 }).x, 8)
})

test('the node budget cuts the search short', () => {
  const w = shaft(6)
  const p = planLocal(w.view(), { x: 0, y: 6, z: 0 }, { kind: 'cell', at: { x: 8, y: 20, z: 8 } }, opts({ maxNodes: 5 }))
  assert.match(p.why, /gave up after 5 nodes/)
})

test('deterministic: the same world gives the same plan', () => {
  const w = spruce(new World())
  const a = planLocal(w.view(), { x: 0, y: 7, z: 0 }, { kind: 'ground' }, opts())
  const b = planLocal(new Grid(w.view()), { x: 0, y: 7, z: 0 }, { kind: 'ground' }, opts())
  assert.deepEqual(a, b)
})

test('fast enough: a cave maze plans within the default budget', () => {
  const w = new World(10, { x: -8, y: -2, z: -8 }, { x: 17, y: 24, z: 17 })
  // a cave: every other cell hollow
  for (let x = -7; x <= 7; x++) for (let y = 0; y <= 8; y++) for (let z = -7; z <= 7; z++) if ((x * 7 + y * 3 + z * 5) % 4 === 0) w.set(x, y, z, AIR)
  w.set(0, 0, 0, AIR).set(0, 1, 0, AIR)
  const t = Date.now()
  const p = planLocal(w.view(), { x: 0, y: 0, z: 0 }, { kind: 'sky' }, opts({ blocks: 4 }))
  assert.ok(p.ok, p.why)
  assert.ok(Date.now() - t < 2000)
})

test('situation: free on open ground; walled in a pit; on a tree; in water', () => {
  const open = situation(new World().view(), { x: 0, y: 0, z: 0 })
  assert.ok(open.reach >= 40 && open.sky && !open.inWater)
  const pit = situation(shaft(6).view(), { x: 0, y: 6, z: 0 })
  assert.equal(pit.reach, 1)
  assert.ok(situation(spruce(new World()).view(), { x: 0, y: 7, z: 0 }).onTree)
  const w = shaft(4)
  for (let y = 4; y <= 8; y++) w.set(0, y, 0, WATER)
  assert.ok(situation(w.view(), { x: 0, y: 6, z: 0 }).inWater)
})

test('unstick goals: water first, then ground, then sky when roofed', () => {
  assert.deepEqual(unstickGoals({ inWater: true, inHazard: false, onTree: false, reach: 1, sky: false }).map(g => g.kind), ['dry', 'ground', 'sky'])
  assert.deepEqual(unstickGoals({ inWater: false, inHazard: false, onTree: true, reach: 5, sky: true }).map(g => g.kind), ['ground'])
})

test('settings: defaults and bounds', () => {
  assert.deepEqual(localMoveSettings(undefined), LOCAL_MOVE_DEFAULTS)
  const s = localMoveSettings({ radius: 12, digCapSeconds: 3, allowDamage: false, maxNodes: 9 })
  assert.equal(s.radius, 12)
  assert.equal(s.digCapMs, 3000)
  assert.equal(s.allowDamage, false)
  assert.equal(s.maxNodes, LOCAL_MOVE_DEFAULTS.maxNodes, 'out of bounds: the default')
})

test('escalations: a wider window after no way; a thinner margin only for a risky caller that cannot heal', () => {
  const s = LOCAL_MOVE_DEFAULTS
  const healing = escalations(s, { canHeal: true, risky: true })
  assert.equal(healing.length, 2)
  assert.equal(healing[0], s)
  assert.equal(healing[1]!.radius, s.maxRadius)
  assert.equal(healing[1]!.height, s.maxHeight)
  assert.equal(healing[1]!.healthMargin, s.healthMargin, 'waiting heals it: the margin stays')
  assert.ok(healing[1]!.maxNodes > s.maxNodes)
  assert.equal(escalations(s, { canHeal: false, risky: false }).length, 2, 'not risky: the margin stays')
  const starving = escalations(s, { canHeal: false, risky: true })
  assert.equal(starving.length, 3)
  assert.equal(starving[2]!.healthMargin, s.stuckHealthMargin)
  assert.equal(starving[2]!.height, s.maxHeight)
  assert.equal(escalations({ ...s, allowDamage: false }, { canHeal: false, risky: true }).length, 2, 'no hurting falls at all: no margin look')
  assert.equal(escalations({ ...s, maxRadius: s.radius, maxHeight: s.height }, { canHeal: true, risky: false }).length, 1, 'nothing wider to look at')
})

/** A tree inside spawn protection: a 3x3 of leaves from the ground up to `top` (feet on it at top + 1), no digging, no placing. */
function perch (w: World, top: number): World {
  const P: LCell = { ...LEAVES, noBreak: true, noPlace: true }
  return w.box(-1, 0, -1, 1, top, 1, P)
}

const planWith = (w: World, feet: V, goal: LocalGoal, s: LocalMoveSettings, health: number): LocalPlan => {
  const win = windowAround(feet, s, goal)
  const world = new World(w.ground, win.origin, win.size)
  world.cells = w.cells
  return planLocal(world.view(), feet, goal, opts({ health, healthMargin: s.healthMargin, allowDamage: s.allowDamage, maxNodes: s.maxNodes }))
}

test('escalations: a protected perch higher than the window with water at its foot: only the wider look sees the water', () => {
  for (const top of [17, 20, 24]) {
    for (const side of [1, -1]) {
      const w = perch(new World(), top)
      // a pool 3 deep at the foot of one face
      w.box(Math.min(side * 2, side * 4), -3, -1, Math.max(side * 2, side * 4), -1, 1, WATER)
      const feet = { x: 0, y: top + 1, z: 0 }
      const [base, wide] = escalations(LOCAL_MOVE_DEFAULTS, { canHeal: true, risky: false })
      const p0 = planWith(w, feet, { kind: 'ground' }, base!, 7)
      assert.equal(p0.ok, false, `top ${top}: the normal window ends above the water`)
      const p1 = planWith(w, feet, { kind: 'ground' }, wide!, 7)
      assert.ok(p1.ok && p1.complete, `top ${top} side ${side}: ${p1.why}`)
      assert.equal(p1.damage, 0, 'into the water, no fall damage')
      assert.equal(digs(p1).length, 0)
    }
  }
})

test('escalations: low health, nothing to eat, a perch with a hurting drop: only the stuck margin gets down', () => {
  for (const top of [5, 6, 7]) {
    const w = perch(new World(), top)
    const feet = { x: 0, y: top + 1, z: 0 }
    const health = 7
    const looks = escalations(LOCAL_MOVE_DEFAULTS, { canHeal: false, risky: true })
    assert.equal(planWith(w, feet, { kind: 'ground' }, looks[0]!, health).ok, false)
    assert.equal(planWith(w, feet, { kind: 'ground' }, looks[1]!, health).ok, false, 'margin 6 at 7 health: no drop past 4 blocks')
    const p = planWith(w, feet, { kind: 'ground' }, looks[2]!, health)
    assert.ok(p.ok && p.complete, `top ${top}: ${p.why}`)
    assert.ok(health - p.damage >= LOCAL_MOVE_DEFAULTS.stuckHealthMargin)
  }
})

test('window: 17 wide, a third below the feet; leans down for get_down and up for a target above', () => {
  const s = { radius: 8, height: 24 }
  assert.deepEqual(windowAround({ x: 10, y: 64, z: -3 }, s), { origin: { x: 2, y: 56, z: -11 }, size: { x: 17, y: 24, z: 17 } })
  assert.equal(windowAround({ x: 0, y: 64, z: 0 }, s, { kind: 'ground' }).origin.y, 48)
  assert.equal(windowAround({ x: 0, y: 64, z: 0 }, s, { kind: 'cell', at: { x: 0, y: 84, z: 0 } }).origin.y, 63)
})

test('breath: digging down out of a flooded shaft does not count as air (the water follows)', () => {
  const p = planLocal(floodedSealed(2, COBBLE_HAND, STONE_PICK).view(), { x: 0, y: 2, z: 0 }, { kind: 'breath' }, opts({ blocks: 0, health: 10 }))
  assert.ok(!moves(p).includes('digDown'), moves(p).join(' '))
})
