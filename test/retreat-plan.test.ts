// Fight numbers and recovery (src/skills/retreatPlan.ts): mob hits, armour, difficulty, which way
// home lies, recovering after an escape, settings.retreat.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  homeThroughThreats, recoverStep, retreatSettings, afterArmour, armourDefence, difficultyDamage, mobHit, RETREAT_DEFAULTS, RetreatSchema
} from '../src/skills/retreatPlan.ts'
import { TOGGLES } from '../src/core/toggles.ts'

const S = RETREAT_DEFAULTS
test('armour, toughness, protection and difficulty scale a hit', () => {
  const iron = armourDefence(['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'])
  assert.deepEqual(iron, { points: 15, toughness: 0 })
  assert.deepEqual(armourDefence(['diamond_chestplate', null, 'stone_sword']), { points: 8, toughness: 2 })
  assert.ok(afterArmour(3, iron) > 1.3 && afterArmour(3, iron) < 1.5, 'iron takes a zombie hit from 3 to about 1.4')
  assert.equal(afterArmour(10, { points: 0, toughness: 0 }), 10)
  assert.equal(Math.round(afterArmour(10, { points: 20, toughness: 8 }) * 10) / 10, 3)
  assert.ok(afterArmour(4, { points: 0, toughness: 0, epf: 10 }) < 2.5)
  assert.equal(difficultyDamage(3, 'easy'), 2.5)
  assert.equal(difficultyDamage(3, 'hard'), 4.5)
  assert.equal(difficultyDamage(3, 'peaceful'), 0)
  assert.equal(difficultyDamage(3, null), 3)
  assert.equal(mobHit('some_modded_mob')?.damage, 4)
})

test('home through threats: home on the mobs\' side with a mob in between', () => {
  assert.equal(homeThroughThreats({ x: 20, z: 0 }, [{ x: 3, z: 1 }]), true)
  assert.equal(homeThroughThreats({ x: 20, z: 0 }, [{ x: -3, z: 0 }]), false, 'mob behind')
  assert.equal(homeThroughThreats({ x: 20, z: 0 }, [{ x: 0, z: 4 }]), false, 'mob to the side')
  assert.equal(homeThroughThreats({ x: 5, z: 0 }, [{ x: 10, z: 0 }]), false, 'mob beyond home')
  assert.equal(homeThroughThreats({ x: 20, z: 0 }, []), false)
})

test('recover: fight when cornered, eat when it heals, come back healthy, give up in time', () => {
  const r = (o: Partial<Parameters<typeof recoverStep>[0]>) => recoverStep({ health: 8, food: 15, hasFood: true, mobInReach: false, elapsedMs: 0, settings: S, ...o })
  assert.equal(r({ mobInReach: true }), 'fight')
  assert.equal(r({}), 'eat')
  assert.equal(r({ food: 20 }), 'wait')
  assert.equal(r({ hasFood: false }), 'wait')
  assert.equal(r({ health: 16 }), 'healed')
  assert.equal(r({ elapsedMs: 61_000 }), 'give_up')
})

test('settings: defaults, bad values keep the default, every key has a toggle', () => {
  assert.equal(S.returnAbove, 16)
  const s = retreatSettings({ returnAbove: 12, maxEscapes: 'x' })
  assert.equal(s.returnAbove, 12)
  assert.equal(s.maxEscapes, 2)
  assert.deepEqual(retreatSettings(undefined), S)
  const keys = new Set(TOGGLES.filter(t => t.key.startsWith('retreat.')).map(t => t.key.slice(8)))
  assert.deepEqual([...keys].sort(), Object.keys(RetreatSchema.shape).sort())
  for (const t of TOGGLES.filter(t => t.key.startsWith('retreat.'))) assert.ok(t.schema.safeParse((S as any)[t.key.slice(8)]).success, t.key)
})
