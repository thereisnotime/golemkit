// Hazard blocks (src/skills/hazardPlan.ts): Pax fled two zombies into powder snow, could not
// pillar out of it and froze to death (2026-11-29 09:39).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hazardOf, hazardStepCost, pillarRefusal, inHazard, HAZARD_STEP_COST } from '../src/skills/hazardPlan.ts'
import { safetyPlan } from '../src/skills/safetyPlan.ts'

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

test('the safety planner shelters nowhere in powder snow', () => {
  const d = safetyPlan({
    health: 8, food: 20, defence: { points: 0, toughness: 0 }, weapon: { name: null, damage: 1, cooldownMs: 250 }, hasFood: false, blocks: 16, night: false, home: null,
    threats: [{ name: 'zombie', dist: 2 }], canDig: true, canPlace: true, diggable: true, hazard: 'standing in powder snow'
  })
  assert.deepEqual(d.refused.find(r => r.option === 'shelter'), { option: 'shelter', why: 'standing in powder snow' })
})

