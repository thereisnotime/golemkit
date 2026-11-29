// Starving at a poor home (src/skills/starvePlan.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOGGLES, getPath } from '../src/core/toggles.ts'
import { starveSettings, noteStarve, starveStep, widenedRings, STARVE_DEFAULTS, type StarveStepFacts } from '../src/skills/starvePlan.ts'

const MIN = 60_000
const s = STARVE_DEFAULTS
const go: StarveStepFacts = { now: 0, growing: false, startingOver: false, canRelocate: true }

test('settings: every key has a toggle, defaults pass their schemas, per-key fallback', () => {
  assert.deepEqual(TOGGLES.filter(t => t.key.startsWith('starve.')).map(t => t.key.slice(7)).sort(), Object.keys(STARVE_DEFAULTS).sort())
  for (const t of TOGGLES.filter(t => t.key.startsWith('starve.'))) assert.ok(t.schema.safeParse(getPath(STARVE_DEFAULTS as never, t.key.slice(7))).success, t.key)
  const x = starveSettings({ widenMinutes: 3, relocateMinutes: -1, extraRings: '700, 900' })
  assert.equal(x.widenMinutes, 3)
  assert.equal(x.relocateMinutes, STARVE_DEFAULTS.relocateMinutes)
  assert.deepEqual(x.extraRings, [700, 900])
})

test('clock: runs while starving at home with an empty ladder, stops otherwise', () => {
  const on = { now: 1000, food: 0, atHome: true, ladderEmpty: true }
  const a = noteStarve({}, on, s)
  assert.equal(a.since, 1000)
  // keeps its start
  assert.equal(noteStarve(a, { ...on, now: 9000 }, s).since, 1000)
  // ate, left home, or the ladder found something: stops (a relocation time is kept)
  for (const off of [{ food: 10 }, { atHome: false }, { ladderEmpty: false }]) assert.equal(noteStarve({ ...a, relocatedAt: 5 }, { ...on, ...off }, s).since, undefined)
  assert.equal(noteStarve({ ...a, relocatedAt: 5 }, { ...on, food: 10 }, s).relocatedAt, 5)
  // food above starve.food doesn't start it; off doesn't either
  assert.equal(noteStarve({}, { ...on, food: 5 }, s).since, undefined)
  assert.equal(noteStarve({}, on, { ...s, enabled: false }).since, undefined)
})

test('step: wait, then widen the hunt, then start over', () => {
  const st = { since: 0 }
  assert.equal(starveStep({}, go, s).do, 'none')
  assert.equal(starveStep(st, { ...go, now: 5 * MIN }, s).do, 'none')
  assert.equal(starveStep(st, { ...go, now: 9 * MIN }, s).do, 'widen')
  assert.equal(starveStep(st, { ...go, now: 31 * MIN }, s).do, 'relocate')
  // no start-over while crops grow, without start_over, with relocate off, under way already, or one in the cooldown
  assert.equal(starveStep(st, { ...go, now: 31 * MIN, growing: true }, s).do, 'widen')
  assert.equal(starveStep(st, { ...go, now: 31 * MIN, canRelocate: false }, s).do, 'widen')
  assert.equal(starveStep(st, { ...go, now: 31 * MIN }, { ...s, relocate: false }).do, 'widen')
  assert.equal(starveStep(st, { ...go, now: 31 * MIN, startingOver: true }, s).do, 'none')
  assert.equal(starveStep({ since: 0, relocatedAt: -60 * MIN }, { ...go, now: 31 * MIN }, s).do, 'widen')
  assert.equal(starveStep({ since: 0, relocatedAt: -25 * 60 * MIN }, { ...go, now: 31 * MIN }, s).do, 'relocate')
  // the knobs move the thresholds
  assert.equal(starveStep(st, { ...go, now: 2 * MIN }, { ...s, widenMinutes: 1 }).do, 'widen')
})

test('widened rings: the extra rings added, sorted, no duplicates', () => {
  assert.deepEqual(widenedRings([48, 120, 250, 400, 600], [800, 600, 1000]), [48, 120, 250, 400, 600, 800, 1000])
})
