// Walking through a base's gate: the one place that opens a door (or flips an iron door's lever),
// walks through and shuts it behind the bot. The decisions are in gatePlan.ts (pure); this reads
// the door and the levers next to it, runs the plan and remembers the base's gate. Every walk to
// a fixed point goes through here first (installGateWalk, the path prelude in helpers.ts goto):
// when the point is on the other side of the walls it goes in or out through the gate, so neither
// the pathfinder nor the local planner ever has to get through the wall itself. They may not
// either: the base's shell (walls, lip, gate, levers; shellOf) is no-break and no-place for both
// once the gate is known.
import type { Bot } from 'mineflayer'
import type { Agent, Scope as ScopeT } from '../core/index.ts'
import { sleep, checkAborted, goals, baseAnchored, setPathPrelude } from '../core/index.ts'
import { vec, gotoWithin } from './world.ts'
import { planGatePass, leverSpots, useAt, sideOf, type Gate, type GateFacts, type GateUse, type GP } from './gatePlan.ts'

const GATE_KEY = 'base.gate'
baseAnchored({ keys: [GATE_KEY] })

/** A base's gate with the interior box it lets into (columns, inclusive). */
export interface KnownGate extends Gate { box: { x0: number, z0: number, x1: number, z1: number } }

/** The gate base projects last saw at the base, or null. */
export function knownGate (agent: Pick<Agent, 'storage'>): KnownGate | null {
  try { return agent.storage.get<KnownGate>(GATE_KEY) ?? null } catch { return null }
}

/** Remembers the base's gate (only written when it changed). */
export function rememberGate (agent: Pick<Agent, 'storage'>, g: KnownGate | null): void {
  const old = knownGate(agent)
  if (JSON.stringify(old) === JSON.stringify(g)) return
  if (g) agent.storage.set(GATE_KEY, g)
  else agent.storage.delete(GATE_KEY)
}

type GateCtx = { bot: unknown, signal: AbortSignal }

const props = (bot: Bot, p: GP) => (bot.blockAt(vec(bot, p.x, p.y, p.z))?.getProperties() ?? {}) as { open?: boolean | string, powered?: boolean | string }
const truthy = (v: unknown) => v === true || v === 'true'

/** The door and the levers next to it, as the planner wants them. */
export function readGate (bot: Bot, g: Gate, from: 'inside' | 'outside'): GateFacts {
  const d = bot.blockAt(vec(bot, g.door.x, g.door.y, g.door.z))
  const spots = leverSpots(g)
  const levers = (ps: GP[]) => ps.flatMap(at => bot.blockAt(vec(bot, at.x, at.y, at.z))?.name === 'lever' ? [{ at, on: truthy(props(bot, at).powered) }] : [])
  return {
    door: d ? { name: d.name, open: truthy(props(bot, g.door).open) } : null,
    levers: { inside: levers(spots.inside), outside: levers(spots.outside) },
    from
  }
}

/** Still open (a door) or on (a lever). */
const stillOn = (bot: Bot, g: Gate, u: GateUse) => { const p = props(bot, useAt(u, g)); return u.by === 'door' ? truthy(p.open) : truthy(p.powered) }

/** Uses the door or lever; true when its state changed (the server may refuse a use from too far). */
async function use (bot: Bot, g: Gate, u: GateUse, signal: AbortSignal): Promise<boolean> {
  const p = useAt(u, g)
  const b = bot.blockAt(vec(bot, p.x, p.y, p.z))
  if (!b) return false
  const before = stillOn(bot, g, u)
  await bot.activateBlock(b).catch(() => {})
  await sleep(300, signal)
  return stillOn(bot, g, u) !== before
}

const cellOf = (bot: Bot) => { const p = bot.entity.position; return { x: Math.floor(p.x), z: Math.floor(p.z) } }
const inCell = (bot: Bot, c: GP) => { const h = cellOf(bot); return h.x === c.x && h.z === c.z }

/** Steps (and hops) into a neighbouring cell; true when it got there in `ms`. */
async function stepTo (bot: Bot, c: GP, signal: AbortSignal, ms = 3000): Promise<boolean> {
  if (inCell(bot, c)) return true
  await bot.lookAt(vec(bot, c.x + 0.5, c.y + 1.6, c.z + 0.5), true)
  bot.setControlState('forward', true)
  bot.setControlState('jump', true)
  try {
    for (let t = 0; t < ms && !inCell(bot, c); t += 100) await sleep(100, signal)
    bot.setControlState('jump', false)
    // settle in the middle of the cell, not on its edge
    await sleep(150, signal)
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('jump', false)
  }
  return inCell(bot, c)
}

/**
 * Walks through the gate to `to` (inside or outside): to the spot in front of it first, then
 * opens it (the door by hand, an iron door by the lever on its side), steps (and hops) through and
 * shuts it behind (the door again, or the lever(s) back off from the other side). True when it
 * ends up on that side.
 */
export async function passGate (ctx: GateCtx, g: KnownGate, to: 'inside' | 'outside', o: { approachMs?: number } = {}): Promise<{ ok: boolean, why: string }> {
  const bot = ctx.bot as Bot
  // the doorway is outside the box but not outside the walls
  const on = () => inCell(bot, g.door) ? 'doorway' : sideOf(bot.entity.position, g.box)
  if (on() === to) return { ok: true, why: `already ${to}` }
  const from = to === 'inside' ? g.outside : g.inside
  const target = to === 'inside' ? g.inside : g.outside
  const near = () => { const p = bot.entity.position; return Math.hypot(p.x - (from.x + 0.5), p.z - (from.z + 0.5)) <= 1.5 }
  if (!near()) await gotoWithin(bot, new goals.GoalXZ(from.x, from.z), ctx.signal, o.approachMs ?? 45_000).catch(() => { checkAborted(ctx.signal) })
  if (!near()) return { ok: false, why: `couldn't get to the gate at ${from.x} ${from.y} ${from.z}` }
  const plan = planGatePass(readGate(bot, g, to === 'inside' ? 'outside' : 'inside'))
  if (!plan.ok) return { ok: false, why: plan.why }
  if (plan.open) await use(bot, g, plan.open, ctx.signal)
  // the floor on the other side can be a block above: stepTo hops
  await stepTo(bot, target, ctx.signal)
  if (on() !== to) {
    // didn't get through (the door didn't open): out of the doorway, back where it came from
    if (inCell(bot, g.door)) await stepTo(bot, from, ctx.signal)
    return { ok: false, why: `didn't get ${to} through the gate (${plan.why})` }
  }
  // shut it behind: the door if it is still open, each lever that is still on
  const notes: string[] = []
  for (const u of plan.close) {
    if (!stillOn(bot, g, u) || await use(bot, g, u, ctx.signal)) continue
    if (u.by !== 'lever') { notes.push('the door would not shut'); continue }
    notes.push(await reachBack(bot, g, u, from, target, ctx.signal))
  }
  // never left standing in the doorway
  if (inCell(bot, g.door) && !await stepTo(bot, target, ctx.signal)) await stepTo(bot, from, ctx.signal)
  const ok = on() === to
  const note = notes.filter(Boolean).join('; ')
  return { ok, why: `${ok ? `${to} through the gate` : `didn't get ${to} through the gate`} (${plan.why})${note ? `; ${note}` : ''}` }
}

/**
 * The lever it opened with, now on the far side, wouldn't flip from where it stands (the server
 * refused the use, or out of reach): back into the doorway and flip it from there. When the door
 * then shuts between it and where it was going, the lever on this side opens it again for the step
 * out, and goes off from right next to it. If even that fails the gate is left open (the next pass
 * sees the lever on and turns it off from its own side). Returns a note, '' when it is shut.
 */
async function reachBack (bot: Bot, g: Gate, far: GateUse & { by: 'lever' }, from: GP, target: GP, signal: AbortSignal): Promise<string> {
  const here = from === g.inside ? 'outside' : 'inside'
  if (!await stepTo(bot, g.door, signal)) return 'the lever behind would not flip and the doorway was out of reach: the gate is left open'
  if (!await use(bot, g, far, signal) && stillOn(bot, g, far)) {
    await stepTo(bot, target, signal)
    return 'the lever behind would not flip, even from the doorway: the gate is left open'
  }
  if (await stepTo(bot, target, signal, 1500)) return ''
  // the shut door is between it and where it was going: this side's lever opens it, then goes off from next to it
  const near = readGate(bot, g, here).levers[here][0]
  if (!near) { await stepTo(bot, from, signal); return `shut behind it, but no lever on the ${here} side to get out of the doorway: back ${here === 'inside' ? 'outside' : 'inside'}` }
  const u = { by: 'lever' as const, at: near.at }
  await use(bot, g, u, signal)
  if (!await stepTo(bot, target, signal)) { await stepTo(bot, from, signal); return 'stuck in the doorway, stepped back' }
  if (stillOn(bot, g, u)) await use(bot, g, u, signal)
  return stillOn(bot, g, u) ? 'the gate is left open' : ''
}

/**
 * Before a walk to `dest`: when the base's gate is known, `dest` is inside the walls and the bot
 * isn't, it goes in through the gate (or out, the other way round). Null when no gate is in the
 * way; a failure is the caller's to fall back from (the pathfinder digs through the wall).
 */
export async function throughGateToward (ctx: GateCtx & { agent: Pick<Agent, 'storage'> }, dest: { x: number, y?: number, z: number }, o: { approachMs?: number } = {}): Promise<{ ok: boolean, why: string } | null> {
  const g = knownGate(ctx.agent)
  if (!g) return null
  const bot = ctx.bot as Bot
  const p = bot.entity.position
  // only at the gate's level: down its mine or up on the wall the walk is the pathfinder's
  if (Math.abs(p.y - g.door.y) > 4 || (dest.y !== undefined && Math.abs(dest.y - g.door.y) > 6)) return null
  const want = sideOf(dest, g.box)
  const at = inCell(bot, g.door) ? 'doorway' : sideOf(p, g.box)
  if (at === want) return null
  return passGate(ctx, g, want, o)
}

/**
 * Every walk to a fixed point first goes through the gate when the point is on the other side of
 * the walls (the path prelude in helpers.ts goto). Undone when the scope is disposed.
 */
export function installGateWalk (agent: Agent, bot: Bot, scope: ScopeT): void {
  scope.add(setPathPrelude(bot, async (target, signal) => {
    const r = await throughGateToward({ bot, signal, agent }, target)
    if (r) agent.log?.info?.(`gate: ${r.why}`)
  }))
}

// ------------------------------------------------------------------ the shell

/** The base's shell: blocks the pathfinder and the local planner never break or place in (wall, lip, gate, levers) and cells they never place in (the gate's steps). */
export interface Shell { block: Set<string>, place: Set<string> }
const EMPTY: Shell = { block: new Set(), place: new Set() }
const shellProviders = new WeakMap<object, () => Shell>()
const shellCache = new WeakMap<object, { at: number, shell: Shell }>()

/** Base projects say where the shell is (recomputed at most every 30 s). */
export function setShellProvider (agent: object, fn: () => Shell): () => void {
  shellProviders.set(agent, fn)
  shellCache.delete(agent)
  return () => { if (shellProviders.get(agent) === fn) { shellProviders.delete(agent); shellCache.delete(agent) } }
}

/** The base's shell now (empty without a base or a known gate). */
export function shellOf (agent: object, now = Date.now()): Shell {
  const c = shellCache.get(agent)
  if (c && now - c.at < 30_000) return c.shell
  let shell = EMPTY
  try { shell = shellProviders.get(agent)?.() ?? EMPTY } catch {}
  shellCache.set(agent, { at: now, shell })
  return shell
}
