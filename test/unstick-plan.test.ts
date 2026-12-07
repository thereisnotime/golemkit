// Getting unstuck: sheltering at night and the stuck watchdog (the moving is localPlan's, test/local-plan.test.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  sheltered, unstickSettings, newStuckWatch, noteStuckSample,
  noteStuckResult, unstickDue, afterUnstick, unstickLadder, describeSurroundings, boxedCheckDue, boxedAsk, boxedReminder, pickaxeFirst, CRAFT_PICKAXE_S, UNSTICK_DEFAULTS, type Cell
} from '../src/skills/unstickPlan.ts'
import { noteUnreachableTree, isUnreachableTree, treeReachSettings } from '../src/skills/treePlan.ts'
import { planTripPrep, tripSettings } from '../src/core/trip.ts'

const walls: Cell[] = Array(8).fill('solid')
const col = (...c: Cell[]): Cell[] => [...c, ...Array(8 - c.length).fill('air')]

test('sheltered: a sealed pit at night is where it stays; by day, flooded or open it is the planner\'s', () => {
  const sealed = col('air', 'air', 'solid', 'water')
  assert.equal(sheltered({ sides: walls, column: sealed, night: true }), true)
  assert.equal(sheltered({ sides: walls, column: sealed, night: false }), false)
  assert.equal(sheltered({ sides: walls, column: col('water', 'water', 'solid'), night: true }), false, 'flooded: no shelter')
  assert.equal(sheltered({ sides: walls, column: col('air', 'air'), night: true }), false, 'open to the sky')
  const doorway = [...walls]; doorway[5] = 'air'
  assert.equal(sheltered({ sides: doorway, column: col('air', 'air', 'solid'), night: true }), false, 'a room with a door')
})

test('unstickSettings: defaults and bounds', () => {
  assert.deepEqual(unstickSettings(undefined), UNSTICK_DEFAULTS)
  const s = unstickSettings({ minutes: 5, radius: 2, failures: 1, stepSeconds: 10, reportMinutes: 30, enabled: false })
  assert.deepEqual(s, { enabled: false, stuckMs: 300_000, radius: 2, failures: 1, stepMs: 10_000, reportMs: 1_800_000, noopRepeats: 3, boxedMs: 40_000, boxedCheckMs: 10_000, boxedRemindMs: 1_800_000 })
  const b = unstickSettings({ boxedSeconds: 20, boxedCheckSeconds: 5, boxedRemindMinutes: 60 })
  assert.equal(b.boxedMs, 20_000)
  assert.equal(b.boxedCheckMs, 5000)
  assert.equal(b.boxedRemindMs, 3_600_000)
  assert.equal(unstickSettings({ boxedSeconds: 1 }).boxedMs, UNSTICK_DEFAULTS.boxedMs)
  assert.equal(unstickSettings({ noopRepeats: 0 }).noopRepeats, 0)
  assert.equal(unstickSettings({ minutes: 0 }).stuckMs, UNSTICK_DEFAULTS.stuckMs)
})

const s = UNSTICK_DEFAULTS
const here = { x: 522.5, y: 86, z: 158.5 }
const now = { sheltering: false, busy: false, free: false }
function stuckFor (ms: number, fails: number, ok = 0) {
  let w = noteStuckSample(newStuckWatch(), here, 0, s)
  for (let i = 0; i < fails; i++) w = noteStuckResult(w, false)
  for (let i = 0; i < ok; i++) w = noteStuckResult(w, true)
  return noteStuckSample(w, { ...here, x: here.x + 1 }, ms, s)
}

test('watchdog: stuck after 10 minutes in one spot with failing actions', () => {
  assert.equal(unstickDue(stuckFor(9 * 60_000, 10), 9 * 60_000, s, now), null)
  assert.equal(unstickDue(stuckFor(10 * 60_000, 10), 10 * 60_000, s, now), 'move')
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
  assert.deepEqual(seen, ['move', 'walk', 'report', 'move', 'walk', 'move', 'walk'])
  // the next report is skipped within reportMs
  w = { ...w, level: 2 }
  assert.equal(unstickDue(w, t, s, now), 'move')
})

test('watchdog: free to walk around only walks (no digging through a roof at home)', () => {
  assert.deepEqual(unstickLadder(true), ['walk'])
  assert.deepEqual(unstickLadder(false), ['move', 'walk', 'report'])
  assert.equal(unstickDue(stuckFor(10 * 60_000, 10), 10 * 60_000, s, { ...now, free: true }), 'walk')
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

test('a refused trip says what it lacks (prepare_trip hands them to the requirements planner)', () => {
  const plan = planTripPrep({ foodItems: 0, pantryItems: 0, weapon: false, health: 20, bar: 10 }, tripSettings({}), 'wool')
  assert.equal(plan.go, false)
  assert.deepEqual(plan.lacks, ['weapon', 'food'])
})

test('watchdog: the same success over and over in one spot is no progress (Pax "got away from pillager" 2299 times without a step)', () => {
  let w = noteStuckSample(newStuckWatch(), here, 0, s)
  for (let i = 0; i < 30; i++) w = noteStuckResult(w, true, 'flee|got away from pillager', s)
  w = noteStuckSample(w, { ...here, z: here.z + 1 }, 10 * 60_000, s)
  assert.equal(w.successes, s.noopRepeats - 1)
  assert.equal(w.noops, 30 - (s.noopRepeats - 1))
  assert.equal(unstickDue(w, 10 * 60_000, s, now), 'move')
  // different results are progress; so is moving, and the setting can switch it off
  let v = noteStuckSample(newStuckWatch(), here, 0, s)
  for (let i = 0; i < 30; i++) v = noteStuckResult(v, true, `chop_tree|chopped ${i} logs`, s)
  assert.equal(unstickDue(noteStuckSample(v, here, 10 * 60_000, s), 10 * 60_000, s, now), null)
  let off = noteStuckSample(newStuckWatch(), here, 0, s)
  for (let i = 0; i < 30; i++) off = noteStuckResult(off, true, 'flee|got away from pillager', { noopRepeats: 0 })
  assert.equal(off.failures, 0)
  // a failure in between starts the count again
  let f = noteStuckSample(newStuckWatch(), here, 0, s)
  f = noteStuckResult(f, true, 'flee|x', s)
  f = noteStuckResult(f, false, 'flee|y', s)
  f = noteStuckResult(f, true, 'flee|x', s)
  assert.equal(f.noops, 0)
})

test('boxed in: looked at after boxedSeconds in a pocket, whatever failed; never with room to walk, while busy, or before the watch', () => {
  const s = unstickSettings({})
  let w = noteStuckSample(newStuckWatch(), { x: 543, y: 84, z: 67 }, 0, s)
  const pocket = { reach: 1, pocket: 4, busy: false }
  assert.equal(boxedCheckDue(w, 30_000, s, pocket), false, 'not yet')
  assert.equal(boxedCheckDue(w, 40_000, s, pocket), true, 'no failures needed')
  assert.equal(boxedCheckDue(w, 40_000, s, { ...pocket, reach: 12 }), false, 'room to walk')
  assert.equal(boxedCheckDue(w, 40_000, s, { ...pocket, busy: true }), false, 'busy (sheltering, a step running)')
  w = { ...w, nextAt: 70_000 }
  assert.equal(boxedCheckDue(w, 60_000, s, pocket), false, 'after a step: the step gap')
  assert.equal(boxedCheckDue(newStuckWatch(), 60_000, s, pocket), false, 'no anchor')
})

test('boxed in: the ask names the coordinates and what would help; protected ground says it may not dig', () => {
  assert.equal(boxedAsk('543 84 67', { protected: true, why: '' }), "I'm boxed in at 543 84 67 in protected ground and can't dig here; could you break a block next to me or move me?")
  assert.match(boxedAsk('1 2 3', { protected: false, why: 'walled in by blocks too hard to break' }), /at 1 2 3 and can't get out \(walled in by blocks too hard to break\)/)
  assert.match(boxedReminder('1 2 3', 31), /Still boxed in at 1 2 3 \(31 min\)/)
})

test('digging out of a box: craft a pickaxe first only when it saves more than crafting costs', () => {
  // Pax at 573 84 45: stone walls, spruce logs and cobblestone carried, no pickaxe
  const toolS = (item: string) => item === 'stone_pickaxe' ? 2 : item === 'wooden_pickaxe' ? 4 : null
  assert.equal(pickaxeFirst(['stone', 'wooden'], null, 60, toolS), 'stone_pickaxe')
  // one dirt block by hand: not worth a table and a pickaxe
  assert.equal(pickaxeFirst(['stone', 'wooden'], null, 1, toolS), null)
  // already holds as good or better
  assert.equal(pickaxeFirst(['stone', 'wooden'], 'iron_pickaxe', 60, toolS), null)
  assert.equal(pickaxeFirst(['stone'], 'stone_pickaxe', 60, toolS), null)
  // a better one than the wooden pickaxe it holds
  assert.equal(pickaxeFirst(['stone', 'wooden'], 'wooden_pickaxe', 60, toolS), 'stone_pickaxe')
  // nothing to make it from, or no way out with it either
  assert.equal(pickaxeFirst([], null, 60, toolS), null)
  assert.equal(pickaxeFirst(['stone'], null, 60, () => null), null)
  // just past the crafting time
  assert.equal(pickaxeFirst(['wooden'], null, 4 + CRAFT_PICKAXE_S + 0.1, toolS), 'wooden_pickaxe')
  assert.equal(pickaxeFirst(['wooden'], null, 4 + CRAFT_PICKAXE_S, toolS), null)
})
