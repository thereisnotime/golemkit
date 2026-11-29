// Putting precious things away (src/skills/stashPlan.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOGGLES, getPath } from '../src/core/toggles.ts'
import { stashSettings, stashDecision, preciousCarried, weakReasons, STASH_DEFAULTS, type StashFacts } from '../src/skills/stashPlan.ts'
import { packKind } from '../src/skills/startOverPlan.ts'

const fp = (n: string) => (n === 'bread' ? 5 : 0)
const kind = (n: string) => packKind(n, fp)

const strong = { health: 20, food: 20, night: false, armour: 15 }
const facts = (over: Partial<StashFacts> = {}): StashFacts => ({
  precious: { diamond: 5, iron_ingot: 30, redstone: 20 }, hasHome: true, homeDistance: 10, startingOver: false, afterStartOver: false, ...strong, ...over
})

test('settings: every key has a toggle, defaults pass their schemas, per-key fallback', () => {
  const keys = Object.keys(STASH_DEFAULTS).sort()
  assert.deepEqual(TOGGLES.filter(t => t.key.startsWith('stash.')).map(t => t.key.slice(6)).sort(), keys)
  for (const t of TOGGLES.filter(t => t.key.startsWith('stash.'))) assert.ok(t.schema.safeParse(getPath(STASH_DEFAULTS as never, t.key.slice(6))).success, t.key)
  const s = stashSettings({ carryAbove: 32, weakHealth: 'low', kinds: 'gem, ore' })
  assert.equal(s.carryAbove, 32)
  assert.equal(s.weakHealth, STASH_DEFAULTS.weakHealth)
  assert.deepEqual(s.kinds, ['gem', 'ore'])
})

test('precious: gems, ores, metal and dust by default, not tools, food, wood or the keep list', () => {
  const inv = { diamond: 3, iron_ingot: 20, raw_iron: 5, redstone: 8, iron_pickaxe: 1, bread: 10, oak_log: 32, cobblestone: 64, totem_of_undying: 1 }
  assert.deepEqual(preciousCarried(inv, kind, STASH_DEFAULTS), { diamond: 3, iron_ingot: 20, raw_iron: 5, redstone: 8, totem_of_undying: 1 })
  assert.deepEqual(preciousCarried(inv, kind, { ...STASH_DEFAULTS, keep: ['iron_*'] }), { diamond: 3, raw_iron: 5, redstone: 8, totem_of_undying: 1 })
  assert.deepEqual(preciousCarried(inv, kind, { ...STASH_DEFAULTS, kinds: ['wood'] }), { oak_log: 32 })
})

test('weak: low health, starving, night, no armour (each a knob)', () => {
  const s = STASH_DEFAULTS
  assert.deepEqual(weakReasons(strong, s), [])
  assert.deepEqual(weakReasons({ health: 1, food: 0, night: true, armour: 0 }, s), ['health 1', 'food 0', 'night', 'no armour'])
  assert.deepEqual(weakReasons({ ...strong, night: true }, { ...s, night: false }), [])
  assert.deepEqual(weakReasons({ ...strong, armour: 0 }, { ...s, minArmour: 0 }), [])
})

test('decision: weak and carrying enough, or right after a start-over settles', () => {
  const s = STASH_DEFAULTS
  // strong: keeps them
  assert.equal(stashDecision(facts(), s).do, 'none')
  // weak with 55 precious items: stash all of them
  const d = stashDecision(facts({ health: 4 }), s)
  assert.equal(d.do, 'stash')
  assert.deepEqual(d.do === 'stash' && d.items, { diamond: 5, iron_ingot: 30, redstone: 20 })
  // weak but only a few: not worth the walk
  assert.equal(stashDecision(facts({ night: true, precious: { diamond: 2 } }), s).do, 'none')
  assert.equal(stashDecision(facts({ night: true, precious: { diamond: 2 } }), { ...s, carryAbove: 1 }).do, 'stash')
  // right after settling: whatever the count, even strong
  assert.equal(stashDecision(facts({ afterStartOver: true, precious: { diamond: 1 } }), s).do, 'stash')
  assert.equal(stashDecision(facts({ afterStartOver: true, precious: { diamond: 1 } }), { ...s, afterStartOver: false }).do, 'none')
  // no home, starting over, too far, nothing precious, off: none
  assert.equal(stashDecision(facts({ health: 4, hasHome: false, homeDistance: null }), s).do, 'none')
  assert.equal(stashDecision(facts({ health: 4, startingOver: true }), s).do, 'none')
  assert.equal(stashDecision(facts({ health: 4, homeDistance: 400 }), s).do, 'none')
  assert.equal(stashDecision(facts({ health: 4, precious: {} }), s).do, 'none')
  assert.equal(stashDecision(facts({ health: 4 }), { ...s, enabled: false }).do, 'none')
})
