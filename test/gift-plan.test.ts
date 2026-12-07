import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  tosserOf, inPickupReach, onLid, wallSideFor, openRefusal, giftStep, itemsText, thanksText, countsOf, eatGiftNow,
  newGiftBook, noteToss, noteCollected, dueThanks, shouldSay, pruneGifts, giftOwner, GIFT_TTL_MS, type GiftDrop, type GiftSituation
} from '../src/skills/giftPlan.ts'

const owner = { name: 'pe4ka', pos: { x: 10.5, y: 64, z: 10.5 }, owner: true }
const stranger = { name: 'bob', pos: { x: 20.5, y: 64, z: 20.5 }, owner: false }

test('gift: a toss spawns at the eyes of the player who threw it', () => {
  assert.equal(tosserOf({ x: 10.5, y: 65.32, z: 10.5 }, [owner, stranger]), 'pe4ka')
  assert.equal(tosserOf({ x: 10.9, y: 64.97, z: 10.2 }, [owner]), 'pe4ka', 'sneaking, a bit of movement lag')
  assert.equal(tosserOf({ x: 20.5, y: 65.32, z: 20.5 }, [owner, stranger]), null, "someone else's toss is no gift")
  assert.equal(tosserOf({ x: 10.5, y: 64.25, z: 10.5 }, [owner]), null, 'a block drop at the feet')
  assert.equal(tosserOf({ x: 13.5, y: 65.3, z: 10.5 }, [owner]), null, 'too far to the side')
  // the nearest candidate decides
  assert.equal(tosserOf({ x: 10.5, y: 65.3, z: 10.5 }, [{ ...stranger, pos: { x: 10.6, y: 64, z: 10.5 } }, owner]), 'pe4ka')
  assert.equal(tosserOf({ x: 10.5, y: 65.3, z: 10.5 }, [{ ...stranger, pos: { x: 10.5, y: 64, z: 10.5 } }, { ...owner, pos: { x: 11.2, y: 64, z: 10.5 } }]), null)
})

test('gift: pickup reach is the player box grown by 1 sideways and 0.5 up and down', () => {
  const me = { x: 0.5, y: 60, z: 0.5 }
  assert.equal(inPickupReach(me, { x: 1.5, y: 60, z: 0.5 }), true)
  assert.equal(inPickupReach(me, { x: 2.5, y: 60, z: 0.5 }), false)
  assert.equal(inPickupReach(me, { x: 0.5, y: 62.2, z: 0.5 }), true)
  assert.equal(inPickupReach(me, { x: 0.5, y: 63, z: 0.5 }), false, 'on the lid of a 3 deep pit')
})

test('gift: on the lid of a pit and which wall to open', () => {
  const me = { x: 0.5, y: 60, z: 0.5 } // lid at y 62, its top at 63
  assert.equal(onLid(me, { x: 0.3, y: 63, z: 0.8 }), true)
  assert.equal(onLid(me, { x: 1.3, y: 63, z: 0.8 }), false, 'on the ground beside the lid')
  assert.equal(onLid(me, { x: 0.3, y: 61, z: 0.8 }), false)
  assert.deepEqual(wallSideFor(me, { x: 2.5, y: 60, z: 0.5 }), { dx: 1, dz: 0 })
  assert.deepEqual(wallSideFor(me, { x: 0.5, y: 60, z: -1.4 }), { dx: 0, dz: -1 })
  assert.equal(wallSideFor(me, { x: 4.5, y: 60, z: 0.5 }), null)
})

test('gift: opening up is refused near mobs, creepers further, and at low health', () => {
  assert.equal(openRefusal([], 7), null)
  assert.equal(openRefusal([{ name: 'zombie', dist: 12 }], 7), null)
  assert.equal(openRefusal([{ name: 'zombie', dist: 5.2 }], 7), 'a zombie is 5 blocks away')
  assert.equal(openRefusal([{ name: 'creeper', dist: 10 }], 20), 'a creeper is 10 blocks away')
  assert.equal(openRefusal([{ name: 'cave_spider', dist: 14 }], 3), "I'm down to 3 health with a cave spider 14 blocks away")
})

const drop = (p: Partial<GiftDrop> & { pos: GiftDrop['pos'] }): GiftDrop => ({ id: 1, item: 'bread', count: 5, ageMs: 5000, gift: 'pe4ka', ...p })
const sit = (p: Partial<GiftSituation>): GiftSituation => ({ me: { x: 0.5, y: 60, z: 0.5 }, shelter: 'none', drops: [], threats: [], health: 7, inventoryFull: false, ...p })

test('gift step: nothing, full, landing, in reach, walk', () => {
  assert.deepEqual(giftStep(sit({})), { kind: 'none' })
  assert.equal(giftStep(sit({ drops: [drop({ pos: { x: 5, y: 60, z: 0 } })], inventoryFull: true })).kind, 'later')
  assert.equal(giftStep(sit({ drops: [drop({ pos: { x: 5, y: 60, z: 0 }, ageMs: 300 })] })).kind, 'wait')
  assert.equal(giftStep(sit({ drops: [drop({ pos: { x: 1, y: 60, z: 0.5 } })] })).kind, 'wait')
  const stuck = giftStep(sit({ drops: [drop({ pos: { x: 1, y: 60, z: 0.5 }, ageMs: 20_000 })] }))
  assert.equal(stuck.kind, 'later')
  assert.deepEqual(giftStep(sit({ drops: [drop({ id: 7, pos: { x: 5, y: 60, z: 0 } })] })), { kind: 'walk', ids: [7] })
})

test('gift step: sealed in a pit, the toss on the lid (the Pax bug)', () => {
  const lid = drop({ id: 3, pos: { x: 0.4, y: 63, z: 0.6 } })
  assert.deepEqual(giftStep(sit({ shelter: 'pit', drops: [lid] })), { kind: 'open_lid', ids: [3] })
  const zombie = giftStep(sit({ shelter: 'pit', drops: [lid], threats: [{ name: 'zombie', dist: 4 }] }))
  assert.equal(zombie.kind, 'later')
  assert.match((zombie as { why: string }).why, /lid of my hole but a zombie is 4 blocks away/)
  const beside = giftStep(sit({ shelter: 'pit', drops: [drop({ pos: { x: 3.5, y: 63, z: 0.5 } })] }))
  assert.equal(beside.kind, 'later')
  assert.match((beside as { why: string }).why, /sealed in a hole and it landed on the ground 3 blocks from it.*right on top of the hole/)
})

test('gift step: walled in, open the wall on the side of the toss', () => {
  const out = drop({ id: 4, pos: { x: 2.4, y: 60, z: 0.5 } })
  assert.deepEqual(giftStep(sit({ shelter: 'walls', drops: [out] })), { kind: 'open_wall', side: { dx: 1, dz: 0 }, ids: [4] })
  assert.equal(giftStep(sit({ shelter: 'walls', drops: [out], threats: [{ name: 'skeleton', dist: 6 }] })).kind, 'later')
  const far = giftStep(sit({ shelter: 'walls', drops: [drop({ pos: { x: 5.5, y: 60, z: 0.5 } })] }))
  assert.match((far as { why: string }).why, /walled in and it landed 5 blocks away/)
  const pillar = giftStep(sit({ shelter: 'pillar', me: { x: 0.5, y: 64, z: 0.5 }, drops: [drop({ pos: { x: 1.5, y: 60, z: 0.5 } })] }))
  assert.match((pillar as { why: string }).why, /pillar.*4 blocks below me/)
})

test('gift: texts and eating', () => {
  assert.equal(itemsText({ bread: 5 }), '5 bread')
  assert.equal(itemsText({ bread: 5, cooked_beef: 2 }), '5 bread and 2 cooked beef')
  assert.equal(itemsText({ a: 1, b: 1, c: 1, d: 1, e: 1 }), '1 a, 1 b, 1 c and 2 more kinds')
  assert.equal(thanksText({ bread: 5 }), 'got 5 bread, thanks')
  assert.deepEqual(countsOf([{ item: 'bread', count: 3 }, { item: 'bread', count: 2 }, { item: null, count: 1 }]), { bread: 5, item: 1 })
  assert.equal(eatGiftNow({ food: 11, health: 7, hasFood: true }), true)
  assert.equal(eatGiftNow({ food: 17, health: 10, hasFood: true }), true)
  assert.equal(eatGiftNow({ food: 19, health: 20, hasFood: true }), false)
  assert.equal(eatGiftNow({ food: 2, health: 3, hasFood: false }), false)
})

test('gift book: tosses, pickups, one thanks after the tosses stop', () => {
  const b = newGiftBook()
  noteToss(b, 1, 'pe4ka', 0)
  noteToss(b, 2, 'pe4ka', 500)
  assert.equal(giftOwner(b, 1), 'pe4ka')
  assert.equal(noteCollected(b, 9, 'dirt', 1, 600), false, 'not a gift')
  assert.equal(noteCollected(b, 1, 'bread', 3, 2500), true)
  assert.equal(noteCollected(b, 2, 'bread', 2, 3000), true)
  assert.deepEqual(dueThanks(b, 3500), [])
  assert.deepEqual(dueThanks(b, 4600), [{ owner: 'pe4ka', counts: { bread: 5 }, text: 'got 5 bread, thanks' }])
  assert.deepEqual(dueThanks(b, 9000), [])
  assert.equal(shouldSay(b, 'x', 0), true)
  assert.equal(shouldSay(b, 'x', 30_000), false)
  assert.equal(shouldSay(b, 'x', 61_000), true)
  noteToss(b, 5, 'pe4ka', 0)
  pruneGifts(b, GIFT_TTL_MS + 1)
  assert.equal(giftOwner(b, 5), null)
})
