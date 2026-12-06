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


test('bunker: never dig a block with lava on any side, below, above or diagonally beside it', async () => {
  const { lavaDigRefusal, DIG_NEIGHBOURS } = await import('../src/skills/hazardPlan.ts')
  const none = Object.fromEntries(Object.keys(DIG_NEIGHBOURS).map(k => [k, 'stone']))
  assert.equal(lavaDigRefusal(none), null)
  for (const k of Object.keys(DIG_NEIGHBOURS)) assert.match(lavaDigRefusal({ ...none, [k]: 'lava' })!, new RegExp(`lava ${k}`), k)
  assert.equal(lavaDigRefusal({ ...none, below: 'water' }), null, 'water is floodsIfDug\'s')
  assert.ok(DIG_NEIGHBOURS.below && DIG_NEIGHBOURS['north-east'])
})

test('safety: burning counts as damage over time on every option (8 s after fire, 15 after lava, none in water)', async () => {
  const { burningSeconds, burnDamage } = await import('../src/skills/safetyPlan.ts')
  assert.equal(burningSeconds({ burning: true }), 8)
  assert.equal(burningSeconds({ burning: true, inLava: true }), 15)
  assert.equal(burningSeconds({ burning: true, inWater: true }), 0)
  assert.equal(burningSeconds({ burning: true, fireResistance: true }), 0)
  assert.equal(burningSeconds({ burning: false }), 0)
  assert.equal(burnDamage({ burningS: 8 }, 60), 8)
  assert.equal(burnDamage({ burningS: 8 }, 1.6), 1.6)
})

test('safety: a burning bot expects more damage from every option and a likelier death', () => {
  const s = {
    health: 8, food: 20, defence: { points: 0, toughness: 0 }, weapon: { name: null, damage: 1, cooldownMs: 250 }, hasFood: false, blocks: 16, night: false, home: null,
    threats: [{ name: 'zombie', dist: 4 }], canDig: true, canPlace: true, diggable: true
  }
  const cool = safetyPlan(s)
  const hot = safetyPlan({ ...s, burningS: 8 })
  const base = (d: ReturnType<typeof safetyPlan>) => d.scores.find(x => x.option === 'none')!
  assert.ok(base(hot).damage >= base(cool).damage + 7.9)
  assert.ok(base(hot).death >= base(cool).death && base(hot).loss > base(cool).loss)
})
