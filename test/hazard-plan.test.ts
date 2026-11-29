// Hazard blocks (src/skills/hazardPlan.ts): Pax fled two zombies into powder snow, could not
// pillar out of it and froze to death (2026-11-29 09:39).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hazardOf, hazardStepCost, pillarRefusal, inHazard, hazardExit, HAZARD_STEP_COST } from '../src/skills/hazardPlan.ts'
import { planEscape, ESCAPE_ROUTES, RETREAT_DEFAULTS, type EscapeInput } from '../src/skills/retreatPlan.ts'

test('hazards: powder snow unless leather boots, fire unless fire resistance, lava always', () => {
  assert.match(hazardOf('powder_snow')!, /powder snow/)
  assert.equal(hazardOf('powder_snow', { leatherBoots: true }), null)
  assert.ok(hazardOf('magma_block'))
  assert.equal(hazardOf('fire', { fireResistance: true }), null)
  assert.ok(hazardOf('lava', { fireResistance: true }), 'lava is still not ground')
  assert.ok(hazardOf('cobweb'))
  assert.equal(hazardOf('snow'), null, 'snow layers are fine')
  assert.equal(hazardOf('stone'), null)
  assert.equal(hazardOf(null), null)
})

test('path cost: in, under or over powder snow; nothing on plain ground or with leather boots', () => {
  assert.equal(hazardStepCost({ feet: 'powder_snow', head: 'air', below: 'dirt' }), HAZARD_STEP_COST)
  assert.equal(hazardStepCost({ feet: 'air', head: 'air', below: 'powder_snow' }), HAZARD_STEP_COST, 'walking onto it sinks in')
  assert.equal(hazardStepCost({ feet: 'air', head: 'powder_snow', below: 'stone' }), HAZARD_STEP_COST)
  assert.equal(hazardStepCost({ feet: 'air', head: 'air', below: 'powder_snow' }, { leatherBoots: true }), 0)
  assert.equal(hazardStepCost({ feet: 'air', head: 'air', below: 'magma_block' }), HAZARD_STEP_COST)
  assert.equal(hazardStepCost({ feet: 'air', head: 'air', below: 'grass_block' }), 0)
})

test('no pillar in powder snow (a block cannot go there), even with leather boots; none on magma', () => {
  assert.equal(pillarRefusal({ feet: 'powder_snow', head: 'air', below: 'dirt' }), 'standing in powder snow')
  assert.equal(pillarRefusal({ feet: 'powder_snow', head: 'air', below: 'dirt' }, { leatherBoots: true }), 'standing in powder snow')
  assert.match(pillarRefusal({ feet: 'air', head: 'air', below: 'magma_block' })!, /magma/)
  assert.equal(pillarRefusal({ feet: 'air', head: 'air', below: 'dirt' }), null)
  assert.equal(inHazard({ feet: 'powder_snow', head: 'air' })!.length > 0, true)
  assert.equal(inHazard({ feet: 'air', head: 'air' }), null)
})

test('the escape routes skip pillar and bunker in powder snow', () => {
  const input: EscapeInput = {
    home: null, canPlace: true, blocks: 16, headroom: 4, protectedHere: false, canDig: true, sealable: true, roofed: false, inWater: false,
    threats: [{ name: 'zombie', ranged: false, flying: false, dist: 2 }], hazardHere: 'standing in powder snow', settings: RETREAT_DEFAULTS
  }
  const p = planEscape(input, ['pillar', 'bunker', 'sprint'], ESCAPE_ROUTES)
  assert.deepEqual(p.usable, ['sprint'])
  assert.deepEqual(p.skipped.map(x => x.why), ['standing in powder snow', 'standing in powder snow'])
})

test('exit: the nearest standable cell with no hazard at the feet, head or floor', () => {
  // a 3-wide powder snow field on stone; plain ground from x = 2 on
  const cell = (dx: number, dy: number, _dz: number) => {
    if (dy === -1) return { name: 'stone', solid: true }
    if (dy === 0) return { name: Math.abs(dx) <= 1 ? 'powder_snow' : 'air', solid: false }
    if (dy === 1) return { name: 'air', solid: false }
    return { name: 'air', solid: false }
  }
  const e = hazardExit(cell)!
  assert.equal(Math.abs(e.dx), 2)
  assert.equal(e.dz, 0)
  assert.equal(hazardExit(() => ({ name: 'powder_snow', solid: false })), null, 'nothing but powder snow around')
  assert.equal(hazardExit(() => null), null)
})
