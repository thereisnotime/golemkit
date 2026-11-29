// Scouting helpers (dry waypoints, rings a smaller search covered), the farm chore and keep_fed's
// starving hold: pure decisions, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  dryWaypoint, scoutWaypoints
} from '../src/skills/foodPlan.ts'
import { starvingHold, STARVING_HOLD_SCORE } from '../src/adapters/minecraft-java/behaviors/keepFed.ts'

test('wet waypoints: a dry spot near it instead, never one known to be wet', () => {
  const c = { x: 0, z: 0 }
  const w = { x: -120, z: 0 } // west, out at sea past x = -100
  const sea = (p: { x: number, z: number }) => p.x < -100
  const alt = dryWaypoint(c, w, sea)!
  assert.ok(alt && !sea(alt), JSON.stringify(alt))
  assert.ok(Math.hypot(alt.x, alt.z) < 120, 'pulled in towards home')
  assert.equal(dryWaypoint(c, w, () => true), null, 'water everywhere around it: skip')
  const unknown = dryWaypoint(c, w, p => p.x < -110 ? true : null)
  assert.ok(unknown, 'not loaded is fine (the walk will see)')
})

test('scout waypoints: a wider search skips the rings a smaller one covered', () => {
  const inner = scoutWaypoints({ x: 0, z: 0 }, 120, { minRadius: 48 })
  assert.ok(inner.every(w => w.distance > 48))
  assert.ok(inner.some(w => w.distance === 64) && inner.some(w => w.distance === 120))
  const wide = scoutWaypoints({ x: 0, z: 0 }, 250, { minRadius: 120 })
  assert.ok(wide.every(w => w.distance > 120))
  assert.deepEqual(scoutWaypoints({ x: 0, z: 0 }, 48).map(w => w.distance)[0], 48)
})

test('farm chore: a full-size farm with empty cells and no seeds goes for seeds', async () => {
  const { farmChore } = await import('../src/skills/foodPlan.ts')
  const w: any = { night: false, danger: false, food: 15, seeds: 0, grass: true, hasFarm: true, farmDistance: 20, farmWork: 0, farmSeedsWanted: 50, farmSize: 9, farmTarget: 9, canStartFarm: true, canBreed: false, paused: {}, now: 1 }
  const c = farmChore(w, { growFarm: true, startFarm: true, breed: true, minSeeds: 8, farmAbove: 14, tendRange: 128 } as any)
  assert.equal(c?.chore, 'seeds')
})

// Pax, 23 Nov 2026: food 12, stone tools, no armour (gear about 25), its farm replanted and growing.
// The ladder widened to 120 blocks, it met three skeletons out there and died.
// Seen live (another test bot): food 0 at night, keep_fed waited for day while stay_safe and chop_wood_loop took turns, and it starved.
test('starving between tries: keep_fed holds the body over chores, under the night trip home', () => {
  const o = { below: 14, healBelow: 14 }
  assert.ok(starvingHold(0, 10, o))
  assert.ok(starvingHold(6, 20, o))
  assert.ok(!starvingHold(7, 20, o), 'hungry but not starving: chores may run while it waits')
  assert.ok(STARVING_HOLD_SCORE > 38 && STARVING_HOLD_SCORE > 40, 'above chop_wood_loop (38) and stay_safe hold (40)')
  assert.ok(STARVING_HOLD_SCORE < 48, "below stay_safe's night trip home (48)")
})

