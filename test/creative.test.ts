import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { flyNear, planFlight, takeFromCreative, forgetWideFlights } from '../src/skills/creative.ts'

const require = createRequire(import.meta.url)
const Registry = require('prismarine-registry')

/** A creative bot in a flat world: ground up to y=63, a stone wall at x=10 from y 64 to 80. */
function fakeCreativeBot (setSlot?: (slot: number, item: any) => Promise<void>) {
  const slots: any[] = new Array(46).fill(null)
  const bot: any = {
    game: { gameMode: 'creative' },
    registry: Registry('1.21.1'),
    entity: { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0) },
    physics: { gravity: 0.08 },
    blockAt: (p: Vec3) => {
      const solid = p.y <= 63 || (p.x === 10 && p.y <= 80)
      return { name: solid ? 'stone' : 'air', boundingBox: solid ? 'block' : 'empty', position: p }
    },
    inventory: { slots },
    creative: {
      startFlying () { bot.physics.gravity = 0 },
      setInventorySlot: setSlot ?? (async (slot: number, item: any) => { slots[slot] = item })
    }
  }
  return bot
}

test('creative: flies up, across and down to a free spot', async () => {
  const bot = fakeCreativeBot()
  const ok = await flyNear(bot, new Vec3(6.5, 64, 3.5), new AbortController().signal)
  assert.equal(ok, true)
  assert.ok(bot.entity.position.distanceTo(new Vec3(6.5, 64, 3.5)) < 0.01)
})

test('creative: a flight into a wall gives up quickly instead of hanging', async () => {
  const bot = fakeCreativeBot()
  const t0 = Date.now()
  const ok = await flyNear(bot, new Vec3(10.5, 70, 0.5), new AbortController().signal)
  assert.equal(ok, false)
  assert.ok(Date.now() - t0 < 10_000)
  const p = bot.entity.position.floored()
  assert.notEqual(bot.blockAt(p).boundingBox, 'block', 'never ends up inside the wall')
})

test('creative: over a wall taller than the usual climb, never through it', async () => {
  const bot = fakeCreativeBot()
  const dest = new Vec3(14.5, 64, 0.5)
  const ok = await flyNear(bot, dest, new AbortController().signal)
  assert.equal(ok, true)
  assert.ok(bot.entity.position.distanceTo(dest) < 0.01)
})

test('flight plan: straight when free, lowest climb over a wall, none out of a closed room', () => {
  const wall = (p: { x: number, y: number, z: number }) => !(Math.floor(p.y) <= 63 || (Math.floor(p.x) === 10 && Math.floor(p.y) <= 80))
  assert.deepEqual(planFlight({ x: 0.5, y: 64, z: 0.5 }, { x: 6.5, y: 64, z: 0.5 }, wall), [{ x: 6.5, y: 64, z: 0.5 }])
  const over = planFlight({ x: 0.5, y: 64, z: 0.5 }, { x: 14.5, y: 64, z: 0.5 }, wall)
  assert.equal(over?.length, 3)
  assert.equal(over![0]!.y, 84, 'the lowest height in the list that clears the wall (64 + 20)')
  // a room with walls and a roof round the start: no way out by air
  const room = (p: { x: number, y: number, z: number }) => {
    const [x, y, z] = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)]
    if (y <= 63) return false
    const shell = Math.abs(x) <= 3 && Math.abs(z) <= 3 && y <= 68 && (Math.abs(x) === 3 || Math.abs(z) === 3 || y === 68)
    return !shell
  }
  assert.equal(planFlight({ x: 0.5, y: 64, z: 0.5 }, { x: 10.5, y: 64, z: 0.5 }, room), null)
})

test('creative: a preempted flight stops', async () => {
  const bot = fakeCreativeBot()
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 120)
  await assert.rejects(flyNear(bot, new Vec3(60.5, 64, 0.5), ctl.signal), (e: Error) => e.name === 'ActionAbortedError')
})

test('creative stock: items land in empty slots and are counted from the inventory', async () => {
  const bot = fakeCreativeBot()
  const r = await takeFromCreative(bot, new AbortController().signal, { cobblestone: 130, nonsense_block: 1 })
  assert.equal(r.taken, 130)
  assert.deepEqual(r.unknown, ['nonsense_block'])
  assert.equal(bot.inventory.slots.filter((s: any) => s?.name === 'cobblestone').length, 3)
})

test('creative stock: a server that never confirms a slot does not hang the build', async () => {
  const bot = fakeCreativeBot(() => new Promise(() => {}))
  const t0 = Date.now()
  const r = await takeFromCreative(bot, new AbortController().signal, { cobblestone: 64 }, 100)
  assert.ok(Date.now() - t0 < 2000)
  assert.equal(r.taken, 0)
  assert.match(r.error ?? '', /didn't confirm/)
})

test('escape plan: shut in a closed room, out through the fewest own blocks to open sky, never a player block', async () => {
  const { escapePlan } = await import('../src/skills/creative.ts')
  // a 3x3x3 room of own blocks round (0,64,0), its roof a player's: the way out is sideways through 2 own blocks (feet and head)
  const wall = (p: { x: number, y: number, z: number }) => Math.max(Math.abs(p.x), Math.abs(p.z)) === 2 && p.y >= 64 && p.y <= 66
  const roof = (p: { x: number, y: number, z: number }) => Math.max(Math.abs(p.x), Math.abs(p.z)) <= 2 && p.y === 67
  const solid = (p: { x: number, y: number, z: number }) => p.y < 64 || wall(p) || roof(p)
  const plan = escapePlan({ x: 0.5, y: 64, z: 0.5 }, p => !solid(p), p => wall(p), p => { for (let y = p.y; y < p.y + 6; y++) if (solid({ ...p, y })) return false; return true })
  assert.ok(plan)
  assert.equal(plan.breaks.length, 2)
  assert.ok(plan.breaks.every(wall), 'only own wall blocks, not the player roof')
  assert.equal(escapePlan({ x: 0.5, y: 64, z: 0.5 }, p => !solid(p), () => false, () => false), null)
})

test('maze flight: inside a closed hall, round a wall to the far side, legs only at the turns', async () => {
  const { planFlight } = await import('../src/skills/creative.ts')
  // a hall x 0..10, z 0..10, y 64..67 inside, roofed and walled; a wall at x=5 from z=0 to z=8 (gap at z=9)
  const inside = (p: { x: number, y: number, z: number }) => {
    const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z)
    if (x < 0 || x > 10 || z < 0 || z > 10 || y < 64 || y > 67) return false
    return !(x === 5 && z <= 8)
  }
  const legs = planFlight({ x: 2.5, y: 64, z: 2.5 }, { x: 8.5, y: 64, z: 2.5 }, p => inside(p) && inside({ ...p, y: p.y + 1 }))
  assert.ok(legs, 'a way round the wall')
  assert.ok(legs.length >= 2 && legs.length <= 5, `few legs: ${legs.length}`)
  assert.deepEqual(legs.at(-1), { x: 8.5, y: 64, z: 2.5 })
})

test('planFlight goes out to the sky and back in when both ends are under a wide roof', () => {
  // a roof at y 70 over x -20..40, z -20..20, open beyond; walls nowhere: the maze box (8) can't reach the edge
  // from start at x 0 or dest at x 20... unless it goes via the sky: the roof's west edge is 20 from start
  const roof = (p: { x: number, y: number, z: number }) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    if (y === 70 && x >= -9 && x <= 29 && z >= -30 && z <= 30) return false
    // a wall between the two ends, under the roof
    if (x === 10 && y < 70 && y >= 60) return false
    return y >= 60
  }
  const body = (p: { x: number, y: number, z: number }) => [0, 0.9, 1.79].every(dy => roof({ x: p.x, y: p.y + dy, z: p.z }))
  const legs = planFlight({ x: 0.5, y: 64, z: 0.5 }, { x: 20.5, y: 64, z: 0.5 }, body)
  assert.ok(legs, 'a way via the sky')
  assert.deepEqual(legs!.at(-1), { x: 20.5, y: 64, z: 0.5 })
  assert.ok(legs!.some(p => p.y > 70), 'it goes over the roof')
})

test('planFlight via the sky: a low start beside a tall build, the way in high up', () => {
  // a tower x 5..15 up to y 100, hollow inside from y 90 with an open top: dest inside at y 95
  const world = (p: { x: number, y: number, z: number }) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    if (y < 60) return false
    const inTower = x >= 5 && x <= 15 && z >= -5 && z <= 5
    if (!inTower || y > 100) return true
    const hollow = x >= 7 && x <= 13 && z >= -3 && z <= 3 && y >= 90
    return hollow
  }
  const body = (p: { x: number, y: number, z: number }) => [0, 0.9, 1.79].every(dy => world({ x: p.x, y: p.y + dy, z: p.z }))
  const legs = planFlight({ x: 0.5, y: 64, z: 0.5 }, { x: 10.5, y: 95, z: 0.5 }, body)
  assert.ok(legs, 'over the top and down in')
  assert.deepEqual(legs!.at(-1), { x: 10.5, y: 95, z: 0.5 })
})

test('flight: into a big closed hall whose only door is far round', () => {
  // live: Rax outside the cathedral's north side, the frozen water inside the nave, the door 50 blocks round to the south
  forgetWideFlights()
  const inHall = (x: number, y: number, z: number) => x >= 0 && x <= 40 && z >= 0 && z <= 60 && y >= 1 && y <= 12
  const wall = (x: number, y: number, z: number) => (x === -1 || x === 41 || z === -1 || z === 61) && x >= -1 && x <= 41 && z >= -1 && z <= 61 && y >= 0 && y <= 13
  const roof = (x: number, y: number, z: number) => y === 13 && x >= -1 && x <= 41 && z >= -1 && z <= 61
  const door = (x: number, y: number, z: number) => z === 61 && x >= 19 && x <= 21 && y >= 1 && y <= 2 // 2 high: a body just fits
  const cell = (x: number, y: number, z: number) => y >= 1 && (door(x, y, z) || !(roof(x, y, z) || wall(x, y, z)))
  // like the bot's flyable(): the whole body, feet and head
  const free = (p: { x: number, y: number, z: number }) => {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    return cell(x, y, z) && cell(x, y + 1, z)
  }
  const start = { x: 20.5, y: 5, z: -10.5 } // outside the north wall
  const dest = { x: 10.5, y: 2, z: 15.5 } // inside, by the north end
  assert.ok(inHall(10, 2, 15))
  const legs = planFlight(start, dest, free)
  assert.ok(legs, 'a way in through the far door')
  assert.deepEqual(legs!.at(-1), dest)
  // a hall with no door at all: none, and the same search isn't run again within a minute
  const shut = (p: { x: number, y: number, z: number }) => free(p) && !door(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))
  forgetWideFlights()
  const t0 = performance.now()
  assert.equal(planFlight(start, dest, shut), null)
  const first = performance.now() - t0
  const t1 = performance.now()
  assert.equal(planFlight(start, dest, shut), null)
  assert.ok(performance.now() - t1 < first, 'the failed wide search is remembered')
})
