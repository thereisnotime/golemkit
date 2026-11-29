// Getting unstuck: pits and flooded shafts, climbing out through water, the stuck watchdog.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  pitSituation, inBunker, canStepOut, climbStep, openSide, unstickSettings, newStuckWatch, noteStuckSample,
  noteStuckResult, unstickDue, afterUnstick, unstickLadder, describeSurroundings, UNSTICK_DEFAULTS, type Cell, type ClimbView
} from '../src/skills/unstickPlan.ts'
import { noteUnreachableTree, isUnreachableTree, treeReachSettings } from '../src/skills/treePlan.ts'
import { tripRemedies, planTripPrep, tripSettings } from '../src/core/trip.ts'

const walls: Cell[] = Array(8).fill('solid')
const col = (...c: Cell[]): Cell[] => [...c, ...Array(8 - c.length).fill('air')]

test('pitSituation: a flooded bunker shaft is climbed out of, day or night', () => {
  // Pax at 522 86 158: walls all round, water in the shaft up to the opening
  const shaft = col('water', 'water', 'water', 'water', 'air')
  assert.equal(pitSituation({ sides: walls, column: shaft, night: false }).act, 'climb')
  assert.equal(pitSituation({ sides: walls, column: shaft, night: true }).act, 'climb')
})

test('pitSituation: a sealed box stays at night, climbs by day (water above the lid too)', () => {
  const sealed = col('air', 'air', 'solid', 'water')
  assert.equal(pitSituation({ sides: walls, column: sealed, night: true }).act, 'stay')
  assert.equal(pitSituation({ sides: walls, column: sealed, night: false }).act, 'climb')
})

test('pitSituation: an open pit with walls at the head is climbed out of; open ground is not a pit', () => {
  assert.equal(pitSituation({ sides: walls, column: col('air', 'air'), night: false }).act, 'climb')
  const doorway = [...walls]; doorway[5] = 'air'
  assert.equal(pitSituation({ sides: doorway, column: col('air', 'air', 'solid'), night: false }).act, 'none')
  assert.equal(pitSituation({ sides: Array(8).fill('air'), column: col('water', 'water'), night: false }).act, 'none') // swimming in a lake
})

test('pitSituation: its own bunker by day, even with a side dug open', () => {
  const open = [...walls]; open[0] = 'air'; open[4] = 'air'
  assert.equal(pitSituation({ sides: open, column: col('air', 'air'), night: false, inBunker: true }).act, 'climb')
  assert.equal(pitSituation({ sides: open, column: col('air', 'air'), night: true, inBunker: true }).act, 'none')
})

test('inBunker: below the opening, in its column, while the mark is fresh', () => {
  const mark = { x: 522, y: 89, z: 158, at: 1000 }
  assert.equal(inBunker({ x: 522.5, y: 86, z: 158.3 }, mark, 2000), true)
  assert.equal(inBunker({ x: 522.5, y: 89, z: 158.3 }, mark, 2000), false) // out at the top
  assert.equal(inBunker({ x: 523.5, y: 86, z: 158.3 }, mark, 2000), false)
  assert.equal(inBunker({ x: 522.5, y: 86, z: 158.3 }, mark, 1000 + 13 * 3_600_000), false)
  assert.equal(inBunker({ x: 522.5, y: 86, z: 158.3 }, null, 2000), false)
})

test('canStepOut: a free side or a step with room above', () => {
  const wall = { feet: 'solid' as Cell, head: 'solid' as Cell, above: 'solid' as Cell }
  assert.equal(canStepOut([wall, wall, wall, wall], 'air'), false)
  assert.equal(canStepOut([wall, { feet: 'air', head: 'air', above: 'solid' }, wall, wall], 'solid'), true)
  assert.equal(canStepOut([wall, { feet: 'solid', head: 'air', above: 'air' }, wall, wall], 'air'), true)
  assert.equal(canStepOut([wall, { feet: 'solid', head: 'air', above: 'air' }, wall, wall], 'solid'), false)
})

const view = (o: Partial<ClimbView>): ClimbView => ({ column: col('air', 'air'), stepOut: false, blocks: false, canDig: true, oxygen: 20, intoWater: true, ...o })

test('climbStep: in water it swims, never "out in the open" from the bottom of a flooded shaft', () => {
  assert.equal(climbStep(view({ column: col('water', 'water', 'water', 'air') })).act, 'swim')
  assert.equal(climbStep(view({ column: col('air', 'water'), stepOut: true })).act, 'swim')
})

test('climbStep: open sky and a side to step to is done; an open pit is pillared or stair-carved', () => {
  assert.equal(climbStep(view({ stepOut: true })).act, 'done')
  assert.equal(climbStep(view({ blocks: true })).act, 'pillar')
  assert.equal(climbStep(view({})).act, 'stair')
})

test('climbStep: the lid under water is dug into with air to spare, else a stair', () => {
  const lid = col('air', 'air', 'solid', 'water', 'water')
  assert.deepEqual(climbStep(view({ column: lid })), { act: 'dig', dy: 2, intoWater: true })
  assert.equal(climbStep(view({ column: lid, oxygen: 8 })).act, 'stair')
  assert.equal(climbStep(view({ column: lid, intoWater: false })).act, 'stair')
  assert.equal(climbStep(view({ column: col('air', 'air', 'solid', 'lava') })).act, 'stair')
  assert.deepEqual(climbStep(view({ column: col('air', 'solid', 'air') })), { act: 'dig', dy: 1 })
})

test('climbStep: may not dig or protected: fail', () => {
  assert.equal(climbStep(view({ column: col('air', 'air', 'solid'), canDig: false })).act, 'fail')
  assert.equal(climbStep(view({ column: col('air', 'air', 'solid'), protectedAbove: true })).act, 'fail')
})

test('climbStep: a roof high above (under leaves read as air) still climbs', () => {
  assert.equal(climbStep(view({ column: col('air', 'air', 'air', 'air', 'solid'), stepOut: true, blocks: true })).act, 'pillar')
})

test('openSide: the most open side, never towards liquid', () => {
  const stone = { feet: 'solid' as Cell, head: 'solid' as Cell }
  const air = { feet: 'air' as Cell, head: 'air' as Cell }
  const water = { feet: 'water' as Cell, head: 'water' as Cell }
  assert.equal(openSide([[stone, stone], [stone, air], [air, air], [water, air]]), 2)
  assert.equal(openSide([[water], [water], [{ feet: 'lava', head: 'air' }], [water]]), null)
  assert.equal(openSide([[stone, stone], [stone, stone], [stone, stone], [stone, stone]]), 0)
})

test('unstickSettings: defaults and bounds', () => {
  assert.deepEqual(unstickSettings(undefined), UNSTICK_DEFAULTS)
  const s = unstickSettings({ minutes: 5, radius: 2, failures: 1, stepSeconds: 10, reportMinutes: 30, enabled: false })
  assert.deepEqual(s, { enabled: false, stuckMs: 300_000, radius: 2, failures: 1, stepMs: 10_000, reportMs: 1_800_000 })
  assert.equal(unstickSettings({ minutes: 0 }).stuckMs, UNSTICK_DEFAULTS.stuckMs)
})

const s = UNSTICK_DEFAULTS
const here = { x: 522.5, y: 86, z: 158.5 }
const now = { sheltering: false, inWater: false, busy: false, confined: true }
function stuckFor (ms: number, fails: number, ok = 0) {
  let w = noteStuckSample(newStuckWatch(), here, 0, s)
  for (let i = 0; i < fails; i++) w = noteStuckResult(w, false)
  for (let i = 0; i < ok; i++) w = noteStuckResult(w, true)
  return noteStuckSample(w, { ...here, x: here.x + 1 }, ms, s)
}

test('watchdog: stuck after 10 minutes in one spot with failing actions', () => {
  assert.equal(unstickDue(stuckFor(9 * 60_000, 10), 9 * 60_000, s, now), null)
  assert.equal(unstickDue(stuckFor(10 * 60_000, 10), 10 * 60_000, s, now), 'climb_out')
  assert.equal(unstickDue(stuckFor(10 * 60_000, 2), 10 * 60_000, s, now), null) // too few failures
  assert.equal(unstickDue(stuckFor(10 * 60_000, 5, 5), 10 * 60_000, s, now), null) // as many worked
})

test('watchdog: moving away starts over', () => {
  const w = noteStuckSample(stuckFor(10 * 60_000, 10), { x: 530, y: 86, z: 158 }, 10 * 60_000, s)
  assert.equal(w.failures, 0)
  assert.equal(unstickDue(w, 10 * 60_000, s, now), null)
})

test('watchdog: not while sheltering at night, busy, or switched off', () => {
  const w = stuckFor(20 * 60_000, 10)
  assert.equal(unstickDue(w, 20 * 60_000, s, { ...now, sheltering: true }), null)
  assert.equal(unstickDue(w, 20 * 60_000, s, { ...now, busy: true }), null)
  assert.equal(unstickDue(w, 20 * 60_000, { ...s, enabled: false }, now), null)
})

test('watchdog: up the ladder one step per stepMs, report rate limited, then round again', () => {
  let w = stuckFor(10 * 60_000, 10)
  let t = 10 * 60_000
  const seen: string[] = []
  for (let i = 0; i < 7; i++) {
    const step = unstickDue(w, t, s, now)
    assert.ok(step)
    assert.equal(unstickDue(afterUnstick(w, step, t, s, false), t + 1000, s, now), null) // waits stepMs
    seen.push(step)
    w = afterUnstick(w, step, t, s, false)
    t += s.stepMs
  }
  assert.deepEqual(seen, ['climb_out', 'dig_out', 'swim_up', 'walk', 'report', 'climb_out', 'dig_out'])
  // the next report is skipped within reportMs
  w = { ...w, level: 4 }
  assert.equal(unstickDue(w, t, s, now), 'climb_out')
})

test('watchdog: in water it swims up first; not confined only walks', () => {
  assert.deepEqual(unstickLadder(true).slice(0, 2), ['swim_up', 'climb_out'])
  assert.deepEqual(unstickLadder(false, false), ['walk'])
  assert.equal(unstickDue(stuckFor(10 * 60_000, 10), 10 * 60_000, s, { ...now, inWater: true }), 'swim_up')
  assert.equal(unstickDue(stuckFor(10 * 60_000, 10), 10 * 60_000, s, { ...now, confined: false }), 'walk')
})

test('describeSurroundings: layers from below', () => {
  assert.equal(describeSurroundings([['stone', 'dirt'], ['water', 'air']], 85), 'y85: stone dirt | y86: water air')
})

test('unreachable trees: skipped for a while, then tried again', () => {
  const list = noteUnreachableTree([], { x: 522, y: 108, z: 152 }, 1000)
  assert.equal(isUnreachableTree(list, { x: 522, y: 112, z: 153 }, 2000), true) // a log of that tree
  assert.equal(isUnreachableTree(list, { x: 530, y: 90, z: 152 }, 2000), false) // another tree
  assert.equal(isUnreachableTree(list, { x: 522, y: 108, z: 152 }, 1000 + 21 * 60_000), false)
  assert.equal(noteUnreachableTree(list, { x: 522, y: 108, z: 152 }, 3000).length, 1)
  assert.deepEqual(treeReachSettings({ treeTries: 6, unreachableMinutes: 5 }), { tries: 6, ttlMs: 300_000 })
  assert.deepEqual(treeReachSettings(undefined), { tries: 4, ttlMs: 1_200_000 })
})

test('trip remedies: a refused trip works on what it lacks', () => {
  const plan = planTripPrep({ foodItems: 0, pantryItems: 0, weapon: false, health: 20, bar: 10 }, tripSettings({}), 'wool')
  assert.equal(plan.go, false)
  assert.deepEqual(plan.lacks, ['weapon', 'food'])
  assert.deepEqual(tripRemedies(plan.lacks!, { makeWeapon: false, getMaterials: true, getFood: true }), ['materials_for_weapon', 'get_food'])
  assert.deepEqual(tripRemedies(['weapon'], { makeWeapon: true, getMaterials: true, getFood: false }), ['make_weapon'])
  assert.deepEqual(tripRemedies(['health'], { makeWeapon: true, getMaterials: true, getFood: true }), [])
  assert.deepEqual(tripRemedies(['food'], { makeWeapon: true, getMaterials: true, getFood: false }), [])
})

test('up a tree or on a perch: getting down comes first (the spawn spruce, 29 Nov 2026)', () => {
  assert.deepEqual(unstickLadder(false, false, true), ['get_down', 'walk'])
  assert.equal(unstickLadder(false, true, true)[0], 'get_down')
  assert.equal(unstickLadder(true, true, true)[0], 'swim_up', 'in water it is not up anywhere')
  const s = UNSTICK_DEFAULTS
  let w = noteStuckSample(newStuckWatch(), { x: 547, y: 77, z: 33 }, 0, s)
  for (let i = 0; i < 4; i++) w = noteStuckResult(w, false)
  const t = s.stuckMs + 1
  assert.equal(unstickDue(w, t, s, { sheltering: false, inWater: false, confined: false, elevated: true, busy: false }), 'get_down')
  w = afterUnstick(w, 'get_down', t, s, false, false, true)
  assert.equal(unstickDue(w, t + s.stepMs, s, { sheltering: false, inWater: false, confined: false, elevated: true, busy: false }), 'walk')
})
