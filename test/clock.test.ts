// The stopped-clock detector (src/core/clock.ts): a server with the day/night cycle off.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clockStalled, timeFrozen, dawnComes, clockSettings, CLOCK_DEFAULTS, type ClockSample } from '../src/core/clock.ts'
import type { WorldTime } from '../src/core/adapter.ts'
import { nightThatEnds, clockStopped, nightByClock } from '../src/skills/daylight.ts'

/** Samples every `stepS` seconds for `forS`, the clock running at `rate` ticks a second. */
const run = (forS: number, rate: number, o: { stepS?: number, t0?: number, at0?: number } = {}): ClockSample[] => {
  const out: ClockSample[] = []
  const step = o.stepS ?? 5
  for (let s = 0; s <= forS; s += step) out.push({ at: (o.at0 ?? 1_000_000) + s * 1000, ticks: (o.t0 ?? 18_000) + Math.round(s * rate) })
  return out
}
const end = (xs: ClockSample[]) => xs[xs.length - 1]!.at

test('clockStalled: a clock standing still for the window is stopped; a running or slow one is not', () => {
  const still = run(120, 0)
  assert.equal(clockStalled(still, end(still)), true)
  const short = run(60, 0)
  assert.equal(clockStalled(short, end(short)), false, 'not a full window yet')
  assert.equal(clockStalled(short, end(short), { windowS: 30 }), true)
  const running = run(300, 20)
  assert.equal(clockStalled(running, end(running)), false)
  // a lagging server at 5 TPS runs the clock at a quarter: slow, not stopped
  const lag = run(300, 5)
  assert.equal(clockStalled(lag, end(lag)), false)
  // nothing or one sample says nothing
  assert.equal(clockStalled([], 0), false)
  assert.equal(clockStalled([{ at: 0, ticks: 0 }], 200_000), false)
  // old samples say nothing about now
  assert.equal(clockStalled(still, end(still) + 10 * 60_000), false)
})

test('clockStalled: a jump backwards or a /time set starts the window again', () => {
  const before = run(200, 0, { t0: 18_000 })
  // /time set day: 6000 ticks later on the same day, then still again
  const after = run(60, 0, { t0: 30_000, at0: end(before) + 5000 })
  assert.equal(clockStalled([...before, ...after], end(after)), false, 'only 60 s since the jump')
  const after2 = run(120, 0, { t0: 30_000, at0: end(before) + 5000 })
  assert.equal(clockStalled([...before, ...after2], end(after2)), true)
  const back = run(60, 0, { t0: 1000, at0: end(before) + 5000 })
  assert.equal(clockStalled([...before, ...back], end(back)), false)
})

const agentWith = (time: () => WorldTime | null, settings: Record<string, unknown> = {}) => ({ adapter: { time }, settings })

test('timeFrozen: the adapter flag, else its own samples; dawnComes is the opposite; clock.detectFrozen off', () => {
  const night: WorldTime = { timeOfDay: 18_000, day: 3, isDay: false, isNight: true }
  assert.equal(timeFrozen(agentWith(() => ({ ...night, frozen: true }))), true)
  assert.equal(dawnComes(agentWith(() => ({ ...night, frozen: true }))), false)
  assert.equal(timeFrozen(agentWith(() => ({ ...night, frozen: true }), { clock: { detectFrozen: false } })), false)
  assert.equal(timeFrozen(agentWith(() => null)), false)
  assert.equal(timeFrozen({ adapter: {} }), false)
  // no flag: a clock that stands still for frozenAfterS is stopped
  const a = agentWith(() => night)
  let now = 5_000_000
  assert.equal(timeFrozen(a, now), false)
  for (let i = 0; i < 18; i++) { now += 5000; timeFrozen(a, now) }
  assert.equal(timeFrozen(a, now + 5000), true)
  assert.equal(dawnComes(a, now + 5000), false)
  // a running clock is not
  let t = 0
  const b = agentWith(() => ({ ...night, timeOfDay: (18_000 + t) % 24_000 }))
  now = 5_000_000
  for (let i = 0; i < 40; i++) { now += 5000; t += 100; timeFrozen(b, now) }
  assert.equal(timeFrozen(b, now + 5000), false)
  assert.equal(dawnComes(b, now + 5000), true)
  // a shorter window from the settings
  const c = agentWith(() => night, { clock: { frozenAfterS: 20 } })
  now = 5_000_000
  for (let i = 0; i < 5; i++) { now += 5000; timeFrozen(c, now) }
  assert.equal(timeFrozen(c, now + 5000), true)
})

test('clockSettings: defaults, bad values keep them', () => {
  assert.deepEqual(clockSettings(undefined), CLOCK_DEFAULTS)
  assert.deepEqual(clockSettings({ frozenAfterS: 3, detectFrozen: 'no' }), CLOCK_DEFAULTS)
  assert.equal(clockSettings({ frozenAfterS: 120 }).frozenAfterS, 120)
})

test('nightThatEnds (skills/daylight.ts): a night with the daylight cycle off does not count', () => {
  const bot = (timeOfDay: number, doDaylightCycle: boolean | null) => ({ time: { timeOfDay, doDaylightCycle } }) as never
  assert.equal(nightThatEnds(bot(18_000, true)), true)
  assert.equal(nightThatEnds(bot(18_000, null)), true, 'before the first time packet')
  assert.equal(nightThatEnds(bot(18_000, false)), false)
  assert.equal(clockStopped(bot(6000, false)), true)
  assert.equal(nightThatEnds(bot(6000, true)), false)
  assert.equal(nightByClock(bot(18_000, false)), true)
  // the agent's own samples when the game does not say
  const agent = { adapter: { time: () => ({ timeOfDay: 18_000, day: 1, isDay: false, isNight: true, frozen: true }) } }
  assert.equal(nightThatEnds(bot(18_000, null), agent), false)
})
