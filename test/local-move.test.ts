// Wiring of the local planner (src/skills/localMove.ts): the pathfinder's fallback in goto
// (helpers.ts) and reading a pathfinder goal's target.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { goto, gotoTimed, setPathFailHandler, goals, NO_PROGRESS_MS } from '../src/adapters/minecraft-java/helpers.ts'
import { goalTarget } from '../src/skills/localMove.ts'

/** A bot whose pathfinder always fails (or settles at once) and which moves only when told. */
function fakeBot (fails: 'noPath' | 'empty' | 'hang', moveBy = 0): any {
  const pos = { x: 0.5, y: 64, z: 0.5 }
  return {
    entity: { position: pos },
    pathfinder: {
      goto: () => {
        pos.x += moveBy
        if (fails === 'noPath') return Promise.reject(Object.assign(new Error('No path to the goal!'), { name: 'NoPath' }))
        if (fails === 'empty') return Promise.resolve()
        return new Promise(() => {})
      },
      stop () {},
      setGoal () {}
    }
  }
}

test('goto: no path and the bot never moved: the fallback runs; reached counts as arrived', async () => {
  const bot = fakeBot('noPath')
  const calls: string[] = []
  const off = setPathFailHandler(bot, async (_g, _s, err) => { calls.push(err.name); return 'reached' })
  await goto(bot, new goals.GoalBlock(10, 64, 0), new AbortController().signal)
  assert.deepEqual(calls, ['NoPath'])
  off()
  await assert.rejects(goto(bot, new goals.GoalBlock(10, 64, 0), new AbortController().signal), /No path/)
})

test('goto: the fallback gets nowhere: the pathfinder error stands', async () => {
  const bot = fakeBot('noPath')
  setPathFailHandler(bot, async () => 'no')
  await assert.rejects(goto(bot, new goals.GoalBlock(10, 64, 0), new AbortController().signal), /No path/)
})

test('goto: a bot that moved on the way is not stuck: no fallback', async () => {
  const bot = fakeBot('noPath', 5)
  let called = false
  setPathFailHandler(bot, async () => { called = true; return 'reached' })
  await assert.rejects(goto(bot, new goals.GoalBlock(10, 64, 0), new AbortController().signal))
  assert.equal(called, false)
})

test('goto: an empty path that stops short of the goal counts as stuck', async () => {
  const bot = fakeBot('empty')
  let called = false
  setPathFailHandler(bot, async () => { called = true; return 'reached' })
  await goto(bot, new goals.GoalBlock(10, 64, 0), new AbortController().signal)
  assert.equal(called, true)
})

test('gotoTimed: stalled for the whole time without moving: the fallback runs on the caller\'s signal', async () => {
  const bot = fakeBot('hang')
  let aborted: boolean | null = null
  setPathFailHandler(bot, async (_g, signal) => { aborted = signal.aborted; return 'reached' })
  await gotoTimed(bot, new goals.GoalBlock(10, 64, 0), new AbortController().signal, 50)
  assert.equal(aborted, false)
})

test('goto: a walk that hangs without getting closer, even after wandering off, hands over to the fallback', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const bot = fakeBot('hang', 6) // wandered 6 blocks (more than "not moved"), then wedged
  const calls: string[] = []
  setPathFailHandler(bot, async (_g, _s, err) => { calls.push(err.name); return 'reached' })
  const p = goto(bot, new goals.GoalBlock(40, 64, 0), new AbortController().signal)
  for (let i = 0; i < NO_PROGRESS_MS / 1000 + 5; i++) { t.mock.timers.tick(1000); await Promise.resolve() }
  t.mock.timers.tick(2500) // gotoOnce's grace before it clears a wedged goal
  await p
  assert.deepEqual(calls, ['NoProgress'])
})

test('goalTarget: block, near (range), xz (current height), place goals; follow goals have none', () => {
  const here = { x: 0, y: 64, z: 0 }
  assert.deepEqual(goalTarget(new goals.GoalBlock(3, 70, -2), here), { at: { x: 3, y: 70, z: -2 }, range: 0 })
  assert.deepEqual(goalTarget(new goals.GoalNear(3, 70, -2, 2), here), { at: { x: 3, y: 70, z: -2 }, range: 2 })
  assert.deepEqual(goalTarget(new goals.GoalNearXZ(30, -20, 4), here), { at: { x: 30, y: 64, z: -20 }, range: 4 })
  assert.equal(goalTarget({ entity: {} }, here), null)
})
