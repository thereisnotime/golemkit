// Out of deep water to a shore beyond the local planner's window (movement). shorePlan.ts finds the
// nearest way out along the surface; this swims there at the surface (jump held, the head out of
// the water, so the air lasts) and hands the climb out to the local planner (localMove: onto a
// one-block bank, digging a step into a steeper one, or a block placed in the water to step up on).
// The air reflex (air.ts) uses it once its own window shows no way out.
import type { Bot } from 'mineflayer'
import { fmtPos, sleep, checkAborted, getAir, headInWater, oxygen } from '../core/index.ts'
import type { ActionContext } from '../core/index.ts'
import { planShore, type ShorePlan } from './shorePlan.ts'
import { cellsHere, feetCell, localMove, settingsOf, optionsHere } from './localMove.ts'
import { inWater } from './navigation.ts'
import { drive, halt } from './steer.ts'
import type { V } from './localPlan.ts'

type ShoreCtx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log'>

const PLANNED = { unguarded: 'shorePlan planned the swim' }
/** Back up for air below this (of 20) on the swim. */
const LOW_AIR = 8
/** Exits tried before giving up (one that fails is skipped next time). */
const TRIES = 3

/** The search radii to try, widest last: `radius`, then doubled up to `max`. Pure. */
export function shoreRadii (radius: number, max = 128): number[] {
  const out: number[] = []
  for (let r = Math.max(8, Math.round(radius)); ; r *= 2) {
    out.push(Math.min(r, max))
    if (r >= max) break
  }
  return out
}

/** Plans the way out from where the bot is, widening the search until something turns up. */
export function shoreHere (bot: Bot, ctx: ShoreCtx, radius: number, skip?: ReadonlySet<string>): ShorePlan {
  const s = settingsOf(ctx.agent)
  const o = optionsHere(bot, ctx.agent, s)
  const cell = cellsHere(bot, ctx.agent)
  const f = feetCell(bot)
  let plan: ShorePlan | null = null
  for (const r of shoreRadii(radius)) {
    plan = planShore({ start: { x: f.x, y: f.y, z: f.z }, cell, radius: r, canDig: o.canDig, blocks: o.blocks, digCapMs: o.digCapMs, skip })
    if (plan.ok || plan.surface === null) break
  }
  return plan!
}

/** Swims along `route` at the surface, cell to cell. False when it stops making headway. */
async function swimRoute (ctx: ShoreCtx, route: V[]): Promise<boolean> {
  const { bot, signal } = ctx
  let i = 0
  let best = Infinity
  let stall = Date.now()
  try {
    while (i < route.length) {
      checkAborted(signal)
      if (headInWater(bot) && oxygen(bot) < LOW_AIR) {
        halt(bot)
        await getAir(bot, signal, { maxMs: 15_000 })
      }
      const p = bot.entity.position
      // aim a few cells ahead (the route has no corners to cut: diagonals never do)
      while (i < route.length - 1 && Math.hypot(route[i]!.x + 0.5 - p.x, route[i]!.z + 0.5 - p.z) < 1.2) i++
      const t = route[Math.min(route.length - 1, i + 1)]!
      const dx = t.x + 0.5 - p.x; const dz = t.z + 0.5 - p.z
      const left = Math.hypot(route[route.length - 1]!.x + 0.5 - p.x, route[route.length - 1]!.z + 0.5 - p.z)
      if (i >= route.length - 1 && left < 0.6) break
      if (left < best - 0.5) { best = left; stall = Date.now() }
      if (Date.now() - stall > 8000) return false
      // mineflayer yaw: 0 faces -z, turning toward -x
      await bot.look(Math.atan2(-dx, -dz), 0, true)
      drive(bot, { forward: true, jump: true, sprint: false }, PLANNED)
      await sleep(100, signal)
    }
    return true
  } finally {
    halt(bot)
  }
}

export interface ShoreResult { ok: boolean, message: string }

/**
 * Gets out of deep water to the nearest shore within `radius` (widened up to 128): swims there at
 * the surface and climbs out. Tries up to three exits. Says what it did.
 */
export async function swimToShore (ctx: ShoreCtx, radius: number): Promise<ShoreResult> {
  const { bot, signal, log } = ctx
  if (!inWater(bot)) return { ok: true, message: 'not in the water' }
  const skip = new Set<string>()
  const notes: string[] = []
  for (let n = 0; n < TRIES; n++) {
    checkAborted(signal)
    const plan = shoreHere(bot, ctx, radius, skip)
    log.info(`shore from ${fmtPos(bot.entity.position)}: ${plan.why}`)
    if (!plan.ok) { notes.push(plan.why); break }
    const swam = await swimRoute(ctx, plan.route)
    if (!swam) log.debug(`shore: the swim to ${fmtPos(plan.exit.from)} stalled at ${fmtPos(bot.entity.position)}`)
    // the last block or two: the local planner climbs out (digs a step, places a block)
    const out = await localMove(ctx, { kind: 'cell', at: plan.exit.stand, range: 0 }, { why: `out of the water (${plan.exit.kind})`, maxReplans: 4 })
    if (!inWater(bot)) return { ok: true, message: `swam ${Math.round(plan.exit.swim)} blocks to the shore and got out (${plan.exit.kind}) at ${fmtPos(bot.entity.position)}` }
    const dry = await localMove(ctx, { kind: 'dry' }, { why: 'out of the water by the shore', maxReplans: 3 })
    if (!inWater(bot) || dry.reached) return { ok: true, message: `swam ${Math.round(plan.exit.swim)} blocks to the shore and got out at ${fmtPos(bot.entity.position)}` }
    notes.push(`${plan.exit.kind} at ${fmtPos(plan.exit.stand)}: ${out.message}`)
    skip.add(`${plan.exit.stand.x},${plan.exit.stand.z}`)
  }
  return { ok: false, message: notes.join('; ') || 'no way out of the water' }
}

