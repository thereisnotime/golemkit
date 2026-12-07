// The walk home from far away (src/skills/homewardPlan.ts) and the far-home trip rules
// (src/core/trip.ts). Pax respawned at world spawn 3803 blocks from home with no spawn bed there:
// every trip turned back at once for the daylight, and stay_safe picked go_home again and again
// without a step. Most tests draw many situations from a seeded random source.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homewardStep, afterLeg, pointToward, headingTo, segmentDistance, HOMEWARD_DEFAULTS, type HomewardFacts } from '../src/skills/homewardPlan.ts'
import { tripStart, turnBackReason, homeBeyondDay, dayWalkBlocks, TRIP_DEFAULTS, DAYLIGHT_MS, type TripSample } from '../src/core/trip.ts'
import { safetyPlan, type SafetySituation } from '../src/skills/safetyPlan.ts'

function rng (seed: number) {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}
const between = (r: () => number, a: number, b: number) => a + (b - a) * r()
const S = HOMEWARD_DEFAULTS
const facts = (o: Partial<HomewardFacts> = {}): HomewardFacts => ({ pos: { x: 575, z: 43 }, home: { x: -3141, z: 861 }, daylightMs: 600_000, ...o })
const dist = (a: { x: number, z: number }, b: { x: number, z: number }) => Math.hypot(a.x - b.x, a.z - b.z)

test('Pax at world spawn, 3803 blocks out: a leg towards home by day, cover at night, never nothing', () => {
  const day = homewardStep(facts())
  assert.equal(day.do, 'leg', day.why)
  if (day.do !== 'leg') return
  assert.equal(day.blocks, S.maxLeg)
  const f = facts()
  assert.ok(dist(day.target, f.home!) < dist(f.pos, f.home!) - S.maxLeg * 0.9, 'the leg ends closer to home')
  assert.equal(homewardStep(facts({ daylightMs: 0 })).do, 'shelter')
  assert.equal(homewardStep(facts({ daylightMs: 0, sealed: true })).do, 'wait')
})

test('random far homes: every day leg gets closer and fits the daylight before dusk; night is cover, then the morning', () => {
  const r = rng(11)
  for (let i = 0; i < 500; i++) {
    const a = between(r, 0, 2 * Math.PI)
    const d = between(r, 600, 8000)
    const pos = { x: between(r, -5000, 5000), z: between(r, -5000, 5000) }
    const home = { x: pos.x + Math.cos(a) * d, z: pos.z + Math.sin(a) * d }
    const light = r() < 0.25 ? 0 : between(r, 0, DAYLIGHT_MS)
    const s = homewardStep({ pos, home, daylightMs: light })
    if (light === 0) { assert.equal(s.do, 'shelter'); continue }
    const walkable = S.speed * (light / 1000 - S.duskS)
    if (walkable < S.minLeg) { assert.equal(s.do, 'wait', s.why); continue }
    assert.equal(s.do, 'leg', s.why)
    if (s.do !== 'leg') continue
    assert.ok(s.blocks <= walkable + 1 && s.blocks <= S.maxLeg, `${s.blocks} blocks with ${Math.round(walkable)} walkable`)
    assert.ok(dist(s.target, home) < d - s.blocks * 0.9, 'closer to home')
    assert.ok(s.minutes >= 1 && s.minutes <= 30)
  }
})

test('the whole way: legs by day and nights under cover add up to getting home in a few days', () => {
  const r = rng(5)
  for (let run = 0; run < 50; run++) {
    let pos = { x: 0, z: 0 }
    const a = between(r, 0, 2 * Math.PI)
    const home = { x: Math.cos(a) * between(r, 2000, 6000), z: Math.sin(a) * between(r, 2000, 6000) }
    let going = false
    let days = 0
    let arrived = false
    for (let t = 0; t < 200 && !arrived; t++) {
      // each step: the day is cut into legs; a step at night is one night
      let light = DAYLIGHT_MS
      while (light > 0) {
        const s = homewardStep({ pos, home, daylightMs: light, going })
        if (s.do === 'arrive') { arrived = true; break }
        if (s.do !== 'leg') break
        going = true
        // walks the leg at the planned speed, a little short now and then
        const done = s.blocks * between(r, 0.7, 1)
        const h = s.heading * Math.PI / 180
        pos = { x: pos.x + Math.cos(h) * done, z: pos.z + Math.sin(h) * done }
        light -= done / S.speed * 1000
      }
      if (arrived) break
      assert.equal(homewardStep({ pos, home, daylightMs: 0, going }).do, 'shelter', 'night: under cover wherever it is')
      days++
    }
    assert.ok(arrived, `home after ${days} days`)
    assert.ok(days <= Math.ceil(dist({ x: 0, z: 0 }, home) / (S.speed * 400)) + 2, `${days} days for ${Math.round(dist({ x: 0, z: 0 }, home))} blocks`)
  }
})

test('close homes are not its business; on the way it keeps going to the last stretch, which is go_home', () => {
  assert.equal(homewardStep(facts({ pos: { x: 0, z: 0 }, home: { x: 300, z: 0 } })).do, 'none')
  assert.equal(homewardStep(facts({ pos: { x: 0, z: 0 }, home: { x: 200, z: 0 }, going: true })).do, 'arrive', 'within one leg before dusk')
  assert.equal(homewardStep(facts({ pos: { x: 0, z: 0 }, home: { x: 30, z: 0 }, going: true })).do, 'arrive')
  assert.equal(homewardStep(facts({ pos: { x: 0, z: 0 }, home: { x: 30, z: 0 } })).do, 'none')
  assert.equal(homewardStep(facts({ home: null })).do, 'none')
  assert.equal(homewardStep(facts({ busy: 'on a trip' })).do, 'none')
})

test('dusk: too little daylight for a leg, it waits for the night; no day and night: it walks on', () => {
  assert.equal(homewardStep(facts({ daylightMs: (S.duskS + 5) * 1000 })).do, 'wait')
  assert.equal(homewardStep(facts({ daylightMs: null })).do, 'leg')
  assert.equal(homewardStep(facts({ daylightMs: 0, shelterFails: S.shelterTries })).do, 'wait', 'out of shelter tries: waits for the morning')
})

test('blocked legs: detours either side, then it stands back', () => {
  const seen = new Set<number>()
  for (let b = 0; b < S.maxBlocked; b++) {
    const s = homewardStep(facts({ blockedLegs: b }))
    assert.equal(s.do, 'leg')
    if (s.do === 'leg') seen.add(s.detour)
  }
  assert.ok(seen.size >= 3, 'several ways round')
  assert.equal(homewardStep(facts({ blockedLegs: S.maxBlocked })).do, 'wait')
  assert.equal(afterLeg(2, 3), 3)
  assert.equal(afterLeg(2, 200), 0)
  const p = pointToward({ x: 0, z: 0 }, headingTo({ x: 0, z: 0 }, { x: 0, z: 100 }), 50)
  assert.deepEqual(p, { x: 0, z: 50 })
})

const sample = (o: Partial<TripSample> = {}): TripSample => ({ bar: 20, carried: 0, items: 0, distanceHome: 200, daylightMs: 600_000, ...o })

test('trips that set out more than a day\'s walk from home do not turn back for the dark', () => {
  const T = TRIP_DEFAULTS
  // Pax: "650 s of daylight left and 1268 s of walking home (3803 blocks)"
  const start = tripStart(sample({ distanceHome: 3803, daylightMs: 650_000 }), false, 40)
  assert.equal(start.farHome, true)
  assert.equal(turnBackReason(start, sample({ distanceHome: 3803, daylightMs: 650_000 }), T), null)
  assert.equal(turnBackReason(start, sample({ distanceHome: 3830, daylightMs: 10_000 }), T), null)
  // the food rule still holds
  assert.match(turnBackReason(tripStart(sample({ distanceHome: 3803, bar: 20 })), sample({ distanceHome: 3803, bar: 8 }), T) ?? '', /food down/)
  // near home it is as before
  const near = tripStart(sample({ distanceHome: 100 }))
  assert.equal(near.farHome, undefined)
  assert.match(turnBackReason(near, sample({ distanceHome: 500, daylightMs: 100_000 }), T) ?? '', /daylight/)
  assert.equal(homeBeyondDay(3803, 3), true)
  assert.equal(homeBeyondDay(1500, 3), false)
  assert.equal(homeBeyondDay(null, 3), false)
  assert.equal(dayWalkBlocks(3, 100_000, 40), 180)
})

const sit = (o: Partial<SafetySituation> = {}): SafetySituation => ({
  health: 20, food: 20, defence: { points: 0, toughness: 0 }, weapon: { name: 'stone_sword', damage: 5, cooldownMs: 625 }, hasFood: true, blocks: 0, night: false, home: null, threats: [],
  canDig: true, canPlace: true, diggable: true, ...o
})

test('stay_safe never walks to a home it cannot reach within the horizon: at night it shelters, by day it flees or carries on', () => {
  const r = rng(7)
  for (let i = 0; i < 300; i++) {
    const far = between(r, 1000, 8000)
    const night = r() < 0.5
    const threats = r() < 0.5 ? [{ name: 'zombie', dist: between(r, 3, 14) }] : []
    const d = safetyPlan(sit({ night, toDawnS: night ? between(r, 60, 500) : 0, home: { dist: far }, threats, weapon: r() < 0.5 ? { name: null, damage: 1, cooldownMs: 250 } : { name: 'stone_sword', damage: 5, cooldownMs: 625 } }))
    assert.notEqual(d.option, 'go_home', `${Math.round(far)} blocks: ${d.why}`)
    assert.match(d.refused.find(x => x.option === 'go_home')?.why ?? '', /not there within/)
    if (night && !threats.length) assert.equal(d.option, 'shelter', d.why)
  }
})

test('legs go round where it died lately: the guardians of an ocean monument on the way', () => {
  // live 2026-12-07: Pax respawned at 575 43 and walked west into a monument at ~290 100 five times in 25 minutes
  const deaths = [{ x: 324, z: 119 }, { x: 295, z: 102 }, { x: 286, z: 89 }, { x: 296, z: 119 }]
  const straight = homewardStep(facts())
  assert.equal(straight.do, 'leg')
  if (straight.do !== 'leg') return
  assert.ok(deaths.some(d => segmentDistance(d, facts().pos, straight.target) < S.dangerRadius), 'the straight leg goes right through it')
  const round = homewardStep(facts({ dangers: deaths }))
  assert.equal(round.do, 'leg')
  if (round.do !== 'leg') return
  assert.notEqual(round.detour, 0)
  assert.ok(deaths.every(d => segmentDistance(d, facts().pos, round.target) >= S.dangerRadius), 'clear of every death spot')
  assert.ok(dist(round.target, facts().home!) < dist(facts().pos, facts().home!), 'still gets closer to home')
  assert.match(round.why, /died lately/)
  // seeded: random death spots on the straight line, the leg never passes within the radius
  const r = rng(7)
  for (let i = 0; i < 200; i++) {
    const pos = { x: between(r, -5000, 5000), z: between(r, -5000, 5000) }
    const home = pointToward(pos, between(r, -180, 180), between(r, 1500, 5000))
    const on = pointToward(pos, headingTo(pos, home), between(r, 100, 240))
    const s = homewardStep({ pos, home, daylightMs: 600_000, dangers: [on] })
    if (s.do === 'leg') assert.ok(segmentDistance(on, pos, s.target) >= S.dangerRadius)
    else assert.equal(s.do, 'wait')
  }
  // ringed in on every side: it waits instead of walking into one
  const ring = Array.from({ length: 12 }, (_, k) => pointToward(facts().pos, k * 30, 120))
  assert.equal(homewardStep(facts({ dangers: ring })).do, 'wait')
})
