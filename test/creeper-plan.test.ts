// Creepers (src/skills/creeperPlan.ts): blast damage, hit or bait, the watch that runs during
// any action (death 3 on 2026-11-29: blown up while climbing out of a cave), and baiting steps.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blastDamage, creeperTechnique, creeperWatch, baitStep, creeperSettings, CREEPER_DEFAULTS, CreeperSchema, type CreeperWatchInput } from '../src/skills/creeperPlan.ts'
import { TOGGLES } from '../src/core/toggles.ts'

const S = CREEPER_DEFAULTS
const near = (d: number, a: number, b: number) => assert.ok(Math.abs(a - b) < d, `${a} vs ${b}`)

test('blast damage: vanilla power 3 on Normal, nothing past 6 blocks, less behind cover, armour and difficulty', () => {
  near(0.01, blastDamage(0), 43)
  near(0.01, blastDamage(3), 16.75)
  near(0.1, blastDamage(4), 10.33)
  near(0.1, blastDamage(5), 5.08)
  assert.equal(blastDamage(6), 0)
  assert.equal(blastDamage(6.4), 0, 'the bait distance is safe')
  assert.ok(blastDamage(3, { exposure: 0 }) === 1, 'fully covered: only the flat 1')
  assert.ok(blastDamage(3, { defence: { points: 20, toughness: 8 } }) < 8)
  assert.ok(blastDamage(3, { difficulty: 'hard' }) > blastDamage(3))
  assert.ok(blastDamage(3, { difficulty: 'easy' }) < blastDamage(3))
  assert.ok(blastDamage(8, { charged: true }) > 0, 'a charged creeper reaches 12')
})

test('technique: hit with a weapon and health, bait without, never bait by the base', () => {
  const t = (o: object) => creeperTechnique({ health: 20, weaponDamage: 5, nearBase: false, settings: S, ...o }).how
  assert.equal(t({}), 'hit')
  assert.equal(t({ weaponDamage: 1 }), 'bait', 'bare hands: 20 punches next to a fuse')
  assert.equal(t({ health: 6 }), 'bait', 'low health: no room for a swell in reach')
  assert.equal(t({ nearBase: true, weaponDamage: 1 }), 'away', 'no crater by the chests: lead it off')
  assert.equal(t({ nearBase: true, health: 6 }), 'hit', 'by the base it hits with whatever it has')
  assert.equal(t({ settings: { ...S, technique: 'bait' } }), 'bait')
  assert.equal(t({ settings: { ...S, technique: 'bait' }, nearBase: true }), 'hit')
  assert.equal(t({ settings: { ...S, technique: 'hit' }, weaponDamage: 1 }), 'hit')
})

const w = (o: Partial<CreeperWatchInput> = {}): CreeperWatchInput => ({
  creeper: { dist: 4, lit: false, litMs: 0, dy: 0 }, health: 20, weaponDamage: 5, shield: false, canSprint: true,
  nearBase: false, inFight: false, climbing: false, running: false, settings: S, ...o
})

test('death 3: a creeper walking up during climb_out at the same level is dealt with; one below the shaft is not', () => {
  const d = creeperWatch(w({ climbing: true, health: 10, creeper: { dist: 3.2, lit: false, litMs: 0, dy: 0 } }))
  assert.notEqual(d.do, 'none')
  assert.equal(d.urgent, true, 'inside 3.5 blocks it takes the body from the climb')
  assert.equal(creeperWatch(w({ climbing: true, creeper: { dist: 3, lit: true, litMs: 200, dy: -4 } })).do, 'none', 'going on up a shaft beats stopping')
})

test('lit fuse in blast range: run, or shield up when too close to outrun; urgent either way', () => {
  const run = creeperWatch(w({ creeper: { dist: 4, lit: true, litMs: 300, dy: 0 } }))
  assert.equal(run.do, 'evade')
  assert.equal(run.urgent, true)
  const block = creeperWatch(w({ shield: true, canSprint: false, creeper: { dist: 2, lit: true, litMs: 1200, dy: 0 } }))
  assert.equal(block.do, 'shield')
  assert.equal(creeperWatch(w({ shield: false, creeper: { dist: 2, lit: true, litMs: 1200, dy: 0 } })).do, 'evade', 'no shield: run anyway')
  assert.equal(creeperWatch(w({ creeper: { dist: 6.5, lit: true, litMs: 300, dy: 0 } })).do, 'none', 'out of the blast already')
})

test('not lit: hit (defend), bait or walk away by the technique; nothing beyond range or in a fight that handles it', () => {
  assert.equal(creeperWatch(w()).do, 'engage')
  assert.equal(creeperWatch(w({ weaponDamage: 1 })).do, 'bait')
  assert.equal(creeperWatch(w({ weaponDamage: 1, nearBase: true })).do, 'away')
  assert.equal(creeperWatch(w({ creeper: { dist: 9, lit: false, litMs: 0, dy: 0 } })).do, 'none')
  assert.equal(creeperWatch(w({ inFight: true, creeper: { dist: 2, lit: true, litMs: 0, dy: 0 } })).do, 'none', 'fight.ts runs its own creeper rules')
  assert.equal(creeperWatch(w({ running: true })).do, 'none')
  assert.equal(creeperWatch(w({ settings: { ...S, enabled: false } })).do, 'none')
  assert.equal(creeperWatch(w({ creeper: null })).do, 'none')
  assert.equal(creeperWatch(w()).urgent, false, '4 blocks off: the hold of a reflex that just started still applies')
})

test('bait steps: close in, back off past 6, hold inside 7, step in if it drifts, shield at the end, done when it blew', () => {
  const b = (o: object) => baitStep({ dist: 4, lit: false, litMs: 0, shield: false, gone: false, settings: S, ...o })
  assert.equal(b({}), 'close_in')
  assert.equal(b({ lit: true, dist: 3 }), 'back_off')
  assert.equal(b({ lit: true, dist: 6.4 }), 'hold')
  assert.equal(b({ lit: true, dist: 6.95 }), 'step_in', 'past 7 the fuse stops')
  assert.equal(b({ lit: true, dist: 4, litMs: 1300, shield: true }), 'shield')
  assert.equal(b({ lit: true, dist: 4, litMs: 1300 }), 'back_off', 'no shield: keep going')
  assert.equal(b({ gone: true }), 'done')
})

test('settings: defaults, bad values fall back, false turns it off, every key has a live toggle', () => {
  assert.equal(creeperSettings(undefined).technique, 'auto')
  assert.equal(creeperSettings({ technique: 'bait', baitDistance: 9 }).baitDistance, 6.4)
  assert.equal(creeperSettings({ technique: 'bait' }).technique, 'bait')
  assert.equal(creeperSettings(false).enabled, false)
  const keys = TOGGLES.filter(t => t.key.startsWith('combat.creeper.')).map(t => t.key.slice(15)).sort()
  assert.deepEqual(keys, Object.keys(CreeperSchema.shape).sort())
  for (const t of TOGGLES.filter(t => t.key.startsWith('combat.creeper.'))) assert.ok(t.schema.safeParse((S as any)[t.key.slice(15)]).success, t.key)
})
