// Walking through a base's gate: the one place that opens a door (or flips an iron door's lever),
// walks through and shuts it behind the bot. The decisions are in gatePlan.ts (pure); this reads
// the door and the levers next to it, runs the plan and remembers the base's gate so go_home can
// use it too. Base projects call passGate for their inside stages; go_home calls homeGate first
// when home is inside the walls and the bot isn't.
import type { Bot } from 'mineflayer'
import type { Agent } from '../core/index.ts'
import { sleep, checkAborted, goals, baseAnchored } from '../core/index.ts'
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

async function use (bot: Bot, g: Gate, u: GateUse, signal: AbortSignal): Promise<void> {
  const p = useAt(u, g)
  const b = bot.blockAt(vec(bot, p.x, p.y, p.z))
  if (!b) return
  await bot.activateBlock(b).catch(() => {})
  await sleep(300, signal)
}

/**
 * Walks through the gate to `to` (inside or outside): to the spot in front of it first, then
 * opens it (the door by hand, an iron door by the lever on its side), steps (and hops) through and
 * shuts it behind (the door again, or the lever(s) back off from the other side). True when it
 * ends up on that side.
 */
export async function passGate (ctx: GateCtx, g: KnownGate, to: 'inside' | 'outside', o: { approachMs?: number } = {}): Promise<{ ok: boolean, why: string }> {
  const bot = ctx.bot as Bot
  const on = () => sideOf(bot.entity.position, g.box)
  if (on() === to) return { ok: true, why: `already ${to}` }
  const from = to === 'inside' ? g.outside : g.inside
  const target = to === 'inside' ? g.inside : g.outside
  const near = () => { const p = bot.entity.position; return Math.hypot(p.x - (from.x + 0.5), p.z - (from.z + 0.5)) <= 1.5 }
  if (!near()) await gotoWithin(bot, new goals.GoalXZ(from.x, from.z), ctx.signal, o.approachMs ?? 45_000).catch(() => { checkAborted(ctx.signal) })
  if (!near()) return { ok: false, why: `couldn't get to the gate at ${from.x} ${from.y} ${from.z}` }
  const plan = planGatePass(readGate(bot, g, to === 'inside' ? 'outside' : 'inside'))
  if (!plan.ok) return { ok: false, why: plan.why }
  if (plan.open) await use(bot, g, plan.open, ctx.signal)
  await bot.lookAt(vec(bot, target.x + 0.5, target.y + 1.6, target.z + 0.5), true)
  // the floor on the other side can be a block above: jump while walking through
  bot.setControlState('forward', true)
  bot.setControlState('jump', true)
  try {
    for (let i = 0; i < 30 && on() !== to; i++) await sleep(100, ctx.signal)
    bot.setControlState('jump', false)
    await sleep(250, ctx.signal)
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('jump', false)
  }
  // shut it behind: the door if it is still open, each lever that is still on
  for (const u of plan.close) {
    const p = useAt(u, g)
    const still = u.by === 'door' ? truthy(props(bot, p).open) : truthy(props(bot, p).powered)
    if (still) await use(bot, g, u, ctx.signal)
  }
  const ok = on() === to
  return { ok, why: ok ? `${to} through the gate (${plan.why})` : `didn't get ${to} through the gate (${plan.why})` }
}

/**
 * Before a walk to `dest`: when the base's gate is known, `dest` is inside the walls and the bot
 * isn't, it goes in through the gate (or out, the other way round). Null when no gate is in the
 * way; a failure is the caller's to fall back from (the pathfinder digs through the wall).
 */
export async function throughGateToward (ctx: GateCtx & { agent: Pick<Agent, 'storage'> }, dest: { x: number, z: number }, o: { approachMs?: number } = {}): Promise<{ ok: boolean, why: string } | null> {
  const g = knownGate(ctx.agent)
  if (!g) return null
  const bot = ctx.bot as Bot
  const want = sideOf(dest, g.box)
  if (sideOf(bot.entity.position, g.box) === want) return null
  return passGate(ctx, g, want, o)
}
