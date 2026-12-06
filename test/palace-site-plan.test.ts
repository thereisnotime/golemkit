// Palace sites (src/skills/palaceSitePlan.ts): rings, places to avoid, the verdict, settings, answers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ringPoints, avoidedBy, avoidFromStore, judgeSite, samplePoints, siteRules, palaceSettings, avoidList, parseSiteAnswer, type Sample, type SiteFacts } from '../src/skills/palaceSitePlan.ts'

const SPAWN = { name: 'world spawn', x: 545, z: 45, radius: 300 }

test('rings: nearest first, 8k points on ring k, avoided ones left out', () => {
  const pts = ringPoints({ x: 0, z: 0 }, 100, 2)
  assert.equal(pts.length, 1 + 8 + 16)
  assert.deepEqual(pts[0], { x: 0, z: 0 })
  assert.ok(pts.slice(1, 9).every(p => Math.max(Math.abs(p.x), Math.abs(p.z)) === 100))
  const near = ringPoints({ x: 545, z: 45 }, 100, 4, [SPAWN], 35)
  assert.ok(near.every(p => Math.hypot(p.x - 545, p.z - 45) >= 300 + 35 * Math.SQRT2))
  assert.ok(near.length > 0)
  assert.equal(avoidedBy({ x: 560, z: -43 }, [SPAWN])?.name, 'world spawn')
})

test('other bots\' homes and places from their store', () => {
  const a = avoidFromStore({ home: { x: 10.5, y: 64, z: -3 }, places: { farm: { x: 50, y: 64, z: 50 }, junk: 'x' } }, 'pax', 200)
  assert.deepEqual(a.map(p => p.name), ['pax home', 'pax farm'])
  assert.equal(a[0]!.x, 11)
  assert.deepEqual(avoidFromStore(null, 'pax', 200), [])
  assert.deepEqual(avoidFromStore({ home: { x: 'a' } }, 'pax', 200), [])
})

function site (o: { y?: (x: number, z: number) => number, biome?: string, top?: string, logs?: number, built?: number, players?: number, protect?: boolean, center?: { x: number, z: number } } = {}): SiteFacts {
  const center = o.center ?? { x: 2000, z: -900 }
  const samples: Sample[] = samplePoints(center, 71, 3).map(p => ({ x: p.x, z: p.z, y: (o.y ?? (() => 70))(p.x - center.x, p.z - center.z), top: o.top ?? 'snow_block', biome: o.biome ?? 'minecraft:snowy_plains' }))
  return { center, samples, logs: o.logs ?? 0, built: o.built ?? 0, protected: !!o.protect, players: o.players ?? 0 }
}

test('verdict: a flat snowy empty square passes; each rule fails it with the reason', () => {
  const r = siteRules({ avoid: [SPAWN] })
  const good = judgeSite(site(), r)
  assert.equal(good.ok, true, good.why)
  assert.equal(good.ground, 70)
  assert.match(judgeSite(site({ biome: 'plains' }), r).why, /not snowy/)
  assert.match(judgeSite(site({ y: x => 70 + Math.round(x / 5) }), r).why, /not flat/)
  assert.match(judgeSite(site({ y: (x, z) => (Math.abs(x) < 6 && Math.abs(z) < 6 ? 65 : 70) }), r).why, /dip/)
  assert.match(judgeSite(site({ top: 'water' }), r).why, /water/)
  assert.match(judgeSite(site({ logs: 30 }), r).why, /logs/)
  assert.match(judgeSite(site({ built: 2 }), r).why, /player-made/)
  assert.match(judgeSite(site({ protect: true }), r).why, /protected/)
  assert.match(judgeSite(site({ players: 1 }), r).why, /player nearby/)
  assert.match(judgeSite(site({ center: { x: 600, z: 100 } }), r).why, /world spawn/)
  const unloaded = site()
  unloaded.samples.forEach((s, i) => { if (i % 3 === 0) s.y = null })
  assert.match(judgeSite(unloaded, r).why, /not loaded/)
  // flatter scores better
  assert.ok(judgeSite(site(), r).score < judgeSite(site({ y: x => 70 + (x > 0 ? 2 : 0) }), r).score)
})

test('settings: defaults, per-key fallback, avoid list with spawn first', () => {
  const s = palaceSettings({ rings: 3, maxSpread: 'x', avoid: [{ name: 'fortress', x: 560, z: -43, radius: 150 }] })
  assert.equal(s.rings, 3)
  assert.equal(s.maxSpread, 6)
  assert.equal(s.ringStep, 96)
  const a = avoidList(s)
  assert.deepEqual(a.map(p => p.name), ['world spawn', 'fortress'])
  assert.equal(a[0]!.radius, 300)
})

test('answers: yes, no next, stop, and everything else is not an answer', () => {
  for (const t of ['yes', 'Yes!', 'ok build it', 'go ahead', 'sure']) assert.equal(parseSiteAnswer(t), 'yes', t)
  for (const t of ['no, next', 'no', 'next', 'another one', 'nope not there']) assert.equal(parseSiteAnswer(t), 'no', t)
  for (const t of ['stop', 'cancel', 'forget it']) assert.equal(parseSiteAnswer(t), 'stop', t)
  for (const t of ['what do you think about the weather today', 'yes but not there', 'how big is it', '']) assert.equal(parseSiteAnswer(t), null, t)
})
