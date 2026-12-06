// meet_needs: the one needs driver. Works down a prioritized goal list (requirements.goals:
// weapon, food, bed, pickaxe, shelter, then the tool tiers, then shield and armour) with the
// requirements planner (src/skills/requirePlan.ts): plans the first goal that is missing and can
// be had, runs one step through ctx.act, plans again next time. A goal that can't be had right now
// (no sheep at night) doesn't block the ones after it, and its reason is in the status.
import type { Bot } from 'mineflayer'
import { z, needsSurvival } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { goalBand, terrainGoals } from '../../../skills/requirePlan.ts'
import { planNext, meetRequirements, requirementConfig } from '../../../skills/requirements.ts'
import type { NextRequirement } from '../../../skills/requirePlan.ts'
import { heldCounts } from '../../../skills/gear.ts'
import { checkSpawnBed, spawnBedState } from '../../../skills/bed.ts'
import { spawnDone } from '../../../skills/bedPlan.ts'
import { getHome } from '../../../skills/navigation.ts'

export const meetNeeds = defineBehavior({
  name: 'meet_needs',
  capabilities: ['craft'],
  category: 'survival',
  description: 'Gets what the bot needs, most important first (settings requirements.goals): a weapon, food to carry, a bed (until the respawn point is at home), ' +
    'a pickaxe, blocks for a shelter (and a shovel on snowy ground), then stone and iron tools, a shield and iron armour. For each it works out the cheapest way from what is around ' +
    '(its chests, crafting, a reachable tree, stone, ore, animals, sheep, fishing, a farm) and does one step at a time. ' +
    'A goal it can\'t meet right now is passed over with the reason (no sheep in sight at night) instead of waiting on it.',
  options: z.object({
    goals: z.array(z.string().min(1)).max(20).optional().describe('goals in priority order (default: settings requirements.goals)'),
    senseSeconds: z.number().min(5).max(300).default(20).describe('how often to look around and plan again while nothing changes')
  }),
  uses: ['obtain', 'craft', 'smelt', 'withdraw', 'chop_tree', 'collect', 'dig_mine', 'gather_seeds', 'hunt', 'shear', 'fish', 'tend_farm', 'start_farm', 'find_food', 'find_target'],
  priority: 'npc',
  goal: 'get what I need',
  create (o, { agent }) {
    let cached: { at: number, key: string, next: NextRequirement } | null = null
    let lastReport = ''
    const goals = (bot: Bot): string[] => {
      const list = o.goals ?? requirementConfig(agent).goals
      // the bed goal is a respawn point at home: with that set, no second bed
      if (!list.includes('bed')) return list
      const home = getHome(agent) ?? null
      const spawn = checkSpawnBed(agent, bot)
      return spawnDone({ home, spawn, spawnBed: spawnBedState(bot, spawn) }) ? list.filter(g => g !== 'bed') : list
    }
    const pick = (bot: Bot, now: number, fresh = false): NextRequirement | null => {
      if (!bot.entity || !needsSurvival(bot) || !requirementConfig(agent).enabled) return null
      const key = Object.entries(heldCounts(bot)).map(([k, v]) => `${k}:${v}`).join(',')
      if (!fresh && cached && cached.key === key && now - cached.at < o.senseSeconds * 1000) return cached.next
      // on snowy ground a shovel joins the survival goals (terrainGoals)
      const list = goals(bot)
      const next = planNext(bot, agent, w => terrainGoals(list, w))
      cached = { at: now, key, next }
      const report = next.skipped.map(k => `${k.goal}: ${k.why}`).join('; ')
      if (report !== lastReport && report) agent.log.child('behaviors').debug(`meet_needs: can't now: ${report}`)
      lastReport = report
      return next
    }
    return {
      cooldownMs: 5_000,
      failureCooldownMs: 60_000,
      maxFailureCooldownMs: 15 * 60_000,
      score: ({ bot, now }) => {
        const n = pick(bot as Bot, now)
        if (!n?.goal) return 0
        const s = requirementConfig(agent)
        const band = goalBand(n.goal)
        return band === 'survival' ? s.survivalScore : band === 'tools' ? s.toolsScore : s.gearScore
      },
      // the back-off ends early when what it holds changes
      retryKey: ({ bot }) => (bot as Bot).inventory ? Object.entries(heldCounts(bot as Bot)).map(([k, v]) => `${k}:${v}`).sort().join(',') : 'same',
      async run (ctx) {
        const bot = ctx.bot as Bot
        const n = pick(bot, ctx.now, true)
        if (!n?.goal) return { ok: true, message: 'nothing needed' }
        cached = null
        // one step a run: the controller can take the body back between steps
        return meetRequirements(bot, agent, (name, p) => ctx.act(name, p), [n.goal], { maxSteps: 1, log: agent.log })
      }
    }
  }
})
