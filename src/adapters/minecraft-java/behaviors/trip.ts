// Trips that behaviours start (keep_fed scouting and food trips, keep_spawn_bed looking for
// sheep): prepare (prepare_trip: pantry top-up, weapon, health), walk with a budget (food and
// daylight, core/trip.ts), and when the budget says turn back, go home and say why.
import type { Bot } from 'mineflayer'
import type { ActionResult } from '../../../core/index.ts'
import { activeTrip } from '../../../core/index.ts'
import type { BehaviorContext } from '../../../brains/npc/index.ts'
import { tripConfig, startBudget, turnedBackText, reportTurnBack, isTurnBack, type TripSpec } from '../../../skills/trip.ts'
import type { TripPrep, TripLack } from '../../../core/index.ts'
import { tripRemedies } from '../../../core/index.ts'
import { WOOD_NEED } from './tools.ts'

/**
 * Works on what a refused trip lacks: a weapon (upgrade_tools for a sword: it gets wood from any
 * reachable tree when there is none) and food (a short find_food by day). Returns what it did.
 * prepare_trip has already tried to craft a weapon from the inventory.
 */
async function remedy (ctx: BehaviorContext, lacks: readonly TripLack[]): Promise<string[]> {
  const bot = ctx.bot as Bot
  const day = (() => { const t = bot.time?.timeOfDay ?? 6000; return t < 12_500 || t > 23_500 })()
  const steps = tripRemedies(lacks, {
    makeWeapon: false,
    getMaterials: !!ctx.agent.getAction('upgrade_tools') && ctx.agent.canDig,
    getFood: day && !!ctx.agent.getAction('find_food')
  })
  const done: string[] = []
  for (const step of steps) {
    if (step === 'materials_for_weapon') {
      const r = await ctx.act('upgrade_tools', { up_to: 'stone', kinds: ['sword'], prospect: false })
      if (!r.ok && (r.data as { need?: string } | undefined)?.need === 'wood') ctx.bb.setNeed(WOOD_NEED, 1)
      done.push(`a sword: ${r.message}`)
    } else if (step === 'get_food') {
      const r = await ctx.act('find_food', { radius: 48, from: 'here', maxMinutes: 4 })
      done.push(`food: ${r.message}`)
    }
  }
  return done
}

/**
 * Runs `go` as a trip: prepare_trip first (a refusal is returned as the result, so the
 * behaviour backs off with the reason), then the budget while `go` runs. Short trips (under
 * trips.minDistance), trips inside a trip, and bots with trips.enabled off just run `go`.
 */
export async function tripRun (ctx: BehaviorContext, spec: TripSpec, go: () => Promise<ActionResult>): Promise<ActionResult> {
  const bot = ctx.bot as Bot
  const s = tripConfig(ctx.agent)
  if (!s.enabled || activeTrip(bot) || (spec.distance !== undefined && spec.distance < s.minDistance)) return go()
  let prep: TripPrep | null = null
  if (ctx.agent.getAction('prepare_trip')) {
    const prepare = () => ctx.act('prepare_trip', { purpose: spec.purpose, kind: spec.kind, waive: spec.waive ?? [], ...(spec.distance !== undefined ? { distance: Math.round(spec.distance) } : {}) })
    let r = await prepare()
    // refused: work on what is missing (core tripRemedies) and ask once more, instead of the same
    // refusal every half hour ("no weapon, no food to take along" four times in a row, Pax, 29 Nov 2026)
    if (!r.ok && (r.data as { notReady?: boolean } | undefined)?.notReady) {
      const fixed = await remedy(ctx, (r.data as { lacks?: TripLack[] }).lacks ?? [])
      if (fixed.length) {
        const again = await prepare()
        r = again.ok ? again : { ...again, message: `${again.message} (tried: ${fixed.join('; ')})` }
      }
    }
    if (!r.ok) return r
    prep = (r.data as { prep?: TripPrep } | undefined)?.prep ?? null
  }
  const budget = startBudget(bot, ctx.agent, spec, s, prep, ctx.log)
  try {
    let r: ActionResult
    try {
      r = await go()
    } catch (e) {
      if (!isTurnBack(e)) throw e
      r = { ok: false, message: (e as Error).message }
    }
    const trip = budget.trip
    if (!trip.turnBack) return r
    trip.returning = true
    const home = ctx.agent.getAction('go_home') ? await ctx.act('go_home', { range: 4 }) : undefined
    const text = turnedBackText(trip, home)
    reportTurnBack(ctx.agent, bot, text)
    return { ok: false, message: text, data: { turnedBack: trip.turnBack, ...(r.data && typeof r.data === 'object' ? { result: r.data } : {}) } }
  } finally {
    budget.stop()
  }
}
