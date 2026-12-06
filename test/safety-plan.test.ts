// The safety planner (src/skills/safetyPlan.ts). The deaths of 2026-11-29 as general cases:
// respawning at spawn at night with nothing and walking 300 blocks home, skeletons with no shield
// while hiding in cover with a zombie on it, turning its back on zombies, a creeper during
// climb_out, drowning while getting air, sitting on a frozen lake failing to bunker. Most tests
// generate many situations (mob mixes, distances, health, gear, time) from a seeded random source
// and check properties of the pick rather than one fixture each.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  safetyPlan, safetySettings, deathChance, swellChance, exitPoint, toDawnS, runRoom, SAFETY_DEFAULTS, SafetySchema,
  threatens, alreadyDone, noteSafetyRun, encloseOrder, ineffectiveOptions, newSafetyProgress, threatNames,
  type SafetySituation, type SafetyThreat, type SafetyProgress
} from '../src/skills/safetyPlan.ts'
import { safetyScore } from '../src/adapters/minecraft-java/behaviors/safety.ts'
import { TOGGLES } from '../src/core/toggles.ts'

const fist = { name: null, damage: 1, cooldownMs: 250 }
const wood = { name: 'wooden_sword', damage: 4, cooldownMs: 625 }
const stone = { name: 'stone_sword', damage: 5, cooldownMs: 625 }
const iron = { name: 'iron_sword', damage: 6, cooldownMs: 625 }
const diamond = { name: 'diamond_sword', damage: 7, cooldownMs: 625 }
const WEAPONS = [fist, wood, stone, iron, diamond]
const bare = { points: 0, toughness: 0 }
const ironSet = { points: 15, toughness: 0 }

const sit = (o: Partial<SafetySituation> = {}): SafetySituation => ({
  health: 20, food: 20, defence: bare, weapon: stone, hasFood: true, blocks: 0, night: false, home: null, threats: [],
  canDig: true, canPlace: true, diggable: true, ...o
})
const night = { night: true, toDawnS: 400 }

/** A small seeded random source (mulberry32), so failures repeat. */
function rng (seed: number) {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}
const pick = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
const between = (r: () => number, a: number, b: number) => a + r() * (b - a)
const MOBS = ['zombie', 'husk', 'zombie_villager', 'skeleton', 'stray', 'spider', 'creeper', 'pillager', 'witch', 'phantom', 'vindicator', 'drowned', 'enderman']

function randomSituation (r: () => number): SafetySituation {
  const threats: SafetyThreat[] = Array.from({ length: Math.floor(r() * 5) }, () => ({ name: pick(r, MOBS), dist: between(r, 1, 26), los: r() > 0.3, baby: r() > 0.9, reachable: r() > 0.15 }))
  return sit({
    health: Math.ceil(between(r, 1, 20)), food: Math.floor(between(r, 0, 20)), weapon: pick(r, WEAPONS), defence: r() > 0.6 ? ironSet : bare,
    hasFood: r() > 0.4, blocks: pick(r, [0, 0, 3, 16]), night: r() > 0.5, toDawnS: between(r, 30, 500), threats,
    home: r() > 0.3 ? { dist: between(r, 0, 400), throughThreats: r() > 0.8 } : null, bed: r() > 0.8 ? { dist: between(r, 2, 30) } : null,
    roofed: r() > 0.8, onIce: r() > 0.9, inWater: r() > 0.9, diggable: r() > 0.3, protectedHere: r() > 0.85, exitDist: r() > 0.5 ? between(r, 5, 80) : null,
    landDist: r() > 0.5 ? between(r, 5, 40) : null, canDig: r() > 0.2, canPlace: r() > 0.2, escorting: r() > 0.9, homeBlocked: r() > 0.9, shelterFails: Math.floor(r() * 5)
  })
}

test('generated: the pick is always possible in the situation', () => {
  const r = rng(1)
  for (let i = 0; i < 3000; i++) {
    const s = randomSituation(r)
    const d = safetyPlan(s)
    const ctx = JSON.stringify({ i, option: d.option, why: d.why, s })
    if (d.urgent) continue
    const close = s.threats.filter(t => t.dist <= 12 && t.reachable !== false)
    if (d.option === 'flee') assert.ok(!close.some(t => ['phantom', 'vindicator'].includes(t.name) || (t.baby && ['zombie', 'husk', 'zombie_villager', 'drowned', 'spider'].includes(t.name))), ctx)
    if (d.option === 'cover') assert.ok(s.threats.some(t => ['skeleton', 'stray', 'pillager', 'witch'].includes(t.name) && t.los !== false), ctx)
    if (d.option === 'go_home') assert.ok(s.home && !s.homeBlocked && !s.atHome, ctx)
    if (d.option === 'sleep') assert.ok(s.night && s.bed && !s.threats.some(t => t.dist <= 8), ctx)
    if (d.option === 'eat') assert.ok(s.hasFood && s.food < 20, ctx)
    if (d.option === 'shelter') {
      assert.ok(s.canDig || s.canPlace, ctx)
      assert.ok((s.shelterFails ?? 0) < SAFETY_DEFAULTS.maxShelterTries, ctx)
      if (s.protectedHere) assert.ok(d.params.exit && s.exitDist != null && s.exitDist <= SAFETY_DEFAULTS.maxExitWalk, ctx)
      if ((s.onIce || s.inWater) && d.params.method === 'dig') assert.ok(d.params.land, ctx)
      if (d.params.method === 'enclose') assert.ok(s.canDig, 'never walls itself in without a way to dig out: ' + ctx)
    }
    if (d.option === 'none') assert.ok(d.gain < SAFETY_DEFAULTS.minGain, ctx)
    // one definition of reach: fighting, running and cover only for a mob that can hurt it now
    if (d.option === 'fight' || d.option === 'flee') assert.ok(s.threats.some(t => !t.lit && threatens(t, s)), ctx)
    if (d.option === 'cover') assert.ok(s.threats.some(t => ['skeleton', 'stray', 'pillager', 'witch'].includes(t.name) && threatens(t, s)), ctx)
    assert.ok(Number.isFinite(d.gain), ctx)
  }
})

test('generated: a lit creeper in blast range comes first, then drowning, whatever else is going on', () => {
  const r = rng(2)
  for (let i = 0; i < 500; i++) {
    const s = randomSituation(r)
    const dist = between(r, 0.5, 5.9)
    const d = safetyPlan({ ...s, drowning: r() > 0.5, threats: [...s.threats, { name: 'creeper', dist, lit: true, litMs: between(r, 0, 1400) }] })
    assert.equal(d.option, 'creeper')
    assert.equal(d.urgent, true)
    assert.ok(['evade', 'shield'].includes(d.params.mode as string))
    const w = safetyPlan({ ...s, drowning: true })
    assert.equal(w.option, 'air')
  }
  assert.notEqual(safetyPlan(sit({ threats: [{ name: 'creeper', dist: 6.5, lit: true }] })).option, 'creeper', 'out of the blast already')
  assert.equal(safetyPlan(sit({ defence: { ...bare, shield: true }, food: 4, threats: [{ name: 'creeper', dist: 1.5, lit: true, litMs: 1300 }] })).params.mode, 'shield', 'too close to outrun: shield')
})

test('respawned at night with nothing: never a long walk home in the dark; digs in (out of spawn protection first); walks a short way home', () => {
  const r = rng(3)
  for (let i = 0; i < 300; i++) {
    const far = between(r, 150, 400)
    const s = sit({ ...night, weapon: fist, hasFood: false, food: 20, home: { dist: far }, protectedHere: r() > 0.5, exitDist: between(r, 10, 50) })
    const d = safetyPlan(s)
    assert.equal(d.option, 'shelter', `${Math.round(far)} blocks: ${d.why}`)
    if (s.protectedHere) assert.equal(d.params.exit, true)
    assert.equal(d.params.untilDay, true)
    const near = safetyPlan({ ...s, protectedHere: false, home: { dist: between(r, 2 + 8, 25) } })
    assert.equal(near.option, 'go_home', near.why)
  }
  // in spawn protection with no way out close: shelter is refused and says why
  const stuck = safetyPlan(sit({ ...night, weapon: fist, hasFood: false, home: { dist: 330 }, protectedHere: true, exitDist: null }))
  assert.match(stuck.refused.find(x => x.option === 'shelter')!.why, /protected/)
  // gear makes a longer night walk worth it
  const mid = { ...night, home: { dist: 70 } }
  assert.equal(safetyPlan(sit({ ...mid, weapon: fist, hasFood: false })).option, 'shelter')
  assert.equal(safetyPlan(sit({ ...mid, weapon: diamond, defence: ironSet })).option, 'go_home')
})

test('walking home at night does not flip to digging in at the edge: the running option sticks', () => {
  let flips = 0
  for (let dist = 20; dist <= 120; dist += 1) {
    const a = safetyPlan(sit({ ...night, weapon: wood, home: { dist }, current: 'go_home' })).option
    const b = safetyPlan(sit({ ...night, weapon: wood, home: { dist: dist - 1 }, current: 'go_home' })).option
    if (a !== b) flips++
  }
  assert.ok(flips <= 1, `${flips} flips walking in`)
})

test('frozen lake or water at night: gets to land first to dig in, or walls itself in where it is with blocks', () => {
  const r = rng(4)
  for (let i = 0; i < 200; i++) {
    const land = between(r, 3, 40)
    const ice = safetyPlan(sit({ ...night, onIce: r() > 0.5, inWater: false, diggable: false, landDist: land, blocks: 0 }))
    if (ice.option === 'shelter') { assert.equal(ice.params.land, true); assert.equal(ice.params.method, 'dig') }
    const s = sit({ ...night, onIce: true, diggable: false, landDist: land, blocks: 16, encloseBlocks: 9 })
    const walled = safetyPlan(s)
    assert.equal(walled.option, 'shelter')
    assert.equal(walled.params.method, 'enclose', 'blocks on it: no walk across the ice')
  }
  const lost = safetyPlan(sit({ ...night, onIce: true, diggable: false, landDist: null, blocks: 0 }))
  assert.match(lost.refused.find(x => x.option === 'shelter')!.why, /ice/)
})

test('a shelter way that failed tonight is not picked again while another is left; a wall with nothing to build against is never picked', () => {
  // live: Pax tried to wall itself in six times in an hour, "walled in 0 of 5, 5 open" twice at one spot
  const r = rng(41)
  const METHODS = ['dig', 'enclose', 'pillar'] as const
  for (let i = 0; i < 600; i++) {
    const threats: SafetyThreat[] = r() > 0.4 ? [{ name: pick(r, ['zombie', 'husk', 'spider']), dist: between(r, 4, 20) }] : []
    const failed = METHODS.filter(() => r() > 0.6)
    const stuck = r() > 0.6 ? 1 + Math.floor(r() * 4) : 0
    const s = sit({
      ...night, threats, blocks: pick(r, [0, 9, 16, 32]), encloseBlocks: 1 + Math.floor(r() * 9), encloseStuck: stuck, diggable: r() > 0.5, roofed: r() > 0.8,
      digSpot: r() > 0.7 ? between(r, 2, 8) : null, headroom: 4, shelterFailed: failed, shelterFails: failed.length
    })
    const d = safetyPlan(s)
    const ctx = JSON.stringify({ failed, stuck, blocks: s.blocks, need: s.encloseBlocks, diggable: s.diggable, digSpot: s.digSpot, threats: threats.length })
    if (d.option !== 'shelter') continue
    assert.ok(!failed.includes(d.params.method as never), 'picked a way that failed tonight: ' + ctx)
    if (stuck) assert.notEqual(d.params.method, 'enclose', 'walls in with a side that has nothing to build against: ' + ctx)
  }
  // the incident: enclose failed, the ground can be dug: it digs in instead
  const after = safetyPlan(sit({ ...night, blocks: 32, encloseBlocks: 5, diggable: true, shelterFailed: ['enclose'], shelterFails: 2 }))
  assert.equal(after.option, 'shelter')
  assert.equal(after.params.method, 'dig')
  const none = safetyPlan(sit({ ...night, blocks: 32, encloseBlocks: 5, diggable: false, shelterFailed: ['enclose'], shelterFails: 1 }))
  assert.match(none.refused.find(x => x.option === 'shelter')!.why, /enclose failed tonight/)
})

test('encloseOrder: every cell has a face or an earlier cell next to it; cells nothing reaches are stuck', () => {
  const r = rng(42)
  const k = (c: { x: number, y: number, z: number }) => `${c.x},${c.y},${c.z}`
  for (let i = 0; i < 400; i++) {
    // the 9 cells around a bot at 0 0 0, some open; the rest of a 5x5x5 box solid at random
    const open = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0]]
      .filter(() => r() > 0.3).map(([x, y, z]) => ({ x: x!, y: y!, z: z! }))
    const openKeys = new Set(open.map(k))
    const solid = new Set<string>()
    for (let x = -2; x <= 2; x++) for (let y = -1; y <= 3; y++) for (let z = -2; z <= 2; z++) {
      const c = { x, y, z }
      if (openKeys.has(k(c)) || (x === 0 && z === 0 && (y === 0 || y === 1))) continue
      if (r() > 0.6) solid.add(k(c))
    }
    const face = (c: { x: number, y: number, z: number }) => solid.has(k(c))
    const { order, stuck } = encloseOrder(open, face)
    assert.equal(order.length + stuck.length, open.length)
    const done = new Set<string>()
    for (const c of order) {
      const n = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map(([dx, dy, dz]) => ({ x: c.x + dx!, y: c.y + dy!, z: c.z + dz! }))
      assert.ok(n.some(m => face(m) || done.has(k(m))), `cell ${k(c)} placed with nothing to place against`)
      done.add(k(c))
    }
    for (const c of stuck) {
      const n = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].map(([dx, dy, dz]) => ({ x: c.x + dx!, y: c.y + dy!, z: c.z + dz! }))
      assert.ok(!n.some(m => face(m) || done.has(k(m))), `cell ${k(c)} stuck though it touches something`)
    }
  }
  // a side over a drop with only the head-height side above it touching a wall: placed after that one
  const side = { x: 1, y: 0, z: 0 }
  const head = { x: 1, y: 1, z: 0 }
  const o = encloseOrder([side, head], c => c.x === 2 && c.y === 1 && c.z === 0)
  assert.deepEqual(o.order, [head, side])
  assert.deepEqual(encloseOrder([side], () => false).stuck, [side])
})

test('slow melee mobs in reach with a weapon: fight, do not turn your back (any health above a hit, 1-2 mobs)', () => {
  const r = rng(5)
  for (let i = 0; i < 400; i++) {
    const n = 1 + Math.floor(r() * 2)
    const health = Math.ceil(between(r, 5, 20))
    const threats = Array.from({ length: n }, (_, k) => ({ name: pick(r, ['zombie', 'husk', 'zombie_villager']), dist: 1.2 + k }))
    const s = sit({ health, weapon: pick(r, [stone, iron, diamond]), food: Math.floor(between(r, 0, 20)), hasFood: false, threats, canDig: false, canPlace: false })
    const d = safetyPlan(s)
    assert.equal(d.option, 'fight', `${n} at ${health}: ${d.why}`)
  }
})

test('skeleton without a shield: no hiding in cover with a zombie on it; cover by day when it burns; dig in when hurt at night', () => {
  const r = rng(6)
  for (let i = 0; i < 300; i++) {
    const health = Math.ceil(between(r, 6, 20))
    const zombieOn = safetyPlan(sit({ health, threats: [{ name: 'skeleton', dist: between(r, 8, 15) }, { name: 'zombie', dist: 1.5 }], coverDist: 4 }))
    assert.notEqual(zombieOn.option, 'cover', zombieOn.why)
  }
  assert.equal(safetyPlan(sit({ threats: [{ name: 'skeleton', dist: 12 }], coverDist: 4 })).option, 'cover')
  const hurt = safetyPlan(sit({ ...night, health: 8, threats: [{ name: 'skeleton', dist: 10 }] }))
  assert.ok(['shelter', 'cover'].includes(hurt.option), hurt.why)
  assert.notEqual(safetyPlan(sit({ threats: [{ name: 'skeleton', dist: 12, los: false }] })).option, 'cover', 'no line of sight: nothing to hide from')
})

test('shooters: a bow shoots from range, a raised shield stops arrows on the way in, a ghast needs a bow', () => {
  const bow = { damage: 6, cooldownMs: 1200 }
  const fightOf = (o: Partial<SafetySituation>) => safetyPlan(sit(o)).scores.find(x => x.option === 'fight')
  const r = rng(12)
  for (let i = 0; i < 200; i++) {
    const threats = Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({ name: pick(r, ['skeleton', 'stray', 'pillager']), dist: between(r, 6, 16) }))
    const plain = fightOf({ threats })!
    const shot = fightOf({ threats, bow })!
    assert.ok(shot.damage <= plain.damage, `a bow never makes the fight worse: ${shot.damage} vs ${plain.damage}`)
    const shield = fightOf({ threats, defence: { ...bare, shield: true } })!
    assert.ok(shield.damage < plain.damage, `a shield helps: ${shield.damage} vs ${plain.damage}`)
  }
  assert.equal(fightOf({ threats: [{ name: 'skeleton', dist: 16 }], bow })!.params.bow, true, 'far off: shoot it')
  assert.equal(fightOf({ threats: [{ name: 'skeleton', dist: 3 }], bow })!.params.bow, undefined, 'too close to draw')
  const ghast = safetyPlan(sit({ threats: [{ name: 'ghast', dist: 14 }] }))
  assert.match(ghast.refused.find(x => x.option === 'fight')!.why, /ghast/)
  assert.ok(fightOf({ threats: [{ name: 'ghast', dist: 14 }], bow }), 'with a bow it can fight a ghast')
})

test('cover: the quickest of a cover spot, a wall here and digging in; backing off without any', () => {
  const sk = [{ name: 'skeleton', dist: 10 }, { name: 'skeleton', dist: 12 }, { name: 'skeleton', dist: 14 }]
  const how = (o: Partial<SafetySituation>) => safetyPlan(sit({ threats: sk, ...o })).scores.find(x => x.option === 'cover')!.params.how
  assert.equal(how({ coverDist: 3, wallS: 2, digInS: 2 }), 'spot')
  assert.equal(how({ coverDist: 15, wallS: 0.9, digInS: 2 }), 'wall', 'Pax, 25 Nov 2026: a 2-block wall beats cover 15 blocks off')
  assert.equal(how({ coverDist: 15, wallS: null, digInS: 0.8 }), 'dig')
  assert.equal(how({ coverDist: null, wallS: null, digInS: null }), 'away')
  // Pax, 23 Nov 2026: stone sword, no armour, food 12, 3 skeletons: never stand and trade shots
  const pax = safetyPlan(sit({ food: 12, threats: sk, coverDist: 8, wallS: null, digInS: 1.2 }))
  assert.notEqual(pax.option, 'fight', pax.why)
  // 3 pillagers on snowy ground with a 2-block wall possible: hide, not run
  const pillagers = safetyPlan(sit({ health: 14, threats: sk.map(t => ({ ...t, name: 'pillager' })), coverDist: 7, wallS: 0.9, digInS: null, allow: { shelter: false } }))
  assert.equal(pillagers.option, 'cover', pillagers.why)
  assert.equal(pillagers.params.how, 'wall')
})

test('mobs that outrun the bot: never run from them', () => {
  for (const name of ['vindicator', 'phantom', 'ravager']) {
    for (const health of [4, 10, 20]) {
      const d = safetyPlan(sit({ health, threats: [{ name, dist: 3 }] }))
      assert.notEqual(d.option, 'flee', `${name} at ${health}`)
      assert.ok(d.refused.some(x => x.option === 'flee' && /catch/.test(x.why)))
    }
  }
})

test('phantoms at night with no weapon: dig in instead of punching the sky', () => {
  assert.equal(safetyPlan(sit({ ...night, weapon: fist, threats: [{ name: 'phantom', dist: 6 }] })).option, 'shelter')
})

test('a crowd: pillar up or shelter rather than fight four zombies at 12 health; a pillar never against archers or spiders', () => {
  const crowd = [1.5, 2, 3, 3.5].map(dist => ({ name: 'zombie', dist }))
  const d = safetyPlan(sit({ health: 12, blocks: 10, threats: crowd }))
  assert.ok(['shelter', 'flee'].includes(d.option), d.why)
  const archers = safetyPlan(sit({ health: 12, blocks: 10, canDig: false, threats: [...crowd, { name: 'skeleton', dist: 10 }] }))
  assert.notEqual(archers.params.method, 'pillar')
  const spider = safetyPlan(sit({ health: 12, blocks: 10, canDig: false, threats: [{ name: 'spider', dist: 2 }, ...crowd] }))
  assert.notEqual(spider.params.method, 'pillar')
})

test('bodyguard: stays with its player at night and fights a crowd at full health', () => {
  const escort = safetyPlan(sit({ ...night, escorting: true, home: { dist: 140 } }))
  assert.equal(escort.option, 'none', escort.why)
  const crowd = safetyPlan(sit({ escorting: true, threats: [1.5, 2, 3].map(dist => ({ name: 'zombie', dist })) }))
  assert.equal(crowd.option, 'fight', crowd.why)
})

test('calm: carry on by day; rest when badly hurt; stay sealed in (above the work behaviours) or under a roof at night; sleep with a bed close', () => {
  assert.equal(safetyPlan(sit()).option, 'none')
  assert.equal(safetyPlan(sit({ health: 3 })).option, 'hold')
  // sealed in at night: holding is a real option with a real score, so the work behaviours don't
  // walk it out (carrying on means leaving); zombies outside don't change that
  const sealed = safetyPlan(sit({ ...night, sealed: true }))
  assert.equal(sealed.option, 'hold', sealed.why)
  assert.ok(safetyScore(sealed) > 50, `${safetyScore(sealed)}`)
  assert.equal(safetyPlan(sit({ ...night, sealed: true, threats: [{ name: 'zombie', dist: 3 }, { name: 'skeleton', dist: 9 }] })).option, 'hold')
  // by day the hole is left as usual
  assert.equal(safetyPlan(sit({ sealed: true })).option, 'none')
  assert.equal(safetyPlan(sit({ ...night, roofed: true })).option, 'hold')
  assert.equal(safetyPlan(sit({ ...night, bed: { dist: 10 }, home: { dist: 10 } })).option, 'sleep')
  assert.equal(safetyPlan(sit({ ...night, bed: { dist: 10 }, threats: [{ name: 'zombie', dist: 6 }] })).refused.find(x => x.option === 'sleep')?.why, 'a zombie within 8 blocks')
})

test('eat first: hungry with the mob still far off; not with one in reach', () => {
  const far = safetyPlan(sit({ food: 4, health: 10, threats: [{ name: 'zombie', dist: 14 }] }))
  const eat = far.scores.find(x => x.option === 'eat')!
  assert.ok(eat, far.why)
  assert.ok(eat.loss <= Math.min(...far.scores.filter(x => x.option !== 'eat').map(x => x.loss)) + 0.5, far.why)
  const close = safetyPlan(sit({ food: 4, health: 10, threats: [{ name: 'zombie', dist: 1.5 }] }))
  assert.notEqual(close.option, 'eat', close.why)
})

test('more health never makes fighting the same mobs worse', () => {
  const r = rng(7)
  for (let i = 0; i < 300; i++) {
    const threats = Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({ name: pick(r, MOBS.filter(m => m !== 'creeper')), dist: between(r, 1, 10) }))
    const weapon = pick(r, WEAPONS)
    const loss = (health: number) => safetyPlan(sit({ health, threats, weapon })).scores.find(x => x.option === 'fight')?.loss
    const lo = loss(6)
    const hi = loss(18)
    if (lo !== undefined && hi !== undefined) assert.ok(hi <= lo + 1e-9)
  }
})

test('creepers walking up: the blast risk of hitting grows with the hits it takes', () => {
  assert.ok(swellChance(3) < swellChance(5))
  assert.ok(swellChance(20) <= 0.9)
})

test('cornered (a walled yard): running costs what the mobs land once the room runs out, so it digs in or fights instead', () => {
  const zombies: SafetyThreat[] = [{ name: 'zombie', dist: 12 }, { name: 'zombie', dist: 14 }, { name: 'zombie', dist: 15 }]
  const open = safetyPlan(sit({ health: 7, weapon: fist, threats: zombies, runRoom: 24 }))
  const yard = safetyPlan(sit({ health: 7, weapon: fist, threats: zombies, runRoom: 6 }))
  const fleeCost = (d: ReturnType<typeof safetyPlan>) => d.scores.find(x => x.option === 'flee')?.loss ?? Infinity
  assert.ok(fleeCost(yard) > fleeCost(open), `${fleeCost(yard)} vs ${fleeCost(open)}`)
  assert.notEqual(yard.option, 'flee', yard.why)
})

test('runRoom: the longest straight run away on open ground, stopped by walls, water and drops', () => {
  // flat ground at y 64 (stand at 65), a wall at x = 6 across the way
  const wallAt = (wx: number) => (x: number, y: number, _z: number) => y <= 64 ? 'solid' as const : x === wx && y <= 67 ? 'solid' as const : 'free' as const
  assert.equal(runRoom({ x: 0.5, y: 65, z: 0.5 }, { x: 1, z: 0 }, (x, y) => y <= 64 ? 'solid' : 'free'), 24)
  // the wall blocks straight on, but running along it (90 degrees off) is open
  assert.equal(runRoom({ x: 0.5, y: 65, z: 0.5 }, { x: 1, z: 0 }, wallAt(6)), 24)
  // a box: walls all round at 5
  const box = (x: number, y: number, z: number) => y <= 64 ? 'solid' as const : (Math.abs(x) >= 5 || Math.abs(z) >= 5) && y <= 67 ? 'solid' as const : 'free' as const
  assert.ok(runRoom({ x: 0.5, y: 65, z: 0.5 }, { x: 1, z: 0 }, box) <= 6)
  // a small island: water all round from 3 out
  assert.ok(runRoom({ x: 0.5, y: 65, z: 0.5 }, { x: 1, z: 0 }, (x, y, z) => y === 64 && (Math.abs(x) >= 3 || Math.abs(z) >= 3) ? 'liquid' : y <= 64 ? 'solid' : 'free') <= 3)
})

test('numbers: death chance, dawn, exit from protection', () => {
  assert.equal(deathChance(0, 10), 0)
  assert.ok(deathChance(10, 20) < 0.05)
  assert.ok(deathChance(10, 10) > 0.45 && deathChance(10, 10) < 0.55)
  assert.ok(deathChance(20, 5) > 0.95)
  assert.equal(toDawnS(6000), 0)
  assert.equal(toDawnS(13_460), 500)
  const prot = (p: { x: number, z: number }) => Math.hypot(p.x, p.z) < 20
  const e = exitPoint({ x: 0, z: 0 }, { x: 0, z: 300 }, prot, { maxDist: 56, margin: 6 })!
  assert.ok(e.z > 20 && Math.abs(e.x) < 3, 'out towards home')
  assert.equal(exitPoint({ x: 0, z: 0 }, null, () => true, { maxDist: 56, margin: 6 }), null)
})

test('behaviour score: nothing for carrying on or the reflexes\' hard rules, more for a bigger gain', () => {
  assert.equal(safetyScore({ option: 'none', gain: 0, urgent: false }), 0)
  assert.equal(safetyScore({ option: 'creeper', gain: Infinity, urgent: true }), 0)
  assert.ok(safetyScore({ option: 'shelter', gain: 10, urgent: false }) > safetyScore({ option: 'hold', gain: 2, urgent: false }))
  assert.ok(safetyScore({ option: 'cover', gain: 100, urgent: false }) <= 95)
})

test('settings: defaults, a bad value keeps the default, every key has a toggle, off does nothing', () => {
  assert.deepEqual(safetySettings(undefined), SAFETY_DEFAULTS)
  assert.equal(safetySettings({ minGain: 'x' }).minGain, SAFETY_DEFAULTS.minGain)
  assert.equal(safetySettings({ nightDps: 0.3 }).nightDps, 0.3)
  const keys = TOGGLES.filter(t => t.key.startsWith('safety.')).map(t => t.key.slice(7)).sort()
  assert.deepEqual(keys, Object.keys(SafetySchema.shape).sort())
  for (const t of TOGGLES.filter(t => t.key.startsWith('safety.'))) assert.ok(t.schema.safeParse((SAFETY_DEFAULTS as any)[t.key.slice(7)]).success, t.key)
  assert.equal(safetyPlan(sit({ ...night, home: { dist: 300 } }), { ...SAFETY_DEFAULTS, enabled: false }).option, 'none')
  assert.equal(safetyPlan(sit({ drowning: true }), { ...SAFETY_DEFAULTS, enabled: false }).option, 'air', 'hard rules stay')
})

test('sealed in by day, even where it is dark: carry on (leave the shelter); at night: hold', () => {
  for (const dark of [false, true]) {
    const day = safetyPlan(sit({ sealed: true, roofed: true, dark, health: 20, food: 12, weapon: fist }))
    assert.equal(day.option, 'none', `dark ${dark}: ${day.why}`)
  }
  assert.equal(safetyPlan(sit({ ...night, sealed: true, roofed: true, weapon: fist })).option, 'hold')
})

// A server with the day/night cycle off (production Pax held its shelter 18 hours at a night that
// never ended), and permanent darkness underground: waiting for the morning is not a way out.
const frozenNight = { night: true, toDawnS: 400, frozen: true }

test('frozen night, sealed in with no mobs about: carry on after frozenHoldMinutes (and before it, holding never outranks)', () => {
  for (const sealedS of [0, 60, 599, 600, 3600, 18 * 3600]) {
    const d = safetyPlan(sit({ ...frozenNight, sealed: true, roofed: true, weapon: fist, food: 12, sealedS }))
    assert.equal(d.option, 'none', `${sealedS}s: ${d.why}`)
  }
  const late = safetyPlan(sit({ ...frozenNight, sealed: true, sealedS: 900, threats: [{ name: 'zombie', dist: 20 }] }))
  assert.notEqual(late.option, 'hold', late.why)
  assert.ok(late.refused.some(r => r.option === 'hold' && /no dawn/.test(r.why)), JSON.stringify(late.refused))
  // a zombie at the wall still keeps it in, cap or not
  assert.equal(safetyPlan(sit({ ...frozenNight, sealed: true, sealedS: 900, threats: [{ name: 'zombie', dist: 3 }] })).option, 'hold')
  // before the cap it holds against mobs about
  assert.equal(safetyPlan(sit({ ...frozenNight, sealed: true, sealedS: 60, threats: [{ name: 'zombie', dist: 20 }] })).option, 'hold')
  // the cap is the knob
  const knob = { ...SAFETY_DEFAULTS, frozenHoldMinutes: 30 }
  assert.equal(safetyPlan(sit({ ...frozenNight, sealed: true, sealedS: 900, threats: [{ name: 'zombie', dist: 20 }] }), knob).option, 'hold')
})

test('frozen night, a mob close: still fights, runs or shelters (with untilDay false)', () => {
  const r = rng(7)
  for (let i = 0; i < 200; i++) {
    const w = pick(r, WEAPONS)
    const mob = pick(r, ['zombie', 'husk', 'skeleton', 'spider'])
    const d = safetyPlan(sit({ ...frozenNight, weapon: w, dark: true, health: 8 + Math.floor(r() * 12), threats: [{ name: mob, dist: 2 + r() * 4 }] }))
    assert.ok(['fight', 'flee', 'shelter', 'cover', 'eat'].includes(d.option), `${mob} ${w.name}: ${d.option} ${d.why}`)
    if (d.option === 'shelter') assert.equal(d.params.untilDay, false)
  }
  const s = safetyPlan(sit({ ...frozenNight, dark: true, weapon: fist, health: 6, blocks: 16, threats: [{ name: 'zombie', dist: 10 }, { name: 'zombie', dist: 11 }, { name: 'zombie', dist: 12 }] }))
  const sh = s.scores.find(x => x.option === 'shelter')
  assert.ok(sh, JSON.stringify(s.refused))
  assert.equal(sh.params.untilDay, false)
  assert.doesNotMatch(sh.why, /until morning/)
})

test('frozen night with nothing in reach: no shelter, no sleep; lit ground carries on; dark ground has the day horizon', () => {
  for (const dark of [false, true]) {
    const d = safetyPlan(sit({ ...frozenNight, dark, weapon: fist, bed: { dist: 5 } }))
    assert.equal(d.option, 'none', `dark ${dark}: ${d.why}`)
    assert.ok(d.refused.some(x => x.option === 'shelter' && /no dawn/.test(x.why)), JSON.stringify(d.refused))
    assert.ok(d.refused.some(x => x.option === 'sleep'), JSON.stringify(d.refused))
  }
  // lit ground costs like the day, dark ground like the night, over the day horizon (not until dawn)
  const lit = safetyPlan(sit({ ...frozenNight, weapon: stone }))
  const dark = safetyPlan(sit({ ...frozenNight, dark: true, weapon: stone }))
  const base = (d: ReturnType<typeof safetyPlan>) => d.scores.find(x => x.option === 'none')!.damage
  assert.ok(base(lit) < 1, `${base(lit)}`)
  assert.ok(base(dark) > base(lit) && base(dark) <= SAFETY_DEFAULTS.nightDps * SAFETY_DEFAULTS.horizon * 1.01, `${base(dark)}`)
})

test('an ordinary night is unchanged by the frozen rules', () => {
  const a = safetyPlan(sit({ ...night, sealed: true, sealedS: 3 * 3600 }))
  assert.equal(a.option, 'hold', a.why)
  const b = safetyPlan(sit({ ...night, frozen: false, weapon: fist, home: { dist: 300 } }))
  assert.equal(b.option, 'shelter', b.why)
  assert.equal(b.params.untilDay, true)
})

test('a dark cave by day with nothing in reach: no shelter (the dark stays, there is no morning to wait for)', () => {
  for (const w of WEAPONS) {
    const d = safetyPlan(sit({ dark: true, weapon: w, food: 12 }))
    assert.notEqual(d.option, 'shelter', `${w.name}: ${d.why}`)
    assert.ok(d.refused.some(x => x.option === 'shelter'), JSON.stringify(d.refused))
  }
  // mobs in reach in the cave: sheltering is still on the table
  const d = safetyPlan(sit({ dark: true, weapon: fist, health: 6, threats: [{ name: 'zombie', dist: 8 }, { name: 'zombie', dist: 9 }] }))
  assert.ok(!d.refused.some(x => x.option === 'shelter' && /dark here stays/.test(x.why)), JSON.stringify(d.refused))
})

// ---- the flee loop (production Pax, 30 Nov to 1 Dec 2026): 27 hours in a 2-deep pit by world
// spawn, `flee {distance:20}` 4643 times ("got away from pillager" 2299, "from skeleton" 2035),
// every run a success without a step: a pillager and a skeleton 15 to 25 blocks off up on the
// surface, with no line into the pit.

const pit = { roofed: false, weapon: wood, food: 20, protectedHere: true, exitDist: 100 }
const patrol: SafetyThreat[] = [{ name: 'pillager', dist: 15.5, los: false }, { name: 'skeleton', dist: 18, los: false }, { name: 'pillager', dist: 23, los: false }]

test('reach: a shooter needs a line and its range, a melee mob a way in, nothing gets at a sealed bot', () => {
  assert.equal(threatens({ name: 'pillager', dist: 15, los: false }), false)
  assert.equal(threatens({ name: 'pillager', dist: 15, los: true }), true)
  assert.equal(threatens({ name: 'skeleton', dist: 22, los: true }), false, 'out of its range')
  assert.equal(threatens({ name: 'zombie', dist: 6 }), true)
  assert.equal(threatens({ name: 'zombie', dist: 6, reachable: false }), false)
  assert.equal(threatens({ name: 'zombie', dist: 20 }), false)
  assert.equal(threatens({ name: 'zombie', dist: 2 }, { sealed: true }), false)
  assert.equal(threatens({ name: 'skeleton', dist: 8, los: true }, { sealed: true }), false)
})

test('flee loop: shooters out of sight of the pit, by day and at night, never make it run, fight or take cover', () => {
  const r = rng(7)
  for (let i = 0; i < 400; i++) {
    const threats = patrol.map(t => ({ ...t, dist: between(r, 15, 25) })).slice(0, 1 + Math.floor(r() * 3))
    const isNight = r() > 0.5
    const s = sit({ ...pit, threats, health: Math.ceil(between(r, 6, 20)), night: isNight, toDawnS: isNight ? between(r, 30, 500) : 0, sealed: r() > 0.7, shelterFails: Math.floor(r() * 5) })
    const d = safetyPlan(s)
    const ctx = JSON.stringify({ i, option: d.option, why: d.why, s })
    assert.ok(!['flee', 'fight', 'cover'].includes(d.option), ctx)
    for (const o of ['flee', 'fight', 'cover'] as const) assert.ok(d.refused.some(x => x.option === o && /already done/.test(x.why)), ctx)
  }
  // by day with nothing that can reach it, it carries on (the work behaviours walk it out of the pit)
  const day = safetyPlan(sit({ ...pit, threats: patrol }))
  assert.equal(day.option, 'none', day.why)
  // a walking mob outside a 1-wide shaft has no way in either
  const shaft = safetyPlan(sit({ ...pit, threats: [...patrol, { name: 'zombie', dist: 6, reachable: false }] }))
  assert.equal(shaft.option, 'none', shaft.why)
})

test('already done: an option whose goal holds is never picked', () => {
  assert.match(alreadyDone('flee', sit({ threats: patrol })) ?? '', /nothing/)
  assert.equal(alreadyDone('flee', sit({ threats: [{ name: 'zombie', dist: 5 }] })), null)
  assert.match(alreadyDone('cover', sit({ threats: [{ name: 'zombie', dist: 5 }, { name: 'skeleton', dist: 20, los: true }] })) ?? '', /shooter/)
  assert.equal(alreadyDone('cover', sit({ threats: [{ name: 'skeleton', dist: 12, los: true }] })), null)
  assert.match(alreadyDone('shelter', sit({ sealed: true })) ?? '', /sealed/)
  assert.match(alreadyDone('go_home', sit({ atHome: true, home: { dist: 1 } })) ?? '', /home/)
})

test('ranged_far: a skeleton 22 blocks off with a line but out of range: carry on, no run', () => {
  for (const w of WEAPONS) {
    for (const health of [6, 12, 20]) {
      const d = safetyPlan(sit({ weapon: w, health, threats: [{ name: 'skeleton', dist: 22, los: true }] }))
      // badly hurt it may rest where it is; never a run, a fight or cover from a shot that can't come
      assert.ok(health >= 12 ? d.option === 'none' : ['none', 'hold', 'eat'].includes(d.option), `${w.name} ${health}: ${d.why}`)
    }
  }
})

const run = (option: SafetyProgress['runs'][number]['option'], at: number, o: Partial<SafetyProgress['runs'][number]> = {}) =>
  ({ option, at, pos: { x: 551.5, y: 89, z: 70.5 }, threats: 'pillager,skeleton', health: 20, ...o })

test('no progress: the same option finishing 3 times in a row with nothing changed is passed over for the cooldown', () => {
  const o = SAFETY_DEFAULTS
  let p = newSafetyProgress()
  p = noteSafetyRun(p, run('flee', 0), o)
  p = noteSafetyRun(p, run('flee', 1000), o)
  assert.deepEqual(ineffectiveOptions(p, 1000), [])
  p = noteSafetyRun(p, run('flee', 2000), o)
  assert.deepEqual(ineffectiveOptions(p, 2000), ['flee'])
  assert.deepEqual(ineffectiveOptions(p, 2000 + o.noProgressCooldownS * 1000 - 1), ['flee'])
  assert.deepEqual(ineffectiveOptions(p, 2000 + o.noProgressCooldownS * 1000), [], 'tried again after the cooldown')
  // something changed in between: the spot, the mobs, the health, another option, or too long ago
  const changes = [{ pos: { x: 556, y: 90, z: 70 } }, { threats: 'pillager' }, { health: 14 }]
  for (const c of changes) {
    let q = newSafetyProgress()
    q = noteSafetyRun(q, run('flee', 0), o)
    q = noteSafetyRun(q, run('flee', 1000, c), o)
    q = noteSafetyRun(q, run('flee', 2000), o)
    assert.deepEqual(ineffectiveOptions(q, 2000), [], JSON.stringify(c))
  }
  let q = newSafetyProgress()
  q = noteSafetyRun(q, run('flee', 0), o)
  q = noteSafetyRun(q, run('flee', (o.noProgressWindowS + 1) * 1000), o)
  q = noteSafetyRun(q, run('flee', (o.noProgressWindowS + 2) * 1000), o)
  assert.deepEqual(ineffectiveOptions(q, (o.noProgressWindowS + 2) * 1000), [], 'outside the window')
  // holding still and carrying on are meant to change nothing
  let h = newSafetyProgress()
  for (let i = 0; i < 10; i++) h = noteSafetyRun(h, run('hold', i * 1000), o)
  assert.deepEqual(ineffectiveOptions(h, 10_000), [])
  assert.equal(threatNames([{ name: 'skeleton' }, { name: 'pillager' }, { name: 'pillager' }]), 'pillager,skeleton')
})

test('flee loop: even when the glue sees the shooters (a wrong line of sight), the loop ends within a few runs and it carries on', () => {
  // the planner picks a run from a pillager it thinks can see it; every run changes nothing
  const seen: SafetyThreat[] = [{ name: 'pillager', dist: 15.5, los: true }, { name: 'skeleton', dist: 15.8, los: true }]
  for (const isNight of [false, true]) {
    let p = newSafetyProgress()
    const picks: string[] = []
    let t = 0
    for (let i = 0; i < 30; i++) {
      const d = safetyPlan(sit({ ...pit, threats: seen, night: isNight, toDawnS: isNight ? 400 : 0, shelterFails: 4, ineffective: ineffectiveOptions(p, t) }))
      picks.push(d.option)
      if (d.option === 'none' || d.option === 'hold') break
      p = noteSafetyRun(p, run(d.option, t, { threats: threatNames(seen) }))
      t += 20_000
    }
    const last = picks[picks.length - 1]!
    assert.ok(last === 'none' || last === 'hold', `${isNight ? 'night' : 'day'}: ${picks.join(' ')}`)
    for (const o of new Set(picks)) assert.ok(picks.filter(x => x === o).length <= SAFETY_DEFAULTS.noProgressRepeats, picks.join(' '))
  }
})

test('no progress: found not working again, it is passed over twice as long, up to the cap; a change clears that', () => {
  const o = SAFETY_DEFAULTS
  let p = newSafetyProgress()
  let t = 0
  const lengths: number[] = []
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < o.noProgressRepeats; i++) { p = noteSafetyRun(p, run('cover', t), o); t += 1000 }
    lengths.push(Math.round(((p.until.cover ?? 0) - (t - 1000)) / 1000))
    t = p.until.cover! + 1000
  }
  assert.deepEqual(lengths, [180, 360, 720, 1440, 1800, 1800])
  // it worked once (the spot changed): back to the first cooldown
  p = noteSafetyRun(p, run('cover', t, { pos: { x: 600, y: 70, z: 70 } }), o)
  for (let i = 1; i < o.noProgressRepeats; i++) p = noteSafetyRun(p, run('cover', t + i * 1000, { pos: { x: 600, y: 70, z: 70 } }), o)
  assert.equal(Math.round(((p.until.cover ?? 0) - (t + (o.noProgressRepeats - 1) * 1000)) / 1000), 180)
  // refused while it lasts, with the reason
  const d = safetyPlan(sit({ threats: [{ name: 'zombie', dist: 3 }], ineffective: ['fight', 'flee'] }))
  assert.ok(!['fight', 'flee'].includes(d.option), d.why)
  assert.ok(d.refused.some(x => x.option === 'fight' && /not working/.test(x.why)), JSON.stringify(d.refused))
})
