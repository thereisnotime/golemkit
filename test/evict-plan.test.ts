import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  evictRefusal, evictSettings, evictDestination, planEviction, evictSummary, groupEvictor, spreadCommand, EVICT_SETTINGS,
  type EvictCandidate, type Box
} from '../src/skills/evictPlan.ts'

// Gex's ice palace around 114 60 -130
const PALACE: Box = { min: { x: 84, y: 60, z: -160 }, max: { x: 144, y: 120, z: -100 } }
const mob = (name: string, x: number, z: number, extra: Partial<EvictCandidate> = {}): EvictCandidate =>
  ({ uuid: `u-${name}-${x}-${z}`, name, type: 'hostile', pos: { x, y: 64, z }, ...extra })
const S = { radius: 48, distance: 200, types: [] as string[], perRun: 6 }

test('evictRefusal: hostile mobs only, never players, pets, named, leashed or animals', () => {
  assert.equal(evictRefusal(mob('zombie', 0, 0)), null)
  assert.equal(evictRefusal(mob('phantom', 0, 0, { type: 'mob' })), null)
  assert.equal(evictRefusal(mob('steve', 0, 0, { type: 'player', username: 'steve' })), 'player')
  assert.equal(evictRefusal(mob('villager', 0, 0, { type: 'mob' })), 'protected')
  assert.equal(evictRefusal(mob('iron_golem', 0, 0, { type: 'mob' }), ['iron_golem']), 'protected')
  assert.equal(evictRefusal(mob('wolf', 0, 0, { type: 'animal', owned: true })), 'not hostile')
  assert.equal(evictRefusal(mob('cow', 0, 0, { type: 'animal' })), 'not hostile')
  assert.equal(evictRefusal(mob('skeleton', 0, 0, { named: true })), 'named')
  assert.equal(evictRefusal(mob('zombie', 0, 0, { owned: true })), 'tamed')
  assert.equal(evictRefusal(mob('zombie', 0, 0, { attached: true })), 'leashed')
  assert.equal(evictRefusal(mob('zombie', 0, 0, { uuid: undefined })), 'no uuid')
  assert.equal(evictRefusal(mob('enderman', 0, 0)), 'neutral')
  assert.equal(evictRefusal(mob('ender_dragon', 0, 0, { type: 'mob' })), 'boss')
  assert.equal(evictRefusal(mob('warden', 0, 0)), 'boss')
})

test('evictRefusal: types limits the names and may add a neutral mob', () => {
  assert.equal(evictRefusal(mob('zombie', 0, 0), ['creeper']), 'not listed')
  assert.equal(evictRefusal(mob('creeper', 0, 0), ['creeper']), null)
  assert.equal(evictRefusal(mob('enderman', 0, 0, { type: 'hostile' }), ['enderman']), null)
  assert.equal(evictRefusal(mob('cow', 0, 0, { type: 'animal' }), ['cow']), 'not hostile')
})

test('evictSettings: defaults, per-key fallback on bad values', () => {
  assert.deepEqual(evictSettings(undefined), EVICT_SETTINGS)
  const s = evictSettings({ evictHostiles: { enabled: false, radius: 2, distance: 300, types: 'zombie, creeper', every: 'x' } })
  assert.equal(s.enabled, false)
  assert.equal(s.radius, 48)
  assert.equal(s.distance, 300)
  assert.deepEqual(s.types, ['zombie', 'creeper'])
  assert.equal(s.every, 20)
})

test('evictDestination: distance out from the centre, away from the players', () => {
  const c = { x: 0, y: 64, z: 0 }
  const to = evictDestination(c, 200, [{ x: 30, y: 64, z: 0 }])
  assert.ok(Math.abs(Math.hypot(to.x, to.z) - 200) < 1)
  assert.ok(to.x < -190, `went to ${to.x} ${to.z}`)
  // players on two sides: it goes where both are furthest
  const t2 = evictDestination(c, 200, [{ x: 50, y: 64, z: 0 }, { x: 0, y: 64, z: 50 }])
  assert.ok(t2.x < 0 && t2.z < 0)
  // nobody about: the way the mobs are
  const t3 = evictDestination(c, 200, [], [{ x: 0, y: 64, z: 20 }])
  assert.ok(t3.z > 190)
})

test('planEviction: picks hostiles near the site, nearest first, capped, with spreadplayers by uuid', () => {
  const entities = [
    mob('zombie', 120, -130),
    mob('skeleton', 100, -140),
    mob('zombie', 150, -120),
    mob('creeper', 400, -130), // far away
    mob('cow', 115, -131, { type: 'animal' }),
    mob('skeleton', 116, -129, { named: true }),
    mob('steve', 114, -130, { type: 'player', username: 'steve' })
  ]
  const p = planEviction({ box: PALACE, bot: { x: 114, y: 61, z: -130 }, entities, players: [{ x: 160, y: 64, z: -130 }], settings: S, now: 0 })
  assert.deepEqual(p.picks.map(x => x.name), ['zombie', 'skeleton', 'zombie'])
  assert.equal(p.later, 0)
  assert.equal(p.commands[0], spreadCommand(p.to, 'u-zombie-120--130'))
  assert.match(p.commands[0]!, /^\/spreadplayers -?\d+ -?\d+ 0 16 false u-zombie-120--130$/)
  // away from the player east of the site
  assert.ok(p.to.x < 114)
  const capped = planEviction({ box: PALACE, bot: { x: 114, y: 61, z: -130 }, entities, players: [], settings: { ...S, perRun: 1 }, now: 0 })
  assert.equal(capped.picks.length, 1)
  assert.equal(capped.later, 2)
})

test('planEviction: skips uuids sent lately and duplicates; without a site it looks around the bot', () => {
  const z = mob('zombie', 120, -130)
  const recent = new Map([[z.uuid!, 1000]])
  assert.equal(planEviction({ box: PALACE, bot: { x: 114, y: 61, z: -130 }, entities: [z, z], players: [], settings: S, recent, now: 30_000 }).picks.length, 0)
  assert.equal(planEviction({ box: PALACE, bot: { x: 114, y: 61, z: -130 }, entities: [z, z], players: [], settings: S, recent, now: 120_000 }).picks.length, 1)
  const near = planEviction({ box: null, bot: { x: 0, y: 64, z: 0 }, entities: [mob('zombie', 10, 10), mob('zombie', 100, 0)], players: [], settings: { ...S, radius: 16 }, now: 0 })
  assert.equal(near.picks.length, 1)
})

test('evictSummary and groupEvictor', () => {
  assert.equal(evictSummary([{ uuid: 'a', name: 'zombie' }, { uuid: 'b', name: 'skeleton' }, { uuid: 'c', name: 'zombie' }]), 'zombie x2, skeleton')
  const now = 1_000_000
  assert.equal(groupEvictor({ Jax: { seen: now - 1000 }, Rax: { seen: now } }, 'Rax', now), 'Jax')
  assert.equal(groupEvictor({ Jax: { seen: now - 1000 }, Rax: { seen: now } }, 'Jax', now), 'Jax')
  // Jax not seen for a while: Rax takes over
  assert.equal(groupEvictor({ Jax: { seen: now - 600_000 }, Rax: { seen: now } }, 'Rax', now), 'Rax')
})

test('evictRefusal with friendly: animals, neutral mobs and untamed pets go; tamed, named, villagers stay', () => {
  const f = (e: EvictCandidate) => evictRefusal(e, [], true)
  assert.equal(f(mob('cow', 0, 0, { type: 'animal' })), null)
  assert.equal(f(mob('wolf', 0, 0, { type: 'animal' })), null)
  assert.equal(f(mob('enderman', 0, 0)), null)
  assert.equal(f(mob('squid', 0, 0, { type: 'water_creature' })), null)
  assert.equal(f(mob('zombie', 0, 0)), null)
  assert.equal(f(mob('wolf', 0, 0, { type: 'animal', owned: true })), 'tamed')
  assert.equal(f(mob('sheep', 0, 0, { type: 'animal', named: true })), 'named')
  assert.equal(f(mob('horse', 0, 0, { type: 'animal', attached: true })), 'leashed')
  assert.equal(f(mob('villager', 0, 0, { type: 'passive' })), 'protected')
  assert.equal(f(mob('iron_golem', 0, 0, { type: 'mob' })), 'protected')
  assert.equal(f(mob('warden', 0, 0)), 'boss')
  const p = planEviction({ box: PALACE, bot: { x: 114, y: 61, z: -130 }, entities: [mob('cow', 115, -131, { type: 'animal' }), mob('zombie', 120, -130)], players: [], settings: { ...S, friendly: true }, now: 0 })
  assert.deepEqual(p.picks.map(x => x.name).sort(), ['cow', 'zombie'])
})
