// Runs the escape routes the safety planner ranks (safetyPlan.ts: go home, shelter by digging,
// walling in or a pillar, run) through the actions that do them (go_home and shut the door,
// shelter, flee), then eats and waits to heal (recoverStep) and tells defend whether to come back.
// sprintAway is the one hand-steered executor: flee and shelter's break-contact use it.
import type { Bot } from 'mineflayer'
import type { ActionContext } from '../core/index.ts'
import { fmtPos, sleep, checkAborted } from '../core/index.ts'
import { eatNow, fightFood, safeStep, clearMoves } from './fight.ts'
import { bestFood } from './survival.ts'
import { threatsAround, noteRetreat } from './retreat.ts'
import { recoverStep, type RetreatSettings } from './retreatPlan.ts'
import { safetyNow, ESCAPES } from './safety.ts'

/** Runs another action's body inline (agent.act from inside an action would preempt this one). */
export async function runInline (ctx: ActionContext, name: string, params: Record<string, unknown>): Promise<{ ok: boolean, message: string } | null> {
  const def = ctx.agent.getAction(name)
  if (!def) return null
  const r = await def.run(ctx, def.params.parse(params))
  if (r === undefined) return { ok: true, message: 'done' }
  return typeof r === 'string' ? { ok: true, message: r } : r
}

export type RouteId = 'home' | 'shelter' | 'flee'
export interface Route { id: RouteId, /** shelter: dig, enclose or pillar (the planner's pick). */ method?: string }
const routeName = (r: Route) => r.method ? `${r.id} (${r.method})` : r.id

/**
 * The escape routes in the order the safety planner scores them (go home, shelter by digging,
 * walling in or a pillar, run), best first. Fighting on, holding, eating and sleeping are left
 * out: this is about leaving.
 */
export function escapeRoutes (ctx: ActionContext): { usable: Route[], skipped: string } {
  const d = safetyNow(ctx.bot, ctx.agent, { allow: { fight: false, hold: false, eat: false, sleep: false, cover: false, creeper: false } })
  const usable: Route[] = []
  for (const x of d.scores) {
    const r: Route | null = x.option === 'go_home' ? { id: 'home' } : x.option === 'flee' ? { id: 'flee' } : x.option === 'shelter' ? { id: 'shelter', method: String(x.params.method ?? 'auto') } : null
    if (r && !usable.some(u => u.id === r.id)) usable.push(r)
  }
  return { usable, skipped: d.refused.filter(r => ESCAPES.has(r.option)).map(r => `${r.option}: ${r.why}`).join('; ') }
}

/**
 * Sprints straight away from the melee mobs around (their centre), steering up to 90 degrees off
 * that line around drops, water and walls (fight.safeStep), jumping when stuck. Seen live: the
 * pathfinder's back-off (GoalInvert) re-planned under every hit and two zombies kept up with it,
 * so `flee` runs this for melee mobs, and `shelter` uses it to break contact before it builds.
 * Stops when the nearest melee mob is `distance` blocks off or after `ms`. Returns that distance.
 */
export async function sprintAway (bot: Bot, signal: AbortSignal, distance: number, ms: number): Promise<number> {
  const until = Date.now() + ms
  let last = bot.entity.position.clone()
  let stuckSince = 0
  const nearest = () => Math.min(Infinity, ...threatsAround(bot, 24).filter(t => !t.ranged && !t.flying).map(t => t.dist))
  try {
    while (Date.now() < until) {
      checkAborted(signal)
      const melee = threatsAround(bot, 16).filter(t => !t.ranged && !t.flying)
      if (!melee.length || nearest() >= distance) break
      const me = bot.entity.position
      const cx = melee.reduce((a, t) => a + t.pos.x, 0) / melee.length - me.x
      const cz = melee.reduce((a, t) => a + t.pos.z, 0) / melee.length - me.z
      const away = Math.atan2(cx, cz) // facing (-cx, -cz): yaw = atan2(-vx, -vz)
      let picked = false
      for (const off of [0, 0.5, -0.5, 1, -1, 1.57, -1.57]) {
        await bot.look(away + off, 0, true).catch(() => {})
        if (safeStep(bot, 'forward') && safeStep(bot, 'forward', 2)) { picked = true; break }
      }
      bot.setControlState('forward', picked)
      bot.setControlState('sprint', picked)
      const moved = Math.hypot(me.x - last.x, me.z - last.z)
      last = me.clone()
      if (moved < 0.1 && picked) { if (!stuckSince) stuckSince = Date.now() } else stuckSince = 0
      bot.setControlState('jump', !!stuckSince && Date.now() - stuckSince > 150)
      await sleep(100, signal)
    }
  } finally { clearMoves(bot) }
  return nearest()
}

const mobInReach = (bot: Bot) => threatsAround(bot, 5).some(t => !t.ranged && t.dist <= 3.5)

/** Shuts open wooden doors within 4 blocks that the bot isn't standing in (mobs then stay out). */
export async function closeDoors (bot: Bot): Promise<number> {
  const me = bot.entity.position.floored()
  let n = 0
  const doors = bot.findBlocks({ matching: (b: any) => /_door$/.test(b.name) && b.name !== 'iron_door', maxDistance: 4, count: 8 })
  for (const p of doors) {
    const b = bot.blockAt(p)
    const props = (b as any)?.getProperties?.() as { open?: boolean, half?: string } | undefined
    if (!b || !props?.open || props.half === 'upper') continue
    if (p.x === me.x && p.z === me.z && Math.abs(p.y - me.y) <= 1) continue
    try { await bot.activateBlock(b); n++ } catch {}
  }
  return n
}

export interface RouteResult { ok: boolean, where: string, /** Where the fight is now anchored (home after going home). */ anchorHere?: boolean, /** The route held the bot until healthy itself (a pillar). */ recovered?: boolean }

const failed = (e: unknown) => ({ ok: false, message: (e as Error).message })

/** One executor per route (the safety planner ranks them, escapeRoutes), each an existing action. */
export const ROUTE_RUNNERS: Record<RouteId, (ctx: ActionContext, s: RetreatSettings, method?: string) => Promise<RouteResult>> = {
  async home (ctx, s) {
    const r = await runInline(ctx, 'go_home', { range: 2 }).catch(failed)
    if (!r?.ok) return { ok: false, where: r?.message ?? 'no go_home' }
    const shut = s.closeDoors ? await closeDoors(ctx.bot) : 0
    return { ok: true, where: `home at ${fmtPos(ctx.bot.entity.position)}${shut ? `, shut ${shut} door${shut > 1 ? 's' : ''}` : ''}`, anchorHere: true }
  },
  async shelter (ctx, s, method = 'auto') {
    // shelter breaks contact first and, on a pillar, fights from the top until healed
    const r = await runInline(ctx, 'shelter', { method, untilDay: false, maxMinutes: Math.max(0.5, Math.min(15, s.healSeconds / 60)) }).catch(failed)
    return r?.ok ? { ok: true, where: r.message, recovered: method === 'pillar' } : { ok: false, where: r?.message ?? 'no shelter action' }
  },
  async flee (ctx, s) {
    const r = await runInline(ctx, 'flee', { distance: s.sprintDistance }).catch(failed)
    return r?.ok ? { ok: true, where: `${r.message}, at ${fmtPos(ctx.bot.entity.position)}` } : { ok: false, where: r?.message ?? 'no flee action' }
  }
}

/** Eats and waits after an escape until healthy (returnAbove), cornered, or out of time. */
async function recover (ctx: ActionContext, s: RetreatSettings): Promise<'healed' | 'cornered' | 'gave_up'> {
  const { bot, signal } = ctx
  const start = Date.now()
  while (true) {
    checkAborted(signal)
    if (bot.health <= 0) return 'gave_up'
    const step = recoverStep({ health: bot.health, food: bot.food, hasFood: !!bestFood(bot) || !!fightFood(bot), mobInReach: mobInReach(bot), elapsedMs: Date.now() - start, settings: s })
    if (step === 'fight') return 'cornered'
    if (step === 'healed') return 'healed'
    if (step === 'give_up') return 'gave_up'
    if (step === 'eat') { if (!await eatNow(bot, signal)) await sleep(500, signal) } else await sleep(500, signal)
  }
}

const escaping = new WeakMap<Bot, number>()
/** An escape is running for this bot (the reflexes leave it alone: seen live, ranged_defense kept taking over to build cover with a zombie on the bot). */
export function isEscaping (bot: Bot): boolean {
  return (escaping.get(bot) ?? 0) > 0
}

export interface EscapeResult {
  /** A route worked. */
  ok: boolean
  route: RouteId | null
  /** One line for the defend result, the log and the status. */
  note: string
  /** Healthy again and comeBack on: defend may fight on. */
  comeBack: boolean
  /** Re-anchor the fight where it is now (after going home). */
  anchorHere: boolean
}

/**
 * Leaves the fight: tries the usable routes in the configured order, then recovers. `why` is the
 * retreat rule's reason. Logs and notes (status, retreatHistory) why it left and where it went.
 */
export async function escapeFight (ctx: ActionContext, why: string, s: RetreatSettings): Promise<EscapeResult> {
  escaping.set(ctx.bot, (escaping.get(ctx.bot) ?? 0) + 1)
  try { return await runEscape(ctx, why, s) } finally { escaping.set(ctx.bot, Math.max(0, (escaping.get(ctx.bot) ?? 1) - 1)) }
}

async function runEscape (ctx: ActionContext, why: string, s: RetreatSettings): Promise<EscapeResult> {
  const { bot, agent, log } = ctx
  const plan = escapeRoutes(ctx)
  const skipped = plan.skipped
  log.info(`retreat: leaving the fight (${why}); routes ${plan.usable.map(routeName).join(', ') || 'none'}${skipped ? ` (skipped ${skipped})` : ''}`)
  const fails: string[] = []
  for (const route of plan.usable) {
    checkAborted(ctx.signal)
    const id = route.id
    let r: RouteResult
    try { r = await ROUTE_RUNNERS[id](ctx, s, route.method) } catch (e) { checkAborted(ctx.signal); r = { ok: false, where: (e as Error).message } }
    if (!r.ok) { fails.push(`${routeName(route)}: ${r.where}`); log.info(`retreat: ${routeName(route)} failed (${r.where})`); continue }
    const after = r.recovered ? (bot.health >= s.returnAbove ? 'healed' : 'gave_up') : await recover(ctx, s)
    const note = `left the fight (${why}), escaped to ${r.where}; ${after === 'healed' ? `healed to ${Math.ceil(bot.health)}` : after === 'cornered' ? 'cornered there' : `still at ${Math.ceil(bot.health)} health`}`
    log.info(`retreat: ${note}`)
    agent.status?.noteEvent?.(note)
    noteRetreat(bot, { at: Date.now(), why, route: id, ok: true, detail: note })
    return { ok: true, route: id, note, comeBack: s.comeBack && after !== 'gave_up', anchorHere: !!r.anchorHere }
  }
  const note = `wanted to leave the fight (${why}) but no route worked${fails.length ? ` (${fails.join('; ')})` : ''}${skipped ? `; skipped ${skipped}` : ''}`
  log.info(`retreat: ${note}`)
  agent.status?.noteEvent?.(note)
  noteRetreat(bot, { at: Date.now(), why, route: null, ok: false, detail: note })
  return { ok: false, route: null, note, comeBack: true, anchorHere: false }
}
