// stay_safe and avoid_mobs. stay_safe applies the safety planner (skills/safetyPlan.ts) between
// fights: it scores fighting, running, cover from shooters, sheltering (dig in, wall in, pillar),
// going home, sleeping, holding still and eating against carrying on, and runs the winner through
// the existing actions. The reflexes ask the same planner when hit, at reflex priority (60), which
// always wins over behaviour priority (35), so the two never pull the body different ways.
import { needsSurvival } from '../../../core/index.ts'
import type { Bot } from 'mineflayer'
import { z } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import type { BehaviorContext } from '../../../brains/npc/index.ts'
import { failureCooldown } from '../../../brains/npc/index.ts'
import { safetyNow, noteSafetyOutcome, type SituationOpts } from '../../../skills/safety.ts'
import { FLEE_DISTANCE, type SafetyDecision, type ShelterMethod } from '../../../skills/safetyPlan.ts'

/** After a failed go_home, how long before stay_safe tries it again (doubles per failure, capped). */
export const HOME_BACKOFF_MS = 60_000
export const MAX_HOME_BACKOFF_MS = 5 * 60_000

/** go_home back-off for the n-th failure in a row. Pure, exported for tests. */
export function homeBackoffMs (failures: number): number {
  return failureCooldown(failures, HOME_BACKOFF_MS, MAX_HOME_BACKOFF_MS)
}

/** The behaviour score for a decision: nothing for carrying on and for what the reflexes own (lit creepers, air), else 40 plus 5 a health point gained, up to 95. Pure, exported for tests. */
export function safetyScore (d: Pick<SafetyDecision, 'option' | 'gain' | 'urgent'>): number {
  if (d.option === 'none' || d.urgent) return 0
  return Math.min(95, Math.round(40 + 5 * d.gain))
}

const stayOptions = z.object({
  homeRange: z.number().min(2).max(64).default(8).describe('how close to home counts as home'),
  homeAtNight: z.boolean().default(true).describe('going home is one of the options (when a home is set)'),
  shelter: z.boolean().default(true).describe('sheltering is one of the options: dig in, wall itself in or pillar up (needs digging or block placing)'),
  ranged: z.boolean().default(true).describe('taking cover from shooters is one of the options'),
  sleep: z.boolean().default(true).describe('sleeping in a bed close by at night is one of the options'),
  fight: z.boolean().default(true).describe('fighting is one of the options (off: it leaves fights to the reflexes)')
})

export const staySafe = defineBehavior({
  name: 'stay_safe',
  capabilities: ['move', 'combat'],
  category: 'safety',
  description: 'Keeps the bot alive with the safety planner: weighs fighting, running, cover from shooters, sheltering (dig in, wall in, pillar up; ' +
    'off ice and out of spawn protection first), going home, sleeping, resting and eating by the damage each is expected to cost, ' +
    'against its health, gear, the mobs around and the night, and does the cheapest. Arm it on any bot that roams.',
  options: stayOptions,
  uses: ['defend', 'retreat', 'flee', 'shelter', 'go_home', 'sleep', 'eat', 'ranged_defense', 'creeper'],
  priority: 'behavior',
  create (o, { agent }) {
    let homeFails = 0
    let homeBackoffUntil = 0
    let shelterFails = 0
    let shelterFailed: ShelterMethod[] = []
    let lastNight = false
    let current: SafetyDecision['option'] | null = null
    const decide = (bot: Bot): SafetyDecision => {
      const night = (bot.time?.timeOfDay ?? 0) >= 12_542 && (bot.time?.timeOfDay ?? 0) <= 23_460
      if (night !== lastNight) { shelterFails = 0; shelterFailed = []; lastNight = night }
      const opts: SituationOpts = {
        current, homeRange: o.homeRange, shelterFails, shelterFailed, homeBlocked: Date.now() < homeBackoffUntil,
        allow: { ...(o.homeAtNight ? {} : { go_home: false }), ...(o.shelter ? {} : { shelter: false }), ...(o.ranged ? {} : { cover: false }), ...(o.sleep ? {} : { sleep: false }), ...(o.fight ? {} : { fight: false }) }
      }
      return safetyNow(bot, agent, opts)
    }
    const run = async (ctx: BehaviorContext, d: SafetyDecision) => {
      ctx.log.debug(`stay_safe: ${d.option}: ${d.why}`)
      switch (d.option) {
        case 'fight': return ctx.act('defend', {})
        case 'flee': return agent.getAction('flee') ? ctx.act('flee', { distance: (d.params.distance as number | undefined) ?? FLEE_DISTANCE }) : ctx.act('retreat', {})
        case 'cover': return ctx.act('ranged_defense', { cover: true })
        case 'eat': return ctx.act('eat', {})
        case 'sleep': return ctx.act('sleep', {})
        case 'creeper': return ctx.act('creeper', { mode: d.params.mode ?? 'bait' })
        case 'shelter': {
          const method = d.params.method as ShelterMethod | undefined
          const r = await ctx.act('shelter', { method: method ?? 'auto', untilDay: d.params.untilDay !== false })
          shelterFails = r.ok ? 0 : shelterFails + 1
          // the planner tries another way after this one failed (safetyPlan's shelterFailed)
          if (!r.ok && method && !shelterFailed.includes(method)) shelterFailed = [...shelterFailed, method]
          return r
        }
        case 'go_home': {
          const r = await ctx.act('go_home', { range: Math.min(o.homeRange, 4) })
          if (r.ok) { homeFails = 0; return r }
          homeFails++
          homeBackoffUntil = Date.now() + homeBackoffMs(homeFails)
          ctx.log.debug(`stay_safe: go_home failed (${r.message}), not again for ${Math.round(homeBackoffMs(homeFails) / 1000)}s`)
          return r
        }
        case 'hold': {
          // stay put while holding is still the plan (a minute at most, then think again)
          const until = Date.now() + 60_000
          while (Date.now() < until && decide(ctx.bot).option === 'hold') await ctx.wait(2000)
          return d.why
        }
        default: return 'safe'
      }
    }
    return {
      failureCooldownMs: 4000,
      maxFailureCooldownMs: 30_000,
      score (ctx) {
        if (!needsSurvival(ctx.bot) || !ctx.bot.entity) return 0 // creative/spectator: mobs can't hurt us
        if (agent.currentAction?.name === 'dig_mine') return 0 // its own mine trip has its own retreat rules and comes back up on its own
        return safetyScore(decide(ctx.bot))
      },
      async run (ctx) {
        const d = decide(ctx.bot)
        current = d.option
        try { return await run(ctx, d) } finally {
          current = null
          // the same option finishing over and over with nothing changed is passed over for a while (safetyPlan.noteSafetyRun)
          if (d.option !== 'none' && noteSafetyOutcome(ctx.bot, agent, d.option)) ctx.log.info(`stay_safe: ${d.option} keeps finishing with nothing changed (same spot, mobs and health): trying something else for a while`)
        }
      }
    }
  }
})

const avoidOptions = z.object({
  mobs: z.array(z.string()).default(['creeper', 'warden']).describe('mob names to keep away from'),
  distance: z.number().min(3).max(16).default(7).describe('start moving away when one is this close')
})

export const avoidMobs = defineBehavior({
  name: 'avoid_mobs',
  capabilities: ['move'],
  category: 'safety',
  description: 'Keeps its distance from dangerous mobs (creepers, wardens by default) instead of fighting them. Arm it on bots that work outdoors.',
  options: avoidOptions,
  requires: ['flee'],
  priority: 'behavior',
  create (o) {
    const nearest = (bot: Bot) => {
      const pos = bot.entity?.position
      if (!pos) return null
      let best: { id: number, d: number } | null = null
      for (const e of Object.values(bot.entities ?? {})) {
        if (e === bot.entity || e.type === 'player' || !o.mobs.includes(e.name ?? '') || !e.position) continue
        const d = e.position.distanceTo(pos)
        if (d <= o.distance && (!best || d < best.d)) best = { id: e.id, d }
      }
      return best
    }
    return {
      failureCooldownMs: 2000,
      maxFailureCooldownMs: 10_000,
      score: ({ bot }) => needsSurvival(bot) && nearest(bot) ? 80 : 0,
      async run (ctx) {
        const mob = nearest(ctx.bot)
        if (!mob) return 'nothing close'
        return ctx.act('flee', { distance: Math.min(32, Math.max(8, o.distance * 2)), entityId: mob.id })
      }
    }
  }
})
