// Fight or flee against one or two slow melee mobs (src/skills/standPlan.ts), built from the
// three deaths on 2026-11-29: turning its back on a zombie villager at 5 health, hiding from a
// skeleton with a zombie on it, and the escape chains that gave each mob free hits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { standDecision, type StandInput } from '../src/skills/standPlan.ts'
import { RETREAT_DEFAULTS, retreatSettings } from '../src/skills/retreatPlan.ts'
import { bestCarriedWeapon } from '../src/skills/retreat.ts'

const stone = { name: 'stone_sword', damage: 5, cooldownMs: 625 }
const fist = { name: null, damage: 1, cooldownMs: 250 }
const bare = { points: 0, toughness: 0 }
const input = (o: Partial<StandInput> = {}): StandInput => ({
  health: 20, food: 20, mobs: [{ name: 'zombie', dist: 2 }], weapon: stone, defence: bare, difficulty: 'normal', settings: RETREAT_DEFAULTS, ...o
})

test('death 1: health 5, starving, no armour, a zombie villager in reach, a sword: fight, running costs more', () => {
  const d = standDecision(input({ health: 5, food: 0, mobs: [{ name: 'zombie_villager', dist: 1.5 }] }))!
  assert.equal(d.stand, true, d.why)
  assert.match(d.why, /running costs more/)
  assert.ok(d.fightDamage < d.fleeDamage)
})

test('one zombie, full health: fight with a sword, and bare-handed too', () => {
  assert.equal(standDecision(input())!.stand, true)
  const f = standDecision(input({ weapon: fist }))!
  assert.equal(f.stand, true, f.why)
  assert.match(f.why, /bare-handed/)
  // ...unless bare hands are switched off
  assert.equal(standDecision(input({ weapon: fist, settings: { ...RETREAT_DEFAULTS, standFists: false } })), null)
})

test('09:36 death: two zombies in reach at 11 health with a stone sword, fed: fight (fleeing cost it 10 health)', () => {
  const d = standDecision(input({ health: 11, mobs: [{ name: 'zombie', dist: 1.5 }, { name: 'zombie', dist: 2.5 }] }))!
  assert.equal(d.stand, true, d.why)
})

test('two zombies at 12 health bare-handed: fighting costs far more than running, no stand', () => {
  const d = standDecision(input({ health: 12, weapon: fist, mobs: [{ name: 'zombie', dist: 1.5 }, { name: 'zombie', dist: 2.5 }] }))!
  assert.equal(d.stand, false, d.why)
})

test('two zombies at full health with a stone sword: fight', () => {
  assert.equal(standDecision(input({ mobs: [{ name: 'zombie', dist: 1.5 }, { name: 'zombie', dist: 4 }] }))!.stand, true)
})

test('a nearly dead zombie gets finished even at low health', () => {
  const d = standDecision(input({ health: 4, food: 20, mobs: [{ name: 'zombie', dist: 2, health: 3 }] }))!
  assert.equal(d.stand, true, d.why)
})

test('not this rule: three zombies, a skeleton, a spider, a creeper, a baby zombie, a drowned in water', () => {
  const z = { name: 'zombie', dist: 2 }
  assert.equal(standDecision(input({ mobs: [z, z, z] })), null)
  assert.equal(standDecision(input({ mobs: [z, { name: 'skeleton', dist: 8, ranged: true, los: true }] })), null, 'death 2: a zombie and a skeleton in sight')
  assert.notEqual(standDecision(input({ mobs: [z, { name: 'skeleton', dist: 8, ranged: true, los: false }] })), null, 'an archer behind a wall does not count')
  assert.equal(standDecision(input({ mobs: [{ name: 'spider', dist: 2 }] })), null)
  assert.equal(standDecision(input({ mobs: [z, { name: 'creeper', dist: 5 }] })), null)
  assert.equal(standDecision(input({ mobs: [{ name: 'zombie', dist: 2, baby: true }] })), null)
  assert.equal(standDecision(input({ mobs: [{ name: 'drowned', dist: 2, inWater: true }] })), null)
  assert.notEqual(standDecision(input({ mobs: [{ name: 'drowned', dist: 2 }] })), null, 'a drowned on land is a slow zombie')
  assert.equal(standDecision(input({ mobs: [] })), null)
  assert.equal(standDecision(input({ mobs: [{ name: 'zombie', dist: 11 }] })), null, 'nothing close')
  assert.equal(standDecision(input({ settings: { ...RETREAT_DEFAULTS, standGround: false } })), null)
})

test('armour and a shield make standing easier; cornered makes running costlier', () => {
  const two = [{ name: 'zombie', dist: 1.5 }, { name: 'zombie', dist: 2.5 }]
  const wood = { name: 'wooden_sword', damage: 4, cooldownMs: 625 }
  assert.equal(standDecision(input({ health: 9, weapon: wood, mobs: two }))!.stand, false)
  assert.equal(standDecision(input({ health: 9, weapon: wood, mobs: two, defence: { points: 15, toughness: 0, shield: true }, shieldBlocks: 0.4 }))!.stand, true)
  const a = standDecision(input({ health: 9, weapon: wood, mobs: two }))!
  const b = standDecision(input({ health: 9, weapon: wood, mobs: two, cornered: true }))!
  assert.ok(b.fleeDamage > a.fleeDamage)
})

test('the margin and landed-share knobs move the line', () => {
  const s = (o: object) => standDecision(input({ health: 16, mobs: [{ name: 'zombie', dist: 1.5 }, { name: 'husk', dist: 3 }], settings: { ...RETREAT_DEFAULTS, standTurnHits: 1, ...o } }))!.stand
  assert.equal(s({}), true)
  assert.equal(s({ standMargin: 10 }), false)
  assert.equal(s({ standLanded: 1 }), false)
})

test('settings: defaults parse and bad values fall back', () => {
  assert.equal(RETREAT_DEFAULTS.standGround, true)
  assert.equal(RETREAT_DEFAULTS.standMobs, 2)
  assert.equal(retreatSettings({ standMobs: 9, standMargin: 5 }).standMobs, 2)
  assert.equal(retreatSettings({ standMargin: 5 }).standMargin, 5)
})

test('bestCarriedWeapon: by damage per second, bare hands when nothing', () => {
  assert.equal(bestCarriedWeapon(['dirt', 'stick']).name, null)
  assert.equal(bestCarriedWeapon(['stone_sword', 'wooden_sword']).name, 'stone_sword')
  assert.equal(bestCarriedWeapon(['iron_sword', 'stone_axe']).name, 'iron_sword')
  assert.equal(bestCarriedWeapon(['stone_pickaxe']).name, null, 'pickaxes are not counted')
})
