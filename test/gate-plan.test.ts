// Passing a gate (src/skills/gatePlan.ts, gate.ts): a wooden door by hand, an iron door by the
// lever on the bot's side and the same lever off again from the other side, on a fake world where
// the levers power the wall block next to the door.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vec3 } from 'vec3'
import { planGatePass, leverSpots, sideOf, type Gate } from '../src/skills/gatePlan.ts'
import { passGate, readGate, rememberGate, knownGate, throughGateToward, installGateWalk, setShellProvider, shellOf, type KnownGate } from '../src/skills/gate.ts'
import { Scope, goto, goals } from '../src/core/index.ts'

// a gate in a wall along x at z = 10: outside is z = 11, inside z = 9 (the yard z 2..9)
const GATE: Gate = { door: { x: 5, y: 65, z: 10 }, outside: { x: 5, y: 65, z: 11 }, inside: { x: 5, y: 65, z: 9 } }
const KG: KnownGate = { ...GATE, box: { x0: 2, z0: 2, x1: 8, z1: 9 } }
const LEVER_IN = { x: 6, y: 66, z: 9 }
const LEVER_OUT = { x: 6, y: 66, z: 11 }

test('lever spots: on the wall columns either side of the door, both heights, per side', () => {
  const s = leverSpots(GATE)
  assert.equal(s.inside.length, 4)
  assert.ok(s.inside.some(p => p.x === 6 && p.y === 66 && p.z === 9))
  assert.ok(s.outside.some(p => p.x === 4 && p.y === 65 && p.z === 11))
  assert.ok(s.inside.every(p => p.z === 9) && s.outside.every(p => p.z === 11))
  // a gate in a wall along z: the spots move along z
  const ew = leverSpots({ door: { x: 0, y: 1, z: 0 }, outside: { x: 1, y: 1, z: 0 }, inside: { x: -1, y: 1, z: 0 } })
  assert.ok(ew.inside.every(p => p.x === -1 && Math.abs(p.z) === 1))
})

test('plan: wooden door by hand; iron door by the lever on its side, shut by the same lever', () => {
  const none = { inside: [], outside: [] }
  assert.deepEqual(planGatePass({ door: { name: 'oak_door', open: false }, levers: none, from: 'outside' }), { ok: true, kind: 'wood', open: { by: 'door' }, close: [{ by: 'door' }], why: 'oak_door: open it, walk through, shut it' })
  assert.equal((planGatePass({ door: { name: 'spruce_door', open: true }, levers: none, from: 'inside' }) as { open: unknown }).open, null)
  const levers = { inside: [{ at: LEVER_IN, on: false }], outside: [{ at: LEVER_OUT, on: false }] }
  const inPlan = planGatePass({ door: { name: 'iron_door', open: false }, levers, from: 'outside' })
  assert.ok(inPlan.ok)
  assert.deepEqual(inPlan.ok && inPlan.open, { by: 'lever', at: LEVER_OUT })
  assert.deepEqual(inPlan.ok && inPlan.close, [{ by: 'lever', at: LEVER_OUT }])
  const outPlan = planGatePass({ door: { name: 'iron_door', open: false }, levers, from: 'inside' })
  assert.deepEqual(outPlan.ok && outPlan.open, { by: 'lever', at: LEVER_IN })
  // left open (the inside lever on): walk through, turn it off
  const left = planGatePass({ door: { name: 'iron_door', open: true }, levers: { ...levers, inside: [{ at: LEVER_IN, on: true }] }, from: 'outside' })
  assert.deepEqual(left.ok && [left.open, left.close], [null, [{ by: 'lever', at: LEVER_IN }]])
  // no lever on its side, no door
  assert.match((planGatePass({ door: { name: 'iron_door', open: false }, levers: { inside: levers.inside, outside: [] }, from: 'outside' }) as { why: string }).why, /no lever on the outside/)
  assert.equal(planGatePass({ door: null, levers: none, from: 'outside' }).ok, false)
  assert.equal(planGatePass({ door: { name: 'cobblestone', open: false }, levers: none, from: 'outside' }).ok, false)
  assert.equal(sideOf({ x: 5.5, z: 9.5 }, KG.box), 'inside')
  assert.equal(sideOf({ x: 5.5, z: 11.5 }, KG.box), 'outside')
})

/**
 * A fake bot at a gate. The door opens by hand (wood) or while either lever is on (iron). Its shut
 * panel is on the door cell's outer edge: from outside the doorway is closed, from inside the bot
 * can stand in it. `reach` is how far the server lets a use go (from the eyes, roughly: the cell
 * middle), `refuse` lists levers that never flip. Walking forward moves the bot to the cell it
 * looked at when nothing is in the way.
 */
function gateWorld (door: 'oak_door' | 'iron_door', o: { leverOut?: boolean, leverIn?: boolean, start?: 'inside' | 'outside', reach?: number, refuse?: string[] } = {}) {
  const state = { open: false, on: new Map<string, boolean>(), uses: [] as string[], refused: [] as string[] }
  const k = (p: { x: number, y: number, z: number }) => `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
  if (o.leverOut !== false) state.on.set(k(LEVER_OUT), false)
  if (o.leverIn !== false) state.on.set(k(LEVER_IN), false)
  const powered = () => [...state.on.values()].some(Boolean)
  const doorOpen = () => door === 'iron_door' ? powered() : state.open
  const start = o.start === 'inside' ? GATE.inside : GATE.outside
  const pos = new Vec3(start.x + 0.5, start.y, start.z + 0.5)
  let dest: Vec3 | null = null
  // z 11 outside, 10 the doorway, 9 and less inside: crossing between 10 and 11 needs the door open
  const crossesPanel = (fromZ: number, toZ: number) => (fromZ >= 11) !== (toZ >= 11)
  const bot = {
    entity: { position: pos },
    blockAt (p: Vec3) {
      const key = k(p)
      if (key === k(GATE.door)) return { name: door, position: p, getProperties: () => ({ open: doorOpen(), half: 'lower' }) }
      if (state.on.has(key)) return { name: 'lever', position: p, getProperties: () => ({ powered: state.on.get(key), face: 'wall' }) }
      return { name: p.z === 10 ? 'cobblestone' : 'air', position: p, getProperties: () => ({}) }
    },
    async activateBlock (b: { name: string, position: Vec3 }) {
      const key = k(b.position)
      const d = Math.hypot(pos.x - (b.position.x + 0.5), pos.z - (b.position.z + 0.5))
      if (d > (o.reach ?? 4.5) || o.refuse?.includes(key)) { state.refused.push(`${b.name}@${key}`); return }
      state.uses.push(`${b.name}@${key}`)
      if (b.name === 'lever') state.on.set(key, !state.on.get(key))
      else if (b.name === 'oak_door') state.open = !state.open
      // an iron door ignores a hand
    },
    async lookAt (p: Vec3) { dest = p },
    setControlState (c: string, v: boolean) {
      if (c !== 'forward' || !v || !dest) return
      const to = { x: Math.floor(dest.x), z: Math.floor(dest.z) }
      if (crossesPanel(Math.floor(pos.z), to.z) && !doorOpen()) return
      pos.x = to.x + 0.5; pos.z = to.z + 0.5
    },
    pathfinder: { setGoal () {}, stop () {}, async goto () {} }
  }
  return { bot, state, doorOpen, pos }
}

const ctxOf = (bot: unknown) => ({ bot, signal: new AbortController().signal })

test('walk in through an iron gate: the outside lever on, through, the same lever off from inside', async () => {
  const w = gateWorld('iron_door')
  const r = await passGate(ctxOf(w.bot), KG, 'inside')
  assert.ok(r.ok, r.why)
  assert.equal(sideOf(w.pos, KG.box), 'inside')
  assert.deepEqual(w.state.uses, ['lever@6,66,11', 'lever@6,66,11'])
  assert.equal(w.doorOpen(), false, 'shut behind it')
})

test('walk out through an iron gate: the inside lever, then off again from outside', async () => {
  const w = gateWorld('iron_door', { start: 'inside' })
  const r = await passGate(ctxOf(w.bot), KG, 'outside')
  assert.ok(r.ok, r.why)
  assert.equal(sideOf(w.pos, KG.box), 'outside')
  assert.deepEqual(w.state.uses, ['lever@6,66,9', 'lever@6,66,9'])
  assert.equal(w.doorOpen(), false)
})

test('an iron gate left open: through, and the lever that was on goes off', async () => {
  const w = gateWorld('iron_door')
  w.state.on.set('6,66,9', true)
  const r = await passGate(ctxOf(w.bot), KG, 'inside')
  assert.ok(r.ok, r.why)
  assert.deepEqual(w.state.uses, ['lever@6,66,9'])
  assert.equal(w.doorOpen(), false)
})

test('a wooden gate: the door by hand both ways', async () => {
  const w = gateWorld('oak_door')
  const r = await passGate(ctxOf(w.bot), KG, 'inside')
  assert.ok(r.ok, r.why)
  assert.deepEqual(w.state.uses, ['oak_door@5,65,10', 'oak_door@5,65,10'])
  assert.equal(w.doorOpen(), false)
})

test('an iron gate with no lever on its side: it says so and stays out', async () => {
  const w = gateWorld('iron_door', { leverOut: false })
  const r = await passGate(ctxOf(w.bot), KG, 'inside')
  assert.equal(r.ok, false)
  assert.match(r.why, /no lever on the outside/)
  assert.deepEqual(w.state.uses, [])
  const facts = readGate(w.bot as never, GATE, 'outside')
  assert.equal(facts.levers.inside.length, 1)
})

test('go_home through the gate: only when home is on the other side of a gate it knows', async () => {
  const store = new Map<string, unknown>()
  const agent = { storage: { get: (key: string) => store.get(key), set: (key: string, v: unknown) => { store.set(key, v) }, delete: (key: string) => { store.delete(key) } } }
  const w = gateWorld('iron_door')
  // no gate known: nothing to do
  assert.equal(await throughGateToward({ ...ctxOf(w.bot), agent: agent as never }, { x: 5, z: 5 }), null)
  rememberGate(agent as never, KG)
  assert.deepEqual(knownGate(agent as never), KG)
  // home outside too: nothing to do
  assert.equal(await throughGateToward({ ...ctxOf(w.bot), agent: agent as never }, { x: 30, z: 30 }), null)
  const r = await throughGateToward({ ...ctxOf(w.bot), agent: agent as never }, { x: 5, z: 5 })
  assert.ok(r?.ok, r?.why ?? "no gate")
  assert.equal(sideOf(w.pos, KG.box), 'inside')
  assert.equal(w.doorOpen(), false)
})

test("the lever behind won't flip from the far side: back into the doorway, flip it there, on in", async () => {
  // the server takes uses within 2 blocks: from inside (z 9) the outside lever is 2.2 off
  const w = gateWorld('iron_door', { reach: 2 })
  const r = await passGate(ctxOf(w.bot), KG, 'inside')
  assert.ok(r.ok, r.why)
  assert.equal(w.doorOpen(), false)
  assert.equal(sideOf(w.pos, KG.box), 'inside')
  assert.deepEqual(w.state.refused, ['lever@6,66,11'])
  assert.deepEqual(w.state.uses, ['lever@6,66,11', 'lever@6,66,11'])
})

test('going out, the door shuts between the doorway and outside: the outside lever opens it, then goes off', async () => {
  const w = gateWorld('iron_door', { reach: 2, start: 'inside' })
  const r = await passGate(ctxOf(w.bot), KG, 'outside')
  assert.ok(r.ok, r.why)
  assert.equal(Math.floor(w.pos.z), 11, 'outside, not in the doorway')
  assert.equal(w.doorOpen(), false)
  // inside lever on, (refused from outside), off from the doorway, outside lever on, out, off
  assert.deepEqual(w.state.uses, ['lever@6,66,9', 'lever@6,66,9', 'lever@6,66,11', 'lever@6,66,11'])
})

test('a lever that never flips back: left open with a note, never left in the doorway; the next pass shuts it', async () => {
  const w = gateWorld('iron_door', { refuse: [] })
  // the outside lever flips on but then refuses every use
  let n = 0
  const act = w.bot.activateBlock.bind(w.bot)
  w.bot.activateBlock = async (b: { name: string, position: Vec3 }) => { if (b.position.z === 11 && n++ > 0) { w.state.refused.push('stuck'); return } return act(b) }
  const r = await passGate(ctxOf(w.bot), KG, 'inside')
  assert.ok(r.ok, r.why)
  assert.match(r.why, /left open/)
  assert.equal(sideOf(w.pos, KG.box), 'inside')
  assert.notEqual(Math.floor(w.pos.z), 10)
  assert.equal(w.doorOpen(), true)
  // next time out: the door stands open, the lever on the outside is next to it then
  w.bot.activateBlock = act
  const out = await passGate(ctxOf(w.bot), KG, 'outside')
  assert.ok(out.ok, out.why)
  assert.equal(w.doorOpen(), false)
})

test('every goto to the other side of the walls goes through the gate first (the path prelude)', async () => {
  const store = new Map<string, unknown>([['base.gate', KG]])
  const agent = { storage: { get: (key: string) => store.get(key), set () {}, delete () {} }, log: { info () {} } }
  const w = gateWorld('iron_door', { start: 'inside' })
  const scope = new Scope('test')
  installGateWalk(agent as never, w.bot as never, scope)
  await goto(w.bot as never, new goals.GoalNear(5, 65, 20, 1), new AbortController().signal)
  assert.equal(Math.floor(w.pos.z), 11, 'out through the gate')
  assert.equal(w.doorOpen(), false)
  assert.deepEqual(w.state.uses, ['lever@6,66,9', 'lever@6,66,9'])
  // a walk on the same side doesn't touch the gate
  await goto(w.bot as never, new goals.GoalNear(20, 65, 20, 1), new AbortController().signal)
  assert.equal(w.state.uses.length, 2)
  scope.dispose()
})

test('the shell: wall, lip, gate and levers are no-break and no-place for the local planner', () => {
  const agent = {}
  const off = setShellProvider(agent, () => ({ block: new Set(['5,65,10', '5,66,10', '6,66,10']), place: new Set(['5,65,11']) }))
  const sh = shellOf(agent, 1)
  assert.ok(sh.block.has('6,66,10') && sh.place.has('5,65,11'))
  off()
  assert.equal(shellOf(agent, 2).block.size, 0)
})
