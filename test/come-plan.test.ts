// Walking to a player who asked (src/skills/comePlan.ts): a walk cut short by someone else is
// walked again, a real failure gets another go only when it got closer, and the player hears why
// in plain words, never the pathfinder's text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathEndOf, comeStep, cantReachText, COME_LIMITS, type PathEnd } from '../src/skills/comePlan.ts'

const err = (name: string, message: string) => Object.assign(new Error(message), { name })

test('come: reads the pathfinder errors and goto\'s own', () => {
  assert.equal(pathEndOf(err('PathStopped', 'Path was stopped before it could be completed! Thus, the desired goal was not reached.')), 'interrupted')
  assert.equal(pathEndOf(err('GoalChanged', 'The goal was changed before it could be completed!')), 'interrupted')
  assert.equal(pathEndOf(new Error('Path was stopped before it could be completed!')), 'interrupted', 'by the text alone')
  assert.equal(pathEndOf(err('NoPath', 'No path to the goal!')), 'no_path')
  assert.equal(pathEndOf(err('NoProgress', 'no closer to the goal in 30 s, at 1 2 3')), 'stuck')
  assert.equal(pathEndOf(err('Timeout', 'Took to long to decide path to goal!')), 'timeout')
  assert.equal(pathEndOf(new Error('took too long to get there')), 'timeout')
  assert.equal(pathEndOf(new Error('sheltered in a sealed pit, staying until morning')), 'sheltered')
  assert.equal(pathEndOf(new Error('something odd')), 'other')
})

test('come: a path stopped by someone else is walked again, up to a limit', () => {
  const s = { end: 'interrupted' as PathEnd, failures: 0, distBefore: 20, distNow: 20 }
  for (let i = 1; i <= COME_LIMITS.maxInterruptions; i++) assert.equal(comeStep({ ...s, interruptions: i }), 'retry', `interruption ${i}`)
  assert.equal(comeStep({ ...s, interruptions: COME_LIMITS.maxInterruptions + 1 }), 'give_up')
})

test('come: a real failure gets another go only when the walk got closer', () => {
  for (const end of ['no_path', 'stuck', 'timeout'] as PathEnd[]) {
    assert.equal(comeStep({ end, interruptions: 0, failures: 1, distBefore: 30, distNow: 12 }), 'retry', `${end}, got closer`)
    assert.equal(comeStep({ end, interruptions: 0, failures: 1, distBefore: 30, distNow: 29.5 }), 'give_up', `${end}, no closer`)
    assert.equal(comeStep({ end, interruptions: 0, failures: COME_LIMITS.maxRetries + 1, distBefore: 30, distNow: 5 }), 'give_up', `${end}, out of tries`)
  }
  assert.equal(comeStep({ end: 'sheltered', interruptions: 0, failures: 1, distBefore: 30, distNow: 5 }), 'give_up')
  assert.equal(comeStep({ end: 'other', interruptions: 0, failures: 1, distBefore: 30, distNow: 5 }), 'give_up')
})

test('come: the reason is plain words and never the pathfinder\'s text', () => {
  const base = { who: 'you', dy: 0, dist: 14.4 }
  const ends: PathEnd[] = ['interrupted', 'no_path', 'stuck', 'timeout', 'sheltered', 'other']
  for (const end of ends) {
    for (const extra of [{}, { dy: 6 }, { dy: -8 }, { walledIn: true }, { walledIn: true, canDig: false }, { inWater: true }]) {
      const t = cantReachText({ ...base, ...extra, end })
      assert.match(t, /^can't reach you/, t)
      assert.doesNotMatch(t, /Path was stopped|goal was not reached|No path to the goal|Thus/i, t)
    }
  }
  assert.match(cantReachText({ ...base, end: 'no_path', dy: 6 }), /up on a ledge I can't climb, about 14 blocks off/)
  assert.match(cantReachText({ ...base, end: 'no_path', dy: -6 }), /down where I can't get without a bad fall/)
  assert.match(cantReachText({ ...base, end: 'stuck', walledIn: true }), /walled in and couldn't dig my way out/)
  assert.match(cantReachText({ ...base, end: 'no_path', walledIn: true, canDig: false }), /not allowed to dig/)
  assert.match(cantReachText({ ...base, end: 'no_path', inWater: true }), /out of the water/)
  assert.match(cantReachText({ ...base, end: 'interrupted' }), /keeps pulling me off the path/)
  assert.match(cantReachText({ ...base, end: 'sheltered' }), /sealed in for the night/)
  assert.match(cantReachText({ ...base, who: 'bob', end: 'no_path', dy: 5 }), /^can't reach bob: bob is up on a ledge/)
})
