import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mayReplace, HOLD_MS, combatReflexStep, type CombatReflexState } from '../src/skills/reflexPlan.ts'

const s = (o: Partial<Parameters<typeof mayReplace>[0]>) => ({ current: 'defend', currentIsReflex: true, sinceStartMs: 5000, healthDrop: 0, next: 'retreat', meleeDist: Infinity, ...o })

test('arbiter: idle, a non-reflex action or an unrefereed one never blocks a reflex', () => {
  assert.equal(mayReplace(s({ current: null })), null)
  assert.equal(mayReplace(s({ currentIsReflex: false })), null, "a player's command is the priorities' business")
  assert.equal(mayReplace(s({ current: 'gear_up' })), null)
})

test('arbiter: a reflex keeps the body 1.5 s unless health drops sharply; water always', () => {
  assert.equal(mayReplace(s({ sinceStartMs: 300 })), 'defend just started')
  assert.equal(mayReplace(s({ sinceStartMs: HOLD_MS + 1 })), null)
  assert.equal(mayReplace(s({ sinceStartMs: 300, healthDrop: 5 })), null)
  assert.equal(mayReplace(s({ sinceStartMs: 300, next: 'water_bucket' })), null)
  assert.equal(mayReplace(s({ next: 'defend' })), 'already running')
})

test('arbiter: the underground skeleton case does not flap (climb_out / ranged_defense / defend)', () => {
  // climbing out: archers don't pull it back into ranged_defense, a spider 4 blocks off doesn't start a fight
  assert.match(mayReplace(s({ current: 'climb_out', next: 'ranged_defense' }))!, /gets away/)
  assert.match(mayReplace(s({ current: 'climb_out', next: 'defend', meleeDist: 4 }))!, /nothing adjacent/)
  assert.equal(mayReplace(s({ current: 'climb_out', next: 'defend', meleeDist: 1.5 })), null, 'a spider on it')
  assert.match(mayReplace(s({ current: 'retreat', next: 'defend', meleeDist: 5 }))!, /nothing adjacent/)
  // ranged_defense isn't interrupted by defend for a mob further than 3
  assert.match(mayReplace(s({ current: 'ranged_defense', next: 'defend', meleeDist: 5 }))!, /no melee mob within 3/)
  assert.equal(mayReplace(s({ current: 'ranged_defense', next: 'defend', meleeDist: 2 })), null)
  // getting out still wins over fighting archers
  assert.equal(mayReplace(s({ current: 'ranged_defense', next: 'climb_out' })), null)
  assert.equal(mayReplace(s({ current: 'defend', next: 'climb_out' })), null)
})

test('arbiter: the creeper watch (death 3: blown up during climb_out)', () => {
  // urgent (a lit fuse in blast range, or one inside 3.5 blocks): over climb_out, retreat, ranged_defense, even in the hold
  assert.equal(mayReplace(s({ current: 'climb_out', next: 'creeper', urgent: true, sinceStartMs: 200 })), null)
  assert.equal(mayReplace(s({ current: 'retreat', next: 'creeper', urgent: true })), null)
  assert.equal(mayReplace(s({ current: 'air', next: 'creeper', urgent: true })), null)
  assert.equal(mayReplace(s({ current: 'climb_out', next: 'defend', urgent: true, meleeDist: 4 })), null, 'defend started to hit a creeper close by')
  assert.match(mayReplace(s({ current: 'water_bucket', next: 'creeper', urgent: true }))!, /water_bucket first/)
  // not urgent: the normal hold
  assert.match(mayReplace(s({ current: 'climb_out', next: 'creeper', sinceStartMs: 200 }))!, /just started/)
  // while it runs, nothing but water and air takes the body back
  assert.match(mayReplace(s({ current: 'creeper', next: 'defend', healthDrop: 6 }))!, /clear of the blast/)
  assert.equal(mayReplace(s({ current: 'creeper', next: 'water_bucket' })), null)
})

test('arbiter: stepping out of powder snow or fire is urgent too (Pax froze in powder snow during defend)', () => {
  assert.equal(mayReplace(s({ current: 'defend', next: 'leave_hazard', urgent: true, sinceStartMs: 100 })), null)
  assert.match(mayReplace(s({ current: 'water_bucket', next: 'leave_hazard', urgent: true }))!, /water_bucket first/)
})

test('combat reflexes follow the safety planner: no fight against its pick to get away (Pax, 7 deaths in 30 min after night respawns)', () => {
  const step = (o: Partial<CombatReflexState>) => combatReflexStep({ next: 'defend', plan: 'fight', planRunning: false, current: null, ...o }).do
  // the planner fights, or nothing beats carrying on: the reflex starts as before
  for (const plan of ['fight', 'none', 'hold', 'eat', 'creeper']) {
    assert.equal(step({ plan }), 'start', `defend on ${plan}`)
    assert.equal(step({ plan, next: 'ranged_defense' }), 'start', `ranged_defense on ${plan}`)
  }
  assert.equal(step({ plan: 'cover', next: 'ranged_defense' }), 'start', 'cover is what ranged_defense does')
  // the planner gets away: never a fight; its escape starts unless one already runs
  for (const plan of ['flee', 'shelter', 'go_home']) {
    for (const next of ['defend', 'ranged_defense'] as const) {
      for (const current of [null, '', 'chop_tree', 'gather_food', 'defend', 'ranged_defense']) assert.equal(step({ plan, next, current }), 'follow', `${next} on ${plan} during ${current}`)
      for (const current of ['shelter', 'go_home', 'retreat', 'bunker', 'pillar', 'climb_out']) assert.equal(step({ plan, next, current }), 'leave', `${next} on ${plan} during ${current}`)
    }
  }
  // hiding from shooters: a melee mob within 4 doesn't turn it into a fist fight
  assert.equal(step({ plan: 'cover', current: 'chop_tree' }), 'follow')
  assert.equal(step({ plan: 'cover', current: 'ranged_defense' }), 'leave')
  // the planner's own pick still running (shelter walking out of spawn, a skeleton aims): left alone
  for (const next of ['defend', 'ranged_defense'] as const) assert.equal(step({ next, plan: 'shelter', planRunning: true, current: 'shelter' }), 'leave')
  assert.equal(step({ next: 'ranged_defense', plan: 'fight', planRunning: true, current: 'defend' }), 'leave', 'its fight goes for the archers itself')
})
