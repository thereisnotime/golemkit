// Food handling fixes: seed gathering stop rules, the reach effort for animals out of reach on
// foot, and keep_fed's food places as the requirements planner sees them. Pure parts only, no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  seedStopReason, seedLimits, seedBreakBudget, chorePause, CHORE_PAUSE_MS, SEEDS_RETRY_MS
} from '../src/skills/foodPlan.ts'
import { reachEffort, digIntoLiquid, type ReachSituation } from '../src/skills/reachPlan.ts'
import { configuredFoodPlaces } from '../src/adapters/minecraft-java/behaviors/keepFed.ts'

const NOW = 1_000_000_000
const MIN = 60_000

// ------------------------------------------------------------------ seeds

const seedRun = { got: 0, want: 10, broken: 0, elapsedMs: 0, grassLeft: true, failsInRow: 0 }

test('seeds: a run with no seed after 18 grass keeps going', () => {
  const l = seedLimits(5)
  assert.equal(seedStopReason({ ...seedRun, want: 5, broken: 18, elapsedMs: 108_000 }, l), null)
})

test('seeds: stops when it has the seeds, at the time limit, when the grass runs out', () => {
  const l = seedLimits(10)
  assert.match(seedStopReason({ ...seedRun, got: 10, broken: 70 }, l)!, /got the 10 seeds/)
  assert.match(seedStopReason({ ...seedRun, got: 3, elapsedMs: 4 * MIN }, l)!, /time is up \(4 min\)/)
  assert.match(seedStopReason({ ...seedRun, got: 3, grassLeft: false }, l)!, /no more grass/)
  assert.match(seedStopReason({ ...seedRun, failsInRow: 12 }, l)!, /couldn't reach 12/)
  // having the seeds wins over everything else
  assert.match(seedStopReason({ ...seedRun, got: 10, grassLeft: false, elapsedMs: 5 * MIN }, l)!, /got the/)
})

test('seeds: the break budget grows with the seeds wanted (about 8 per seed, room for bad luck)', () => {
  assert.equal(seedBreakBudget(1), 48)
  assert.equal(seedBreakBudget(5), 120)
  assert.equal(seedBreakBudget(10), 240)
  assert.equal(seedBreakBudget(64), 400)
  assert.match(seedStopReason({ ...seedRun, want: 5, broken: 120 }, seedLimits(5))!, /broke 120 grass/)
  assert.equal(seedLimits(5, 3 * MIN).maxMs, 3 * MIN)
})

test('seeds: a short run with grass still around pauses the chore briefly', () => {
  assert.equal(chorePause('seeds', false, { grassLeft: true }), SEEDS_RETRY_MS)
  assert.ok(SEEDS_RETRY_MS < CHORE_PAUSE_MS.seeds.fail)
  assert.equal(chorePause('seeds', false, { grassLeft: false }), CHORE_PAUSE_MS.seeds.fail)
  assert.equal(chorePause('seeds', true, { grassLeft: true }), CHORE_PAUSE_MS.seeds.ok)
  assert.equal(chorePause('tend_farm', false, { grassLeft: true }), CHORE_PAUSE_MS.tend_farm.fail)
})

// ------------------------------------------------------------------ reach effort

const cave: ReachSituation = { canDig: true, canPlace: true, scaffold: 40, distance: 20, dy: -12, protectedTarget: false, dangerTarget: false }

test('reach: bridge or dig within a 16 block budget', () => {
  const d = reachEffort(cave)
  assert.ok(d.ok)
  if (!d.ok) return
  assert.equal(d.budget.blocks, 16, 'never more than the budget')
  assert.equal(d.budget.dig, true)
  assert.equal(d.budget.tower, false, 'the animal is below: no pillar')
  const up = reachEffort({ ...cave, dy: 4, scaffold: 5 })
  assert.ok(up.ok && up.budget.blocks === 5 && up.budget.tower, 'never more blocks than carried; pillar up to an animal above')
  const dig = reachEffort({ ...cave, scaffold: 0 })
  assert.ok(dig.ok && dig.budget.blocks === 0 && dig.budget.dig, 'no blocks: digging only')
  const place = reachEffort({ ...cave, canDig: false })
  assert.ok(place.ok && place.budget.blocks === 16 && !place.budget.dig, 'no digging: blocks only')
  const custom = reachEffort(cave, { maxBlocks: 8, maxMs: 20_000 })
  assert.ok(custom.ok && custom.budget.blocks === 8 && custom.budget.ms === 20_000)
})

test('reach: refusals say why', () => {
  const why = (s: Partial<ReachSituation>) => { const d = reachEffort({ ...cave, ...s }); return d.ok ? null : d.reason }
  assert.match(why({ protectedTarget: true })!, /protected area/)
  assert.match(why({ dangerTarget: true })!, /danger zone/)
  assert.match(why({ liquidAt: 'lava' })!, /lava/)
  assert.match(why({ distance: 70 })!, /70 blocks away/)
  assert.match(why({ dy: -51 })!, /51 blocks below/)
  assert.match(why({ canDig: false, canPlace: false })!, /neither dig nor place/)
  assert.match(why({ canDig: false, scaffold: 0 })!, /no blocks to build with/)
  // in water below: no digging down into it, blocks only
  assert.match(why({ liquidAt: 'water', scaffold: 0 })!, /down in water/)
  const bridge = reachEffort({ ...cave, liquidAt: 'water' })
  assert.ok(bridge.ok && !bridge.budget.dig && bridge.budget.blocks === 16)
})

test('reach: no digging straight down into water or lava', () => {
  assert.equal(digIntoLiquid(['stone', 'lava']), true)
  assert.equal(digIntoLiquid(['water']), true)
  assert.equal(digIntoLiquid(['stone', 'dirt']), false)
  assert.equal(digIntoLiquid([undefined, 'air']), false)
})

test('food places: the profile list as crops and animals the planner can walk to, place names resolved, other dimensions left out', () => {
  const agent: any = { storage: { get: (k: string, fb: unknown) => k === 'places' ? { 'farm:1': { x: 40, y: 63, z: 0 } } : fb, set: () => {} } }
  const list = configuredFoodPlaces(agent, { foodPlaces: [
    { name: 'village', x: -2770, z: 1090, crops: ['wheat', 'carrots', 'potatoes'] },
    { name: 'own farm', place: 'farm:1' },
    { name: 'pen', x: 10, z: 10, animals: ['cow'] },
    { name: 'nether farm', x: 5, z: 5, dim: 'the_nether' },
    { place: 'nowhere' }
  ] }, { x: 0, z: 0 }, 'overworld')
  const by = (label: string) => list.filter(p => p.label === label).map(p => `${p.kind}:${p.name}`)
  assert.deepEqual(by('village'), ['crops:wheat', 'crops:carrot', 'crops:potato'])
  assert.equal(Math.round(list.find(p => p.label === 'village')!.dist), 2977)
  assert.deepEqual(by('own farm'), ['crops:wheat', 'crops:carrot', 'crops:potato'], 'no crops listed: a village farm')
  assert.deepEqual(list.find(p => p.label === 'own farm')!.at, { x: 40, y: 63, z: 0 })
  assert.deepEqual(by('pen'), ['mob:cow'])
  assert.deepEqual(by('nether farm'), [])
})
