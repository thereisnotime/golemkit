// Reconnect backoff: healthy sessions reset, flapping and an unreachable server keep growing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planReconnect, reconnectSettings, reconnectLine, growWait, RECONNECT_DEFAULTS, RECONNECT_INITIAL, type ReconnectState, type ReconnectSettings } from '../src/core/reconnectPlan.ts'
import { resolveRetry } from '../src/core/retry.ts'

const mid = () => 0.5 // no jitter
const s: ReconnectSettings = { ...RECONNECT_DEFAULTS, jitter: 0 }

type Wait = Extract<ReturnType<typeof planReconnect>, { action: 'wait' }>
function wait (d: ReturnType<typeof planReconnect>): Wait {
  assert.equal(d.action, 'wait')
  return d as Wait
}

/** Sessions of `sessionMs` each, reconnecting after the planned wait; returns every decision. */
function run (n: number, sessionMs: number | null, settings = s, start: ReconnectState = RECONNECT_INITIAL): Wait[] {
  let st = start
  let t = 1_000_000
  const out: Wait[] = []
  for (let i = 0; i < n; i++) {
    const spawnedAt = sessionMs === null ? null : t
    t += sessionMs ?? 5000
    const d = wait(planReconnect(st, { spawnedAt, endedAt: t }, settings, mid))
    out.push(d)
    st = d.state
    t += d.waitMs
  }
  return out
}

test('a healthy session waits baseMs and starts the backoff over', () => {
  const short = run(4, 50_000)
  const last = short.at(-1)!.state
  assert.ok(last.attempts === 4)
  const d = wait(planReconnect(last, { spawnedAt: 0, endedAt: 600_000 }, s, mid))
  assert.equal(d.kind, 'normal')
  assert.equal(d.healthy, true)
  assert.equal(d.attempt, 1)
  assert.equal(d.waitMs, s.baseMs)
  assert.deepEqual(d.state.recent, [600_000])
})

test('short sessions do not reset: the wait keeps growing (the flapping night)', () => {
  // dropped about once a minute: the old 60 s rule reset after each; now it grows to maxMs
  const ds = run(12, 55_000)
  for (let i = 1; i < ds.length; i++) assert.ok(ds[i]!.waitMs >= ds[i - 1]!.waitMs, `wait ${i} grew`)
  assert.equal(ds[0]!.waitMs, s.baseMs)
  assert.equal(ds[0]!.kind, 'normal')
  assert.ok(ds.some(d => d.kind === 'flapping'), 'flapping detected')
  assert.equal(ds.at(-1)!.waitMs, s.maxMs)
  assert.equal(ds.at(-1)!.attempt, 12)
})

test('more reconnects than flapLimit in the window back off harder than plain growth', () => {
  const ds = run(5, 55_000)
  const d = ds[3]! // 4th reconnect in the window, limit 3
  assert.equal(d.kind, 'flapping')
  assert.equal(d.recent, 4)
  assert.ok(d.waitMs > s.baseMs * 2 ** 3, `${d.waitMs} more than the normal step`)
  // with a high limit the same sessions are only normal growth
  const calm = run(5, 55_000, { ...s, flapLimit: 100 })
  assert.ok(calm.every(x => x.kind === 'normal'))
  assert.equal(calm[3]!.waitMs, s.baseMs * 2 ** 3)
})

test('the flap window slides: old reconnects drop out', () => {
  const st: ReconnectState = { attempts: 2, steps: 1, offline: 0, recent: [0, 1000, 2000, 3000] }
  const d = wait(planReconnect(st, { spawnedAt: 3_000_000, endedAt: 3_060_000 }, s, mid))
  assert.equal(d.recent, 1)
  assert.equal(d.kind, 'normal')
})

test('server unreachable: own streak from offlineBaseMs up to offlineMaxMs', () => {
  const ds = run(12, null)
  assert.ok(ds.every(d => d.kind === 'offline'))
  assert.equal(ds[0]!.waitMs, s.offlineBaseMs)
  assert.equal(ds[1]!.waitMs, s.offlineBaseMs * 2)
  for (let i = 1; i < ds.length; i++) assert.ok(ds[i]!.waitMs >= ds[i - 1]!.waitMs)
  assert.equal(ds.at(-1)!.waitMs, s.offlineMaxMs)
  assert.equal(ds.at(-1)!.attempt, 12)
  // getting in again ends the offline streak
  const back = wait(planReconnect(ds.at(-1)!.state, { spawnedAt: 0, endedAt: 600_000 }, s, mid))
  assert.equal(back.kind, 'normal')
  assert.equal(back.state.offline, 0)
})

test('disabled: stop instead of waiting', () => {
  const d = planReconnect(RECONNECT_INITIAL, { spawnedAt: 0, endedAt: 1000 }, { ...s, enabled: false })
  assert.equal(d.action, 'stop')
  assert.equal(reconnectSettings(false).enabled, false)
  assert.equal(resolveRetry({ retry: { reconnect: { enabled: false } } }, {}).reconnect.enabled, false)
  assert.equal(resolveRetry({}, { MC_RECONNECT: 'off' }).reconnect.enabled, false)
})

test('jitter stays within +-jitter of the planned step', () => {
  const j = 0.25
  assert.equal(growWait(10_000, 900_000, 2, 0, j, () => 0), 7500)
  assert.equal(growWait(10_000, 900_000, 2, 0, j, () => 1), 12_500)
  for (let i = 0; i < 200; i++) {
    const w = growWait(10_000, 900_000, 2, 3, j, Math.random)
    assert.ok(w >= 60_000 && w <= 100_000, String(w))
  }
  const capped = growWait(10_000, 900_000, 2, 30, j, () => 1)
  assert.equal(capped, 1_125_000)
})

test('settings: defaults, bad values fall back, caps never below bases, env and profile layers', () => {
  assert.deepEqual(reconnectSettings(undefined), RECONNECT_DEFAULTS)
  const r = reconnectSettings({ baseMs: 60_000, maxMs: 1000, jitter: 5, flapLimit: 'x' })
  assert.equal(r.baseMs, 60_000)
  assert.equal(r.maxMs, 60_000)
  assert.equal(r.jitter, RECONNECT_DEFAULTS.jitter)
  assert.equal(r.flapLimit, RECONNECT_DEFAULTS.flapLimit)
  const layered = resolveRetry({ retry: { reconnect: { healthyMs: 120_000 } } }, { MC_RECONNECT_DELAY_MS: '5000', MC_RECONNECT_MAX_MS: '600000' })
  assert.equal(layered.reconnect.baseMs, 5000)
  assert.equal(layered.reconnect.maxMs, 600_000)
  assert.equal(layered.reconnect.healthyMs, 120_000)
  assert.equal(layered.reconnect.enabled, true)
})

test('reconnectLine says why and the attempt', () => {
  const [, , , flap] = run(4, 55_000)
  assert.match(reconnectLine(flap!, 'kicked', s), /^disconnected \(kicked\), reconnecting in \d+(s|m)\S*: flapping: 4 reconnects in 30 min \(attempt 4\)$/)
  const [off] = run(1, null)
  assert.match(reconnectLine(off!, 'connect ECONNREFUSED', s), /server unreachable \(attempt 1\)/)
  const [first] = run(1, 600_000)
  assert.match(reconnectLine(first!, undefined, s), /reconnecting in 10s: after a healthy session$/)
})
