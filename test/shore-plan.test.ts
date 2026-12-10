// Out of deep water to a shore beyond the local planner's window (src/skills/shorePlan.ts), and the
// local planner's `step` (a block in the water by a steep bank). Pax drowned at 532 59 516 on
// 10 Dec 2026 bobbing in deep water with the bank 8 and more blocks off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planShore, surfaceAbove } from '../src/skills/shorePlan.ts'
import { shoreRadii } from '../src/skills/shore.ts'
import { planLocal, AIR_MAX, type LCell, type LocalOptions } from '../src/skills/localPlan.ts'
import { dropPolicy, DESCEND_DEFAULTS, FALL_DAMAGE_COST, FALL_DAMAGE_COST_NO_REGEN, dynamicMaxDropDown } from '../src/skills/descendPlan.ts'
import { deepWaterCost } from '../src/skills/airPlan.ts'

const AIR: LCell = { kind: 'air', name: 'air' }
const WATER: LCell = { kind: 'water', name: 'water' }
const DIRT: LCell = { kind: 'solid', name: 'dirt', digMs: 750 }
const STONE: LCell = { kind: 'solid', name: 'stone', digMs: 7500 }
const PACKED: LCell = { kind: 'solid', name: 'packed_ice', digMs: 750 }

/** Sea level 62 (the top water block), a round lake of `r` around 0 0, `depth` deep; land around it with its top at `top`. */
function lake (r: number, depth: number, top: number, bank: LCell = DIRT, extra: (x: number, y: number, z: number) => LCell | null = () => null) {
  const sea = 62
  return (x: number, y: number, z: number): LCell => {
    const e = extra(x, y, z)
    if (e) return e
    const inLake = Math.hypot(x, z) <= r
    if (inLake) return y > sea ? AIR : y > sea - depth ? WATER : STONE
    return y <= top ? bank : AIR
  }
}
const inp = (cell: (x: number, y: number, z: number) => LCell, o: Partial<Parameters<typeof planShore>[0]> = {}) =>
  ({ start: { x: 0, y: 50, z: 0 }, cell, radius: 48, canDig: true, blocks: 0, digCapMs: 10_000, ...o })

const opts = (o: Partial<LocalOptions> = {}): LocalOptions => ({
  canDig: true, blocks: 0, air: AIR_MAX, health: 20, healthMargin: 6, allowDamage: true, canSprint: true, digCapMs: 10_000, maxNodes: 50_000, ...o
})

test('the surface is found above a bot that sank: not the height of its feet', () => {
  const cell = lake(20, 16, 62)
  assert.equal(surfaceAbove({ x: 0, y: 50, z: 0 }, cell), 62)
  // under ice: no open surface (getting air comes first)
  const iced = lake(20, 16, 62, DIRT, (x, y, z) => y === 63 && Math.hypot(x, z) <= 20 ? PACKED : null)
  assert.equal(surfaceAbove({ x: 0, y: 50, z: 0 }, iced), null)
  // under an overhang 3 wide (an iceberg): along the top of the water to open water, then the bank
  const berg = lake(20, 16, 62, DIRT, (x, y, z) => y >= 63 && y <= 66 && Math.abs(x) <= 1 && Math.abs(z) <= 1 ? PACKED : null)
  const p = planShore(inp(berg))
  assert.ok(p.ok, p.why)
  // closed over all the way: no way
  assert.equal(planShore(inp(iced)).ok, false)
})

test('the local window sees no way out of a lake 20 across; the shore plan swims to the bank 20 off', () => {
  // the bug: the 17 x 17 window around the feet has nothing but water, so "no way within the window"
  const cell = lake(20, 16, 62)
  const win = planLocal({ origin: { x: -8, y: 42, z: -8 }, size: { x: 17, y: 24, z: 17 }, cell }, { x: 0, y: 50, z: 0 }, { kind: 'dry' }, opts())
  assert.equal(win.ok, false)
  const p = planShore(inp(cell))
  assert.ok(p.ok, p.why)
  if (!p.ok) return
  assert.equal(p.surface, 62)
  assert.equal(p.exit.kind, 'climb')
  assert.equal(p.exit.stand.y, 63)
  assert.ok(p.exit.swim >= 19 && p.exit.swim <= 21, String(p.exit.swim))
  // the route stays on the surface and ends next to the bank
  assert.ok(p.route.every(c => c.y === 62))
  assert.deepEqual(p.route[0], { x: 0, y: 62, z: 0 })
  const last = p.route[p.route.length - 1]!
  assert.equal(Math.abs(last.x - p.exit.stand.x) + Math.abs(last.z - p.exit.stand.z), 1)
})

test('the nearest bank wins, and a beach level with the water is a walk', () => {
  // the lake is off centre: the bank is 6 off to the east, 30 off elsewhere
  const cell = (x: number, y: number, z: number): LCell => {
    const inLake = x <= 6 && x >= -30 && Math.abs(z) <= 30
    if (inLake) return y > 62 ? AIR : y > 45 ? WATER : STONE
    return y <= 61 ? DIRT : AIR // a beach: ground at the surface level
  }
  const p = planShore(inp(cell))
  assert.ok(p.ok, p.why)
  if (!p.ok) return
  assert.equal(p.exit.kind, 'walk')
  assert.equal(p.exit.stand.x, 7)
  assert.equal(p.exit.stand.y, 62)
})

test('a steep bank (two above the surface): dig a step when it breaks quickly, else a block in the water, else swim on', () => {
  // the near bank is two high; a far one (x < -24) is one high
  const steep = (bank: LCell) => (x: number, y: number, z: number): LCell => {
    const inLake = x <= 8 && x >= -24 && Math.abs(z) <= 30
    if (inLake) return y > 62 ? AIR : y > 45 ? WATER : STONE
    if (x > 8) return y <= 63 ? bank : AIR
    return y <= 62 ? DIRT : AIR
  }
  const dirt = planShore(inp(steep(DIRT)))
  assert.ok(dirt.ok && dirt.exit.kind === 'dig' && dirt.exit.stand.x === 9, dirt.why)
  // stone by hand (7.5 s) is over the cap afloat: blocks to step up on
  const placed = planShore(inp(steep(STONE), { blocks: 4, digCapMs: 5000 }))
  assert.ok(placed.ok && placed.exit.kind === 'place' && placed.exit.stand.y === 64, placed.why)
  // the block goes into the cell by the bank: the route stops one short of it
  if (placed.ok) assert.notDeepEqual(placed.route[placed.route.length - 1], placed.exit.from)
  // neither: it swims on to the low bank on the far side
  const far = planShore(inp(steep(STONE), { blocks: 0, digCapMs: 5000 }))
  assert.ok(far.ok && far.exit.kind === 'climb' && far.exit.stand.x === -25, far.why)
})

test('an ice edge level with the water is a climb; a closed ice sheet over the water is no route', () => {
  // open water within 5 of the centre, an ice sheet (the top water block frozen) out to 25, land beyond
  const cell = (x: number, y: number, z: number): LCell => {
    const d = Math.hypot(x, z)
    if (d <= 25) {
      if (y > 62) return AIR
      if (y === 62 && d > 5) return PACKED
      return y > 45 ? WATER : STONE
    }
    return y <= 62 ? DIRT : AIR
  }
  const p = planShore(inp(cell))
  assert.ok(p.ok, p.why)
  if (!p.ok) return
  assert.equal(p.exit.kind, 'climb')
  assert.ok(Math.hypot(p.exit.stand.x, p.exit.stand.z) <= 6.5)
})

test('no shore within the radius: says so; a wider radius finds it; failed exits are skipped', () => {
  const cell = lake(60, 16, 62)
  const p = planShore(inp(cell, { radius: 40 }))
  assert.equal(p.ok, false)
  assert.match(p.why, /within 40/)
  assert.ok(planShore(inp(cell, { radius: 64 })).ok)
  assert.deepEqual(shoreRadii(48), [48, 96, 128])
  assert.deepEqual(shoreRadii(12), [12, 24, 48, 96, 128])
  const first = planShore(inp(lake(20, 16, 62)))
  assert.ok(first.ok)
  if (!first.ok) return
  const again = planShore(inp(lake(20, 16, 62), { skip: new Set([`${first.exit.stand.x},${first.exit.stand.z}`]) }))
  assert.ok(again.ok)
  if (again.ok) assert.notDeepEqual(again.exit.stand, first.exit.stand)
})

test('a cliff three or more above the water is no exit', () => {
  const p = planShore(inp(lake(12, 16, 64, STONE), { canDig: false, blocks: 0 }))
  assert.equal(p.ok, false)
})

test('local planner step: afloat by a bank two above the surface, a block in the water beside it and up', () => {
  // water to x 0, a dirt bank from x 1 two blocks above the surface (top at 63), no digging
  const cell = (x: number, y: number, z: number): LCell => {
    if (x <= 0) return y > 62 ? AIR : y > 50 ? WATER : STONE
    return y <= 63 ? STONE : AIR
  }
  const world = { origin: { x: -8, y: 50, z: -8 }, size: { x: 17, y: 24, z: 17 }, cell }
  const none = planLocal(world, { x: -1, y: 62, z: 0 }, { kind: 'dry' }, opts({ canDig: false, blocks: 0 }))
  assert.equal(none.ok, false)
  const p = planLocal(world, { x: -1, y: 62, z: 0 }, { kind: 'dry' }, opts({ canDig: false, blocks: 3 }))
  assert.ok(p.ok && p.complete, p.why)
  const moves = p.steps.map(s => s.move)
  assert.ok(moves.includes('step'), moves.join(' '))
  const st = p.steps.find(s => s.move === 'step')!
  assert.deepEqual(st.place, { x: 0, y: 62, z: 0 })
  assert.equal(p.steps[p.steps.length - 1]!.to.y, 64)
})

test('drops without regeneration: one point at most, only well above the margin, and dear', () => {
  const s = DESCEND_DEFAULTS
  // fed: as before
  assert.deepEqual(dropPolicy(17, 20, s), { maxDropDown: dynamicMaxDropDown(17, s.healthMargin, s.maxDrop), damageCost: FALL_DAMAGE_COST })
  // hungry at 17 (Pax, 10 Dec 2026): a fall of 4 at most (one point), at four times the price
  assert.deepEqual(dropPolicy(17, 6, s), { maxDropDown: 5, damageCost: FALL_DAMAGE_COST_NO_REGEN })
  // hungry at 12: no hurting drop at all
  assert.equal(dropPolicy(12, 6, s).maxDropDown, 4)
  assert.equal(dropPolicy(9, 0, s).maxDropDown, 4)
  assert.equal(dropPolicy(20, 0, { ...s, enabled: false }).maxDropDown, 4)
})

test('deep water costs the pathfinder more at low health, nothing when healthy or shallow', () => {
  assert.equal(deepWaterCost(20, true), 0)
  assert.equal(deepWaterCost(14, true), 0)
  assert.equal(deepWaterCost(9, true), 14)
  assert.equal(deepWaterCost(9, false), 0)
  assert.ok(deepWaterCost(3, true) > deepWaterCost(9, true))
})
