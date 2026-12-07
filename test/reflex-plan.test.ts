import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mayReplace, HOLD_MS } from '../src/skills/reflexPlan.ts'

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

test('arbiter: an owner\'s command goes before a retreat or cover while healthy and unhurt', async () => {
  const { PLAYER_FIRST_HEALTH, PLAYER_FIRST_CALM_MS } = await import('../src/skills/reflexPlan.ts')
  const p = (o: Partial<Parameters<typeof mayReplace>[0]>) => s({ current: 'come', currentIsReflex: false, currentIsPlayer: true, health: 20, hurtAgoMs: Infinity, ...o })
  // live: Pax at full health walled itself in from a skeleton every minute while pe4ka called it
  assert.match(mayReplace(p({ next: 'retreat' }))!, /player's come goes first/)
  assert.match(mayReplace(p({ next: 'ranged_defense' }))!, /goes first/)
  // hurt lately, or low: the reflex goes first again
  assert.equal(mayReplace(p({ next: 'retreat', hurtAgoMs: PLAYER_FIRST_CALM_MS - 1 })), null)
  assert.equal(mayReplace(p({ next: 'retreat', health: PLAYER_FIRST_HEALTH - 1 })), null)
  assert.equal(mayReplace(p({ next: 'retreat', health: undefined })), null, 'unknown health counts as low')
  // a mob on it, drowning, a fall, a creeper: never held back
  for (const next of ['defend', 'air', 'water_bucket', 'creeper', 'climb_out']) assert.equal(mayReplace(p({ next })), null, next)
  assert.equal(mayReplace(p({ next: 'retreat', urgent: true })), null)
  // not a player's command: as before
  assert.equal(mayReplace(p({ next: 'retreat', currentIsPlayer: false })), null)
})
