import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strayVehicles, type SiteEntity } from '../src/skills/siteEntitiesPlan.ts'

const e = (id: number, name: string, x: number, riders = 0): SiteEntity => ({ id, name, x, y: 62.3, z: -230.6, riders })
const site = (p: { x: number, y: number, z: number }) => p.x >= 80 && p.x <= 100 && p.y === 62 && p.z === -231

test('strayVehicles: empty boats, rafts and minecarts in the site go; ridden, chest and outside ones stay', () => {
  const got = strayVehicles([
    e(1, 'oak_boat', 90.5),
    e(2, 'bamboo_raft', 91.2),
    e(3, 'minecart', 92.9),
    e(4, 'oak_chest_boat', 93),
    e(5, 'chest_minecart', 94),
    e(6, 'spruce_boat', 95, 1),
    e(7, 'oak_boat', 120),
    e(8, 'zombie', 96),
    e(9, 'armor_stand', 97)
  ], site)
  assert.deepEqual(got.map(x => x.id), [1, 2, 3])
})

test('strayVehicles: a minecart parked on a planned rail (a coaster\'s station) stays, a boat there goes', () => {
  const rail = (p: { x: number, y: number, z: number }) => p.x === 90
  const got = strayVehicles([e(1, 'minecart', 90.5), e(2, 'oak_boat', 90.4), e(3, 'minecart', 91.5)], site, rail)
  assert.deepEqual(got.map(x => x.id), [2, 3])
})
