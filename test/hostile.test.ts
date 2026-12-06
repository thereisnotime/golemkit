import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isHostile, FLYING } from '../src/adapters/minecraft-java/helpers.ts'

const e = (name: string, type: string) => ({ name, type, isValid: true }) as any

test('hostile classification covers mobs minecraft-data types as plain "mob"', () => {
  for (const n of ['phantom', 'ghast', 'slime', 'magma_cube', 'shulker', 'hoglin']) assert.equal(isHostile(e(n, 'mob')), true, n)
  assert.equal(isHostile(e('zombie', 'hostile')), true)
  for (const n of ['enderman', 'piglin', 'zombified_piglin']) assert.equal(isHostile(e(n, 'hostile')), false, `${n} is neutral`)
  assert.equal(isHostile(e('cow', 'animal')), false)
  assert.equal(isHostile({ ...e('zombie', 'hostile'), isValid: false }), false)
  assert.ok(FLYING.has('phantom'))
})

test('protected areas need two refusals close together (one can be lag)', async () => {
  const { ProtectedAreas } = await import('../src/core/protection.ts')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const pa = new ProtectedAreas(join(tmpdir(), `mcb-prot-${process.pid}.json`))
  pa.clear()
  assert.equal(pa.add({ x: 100, y: 64, z: 100 }, { now: 0 }), false, 'first refusal is only a suspect')
  assert.equal(pa.isProtected({ x: 100, y: 64, z: 100 }), false)
  assert.equal(pa.add({ x: 300, y: 64, z: 300 }, { now: 1000 }), false, 'far away: another suspect')
  assert.equal(pa.add({ x: 103, y: 64, z: 101 }, { now: 1500 }), false, 'same lag burst: still a suspect')
  assert.equal(pa.add({ x: 103, y: 64, z: 101 }, { now: 30_000 }), true, 'second nearby refusal later confirms')
  assert.equal(pa.isProtected({ x: 110, y: 64, z: 110 }), true)
  assert.equal(pa.add({ x: 500, y: 64, z: 500 }, { confirmed: true }), true)
})

test('protected areas: breaks let through near a zone are kept (spaced, capped), refusals there drop them', async () => {
  const { ProtectedAreas } = await import('../src/core/protection.ts')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const file = join(tmpdir(), `mcb-prot-allow-${process.pid}.json`)
  const pa = new ProtectedAreas(file)
  pa.clear()
  assert.equal(pa.allow({ x: 543, y: 85, z: 67 }), false, 'no zone near: nothing to correct')
  pa.add({ x: 542, y: 71, z: 42 }, { confirmed: true })
  assert.equal(pa.allow({ x: 543, y: 85, z: 67 }), true)
  assert.equal(pa.allow({ x: 543, y: 84, z: 67 }), false, 'one within the spacing is enough')
  assert.equal(pa.allowedNear({ x: 544, y: 86, z: 68 }), true)
  assert.equal(pa.allowedNear({ x: 546, y: 85, z: 67 }), false)
  // kept on disk
  assert.equal(new ProtectedAreas(file).allowed.length, 1)
  // a refusal right there outweighs it
  pa.add({ x: 543, y: 85, z: 68 }, { confirmed: true })
  assert.equal(pa.allowedNear({ x: 543, y: 85, z: 67 }, 0), false)
  pa.clear()
})

test('adaptive weapon choice', async () => {
  const { pickMelee, hitDamage } = await import('../src/skills/weapons.ts')
  const sword = { name: 'iron_sword', damage: 6, speed: 1.6, enchants: [] }
  const axe = { name: 'iron_axe', damage: 9, speed: 0.9, enchants: [] }
  const smite = { name: 'stone_sword', damage: 5, speed: 1.6, enchants: [{ name: 'smite', lvl: 3 }] }
  assert.equal(pickMelee([sword, axe], { name: 'spider' })!.name, 'iron_sword', 'higher DPS by default')
  assert.equal(pickMelee([sword, axe], { name: 'spider', health: 8 })!.name, 'iron_axe', 'axe finishes in one hit')
  assert.equal(pickMelee([sword, axe], { name: 'vindicator', shielded: true })!.name, 'iron_axe', 'axe vs shield')
  assert.equal(pickMelee([sword, smite], { name: 'zombie' })!.name, 'stone_sword', 'smite vs undead')
  assert.equal(hitDamage(smite, 'spider'), 5, 'smite does nothing to spiders')
  assert.equal(pickMelee([], { name: 'zombie' }), null)
})

test('a door top half in an air cell of a blueprint with that door is not "player-made"', async () => {
  const { cellState } = await import('../src/skills/blueprint.ts')
  const roles = { door: { item: 'oak_door', accept: /_door$/ } } as any
  assert.equal(cellState({ role: 'air' }, 'spruce_door', roles, true), 'done')
  assert.equal(cellState({ role: 'air' }, 'spruce_door', {}, true), 'blocked', 'no door in this blueprint: not ours')
})

test('prune keeps only the zones it is told to', async () => {
  const { ProtectedAreas } = await import('../src/core/protection.ts')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const pa = new ProtectedAreas(join(tmpdir(), `mcb-prune-${process.pid}.json`))
  pa.clear()
  pa.add({ x: 0, y: 64, z: 0 }, { confirmed: true })
  pa.add({ x: 500, y: 64, z: 500 }, { confirmed: true })
  assert.equal(pa.prune(z => Math.abs(z.x) < 50), 1)
  assert.equal(pa.isProtected({ x: 500, y: 64, z: 500 }), false)
  assert.equal(pa.isProtected({ x: 0, y: 64, z: 0 }), true)
})
