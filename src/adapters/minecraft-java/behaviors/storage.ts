// check_storage: by day, now and then, looks into its own and configured chests near home that
// it has not seen inside for settings.inventoryMemory.refreshMinutes (the check_chests action), so
// container memory stays right while players take things, and tells the owners when the pantry
// runs low. Runs only with inventoryMemory.enabled and indexOwn on; low priority (below food,
// safety, tools and lighting).
import type { Bot } from 'mineflayer'
import { z, needsSurvival, type Agent } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { helpDesk } from '../../../brains/npc/help.ts'
import { memoryOptions, storageDue, depositChests } from '../../../skills/containers.ts'
import { isDay, flatDist } from './util.ts'
import { getHome, sameDimension } from '../../../skills/navigation.ts'
import { wornArmorPoints } from '../../../skills/gear.ts'
import { foodPoints } from '../../../skills/trip.ts'
import { packKind } from '../../../skills/startOverPlan.ts'
import { planDeposit } from '../../../skills/storagePlan.ts'
import { startOverState, saveStartOver, startingOver } from '../../../skills/startOver.ts'
import { stashSettings, stashDecision, preciousCarried, type StashDecision } from '../../../skills/stashPlan.ts'

const LOW_KEY = 'containers.lowReported'
/** The pantry-low message at most this often (the help desk adds its own limits). */
export const LOW_EVERY_MS = 6 * 3_600_000

/** Whether to tell the owners the pantry is low: not more than every LOW_EVERY_MS, and again sooner only when it dropped further. Pure. */
export function lowReportDue (last: { at: number, items: number } | undefined, items: number, now: number): boolean {
  if (!last) return true
  if (now - last.at >= LOW_EVERY_MS) return true
  return items < last.items && items === 0
}

function reportLow (agent: Agent, low: { items: number, text: string }, now: number): void {
  const last = agent.storage.get<{ at: number, items: number } | undefined>(LOW_KEY)
  if (!lowReportDue(last, low.items, now)) return
  const asked = helpDesk(agent).ask({ behavior: 'pantry', reason: 'pantry low', key: 'pantry low', goal: 'keep the pantry stocked', help: 'some food in the pantry', text: low.text }, now)
  if (asked) agent.storage.set(LOW_KEY, { at: now, items: low.items })
  else agent.log.info(`check_storage: ${low.text} (not told: nobody online or rate limited)`)
}

export const checkStorage = defineBehavior({
  name: 'check_storage',
  capabilities: ['move', 'containers'],
  category: 'work',
  description: 'Keeps container memory right: by day, when settings.inventoryMemory has enabled and indexOwn on, every refreshMinutes it walks to its own ' +
    'and configured chests near home that it has not looked into lately and looks inside (check_chests), noting items taken or added and chests ' +
    'moved or broken; tells the owners when the pantry runs low ("pantry low: 6 bread left"), at most every 6 hours. Never opens anyone else\'s chest. ' +
    'Low priority: after food, safety, tools and lighting.',
  options: z.object({
    max: z.number().int().min(1).max(8).default(3).describe('chests to look into per run'),
    maxTrip: z.number().int().min(16).max(512).default(96).describe('only when the bot is within this distance of home')
  }),
  requires: ['check_chests'],
  priority: 'npc',
  create (o, { agent }) {
    const due = (bot: Bot, now: number) => storageDue(agent, bot, memoryOptions(agent).radius, now)
    const nearHome = (bot: Bot) => {
      const h = agent.storage.get<{ x: number, z: number } | undefined>('home')
      return !h || Math.hypot(h.x - bot.entity.position.x, h.z - bot.entity.position.z) <= o.maxTrip
    }
    return {
      cooldownMs: 60_000,
      failureCooldownMs: 10 * 60_000,
      maxFailureCooldownMs: 2 * 60 * 60_000,
      score: ({ bot, now, current }) => {
        const b = bot as Bot
        const m = memoryOptions(agent)
        if (!m.enabled || !m.indexOwn || !b.entity || !needsSurvival(b) || !isDay(b, agent)) return 0
        if (current === 'check_storage') return 14
        return nearHome(b) && due(b, now).length ? 14 : 0
      },
      async run (ctx) {
        const m = memoryOptions(agent)
        const r = await ctx.act('check_chests', { radius: m.radius, max: o.max })
        const low = (r.data as { low?: { items: number, text: string } | null } | undefined)?.low
        if (low) reportLow(agent, low, Date.now())
        agent.log.info(`check_storage: ${r.message}`)
        return r
      }
    }
  }
})

// ------------------------------------------------------------------ stash_precious

/** The start-over that settled with its precious things not in the new chest yet (stash.afterStartOver). */
function settledUnstashed (agent: Agent): boolean {
  const st = startOverState(agent)
  return !!st && st.phase === 'settled' && st.stashed === false
}

export const stashPrecious = defineBehavior({
  name: 'stash_precious',
  capabilities: ['move', 'containers'],
  category: 'survival',
  description: 'Keeps precious things (settings.stash.kinds: gems, ores, metal, dust by default) out of harm: right after a start-over settles, ' +
    'and whenever it is weak (health or food low, night, no armour) while carrying stash.carryAbove or more of them, it goes home and puts them ' +
    'into its own chest there, putting down a new chest (crafted from any planks) when it has none with room. A death then loses only what it needs. ' +
    'Above gear, farm, wood and the spawn bed; below food, safety and getting drops back.',
  options: z.object({}),
  requires: ['deposit'],
  uses: ['go_home', 'goto', 'place_chest'],
  priority: 'npc',
  create (_o, { agent }) {
    const settings = () => stashSettings((agent.settings as { stash?: unknown } | undefined)?.stash)
    const decide = (bot: Bot): StashDecision => {
      const s = settings()
      const inv: Record<string, number> = {}
      for (const i of bot.inventory?.items?.() ?? []) inv[i.name] = (inv[i.name] ?? 0) + i.count
      const home = getHome(agent)
      const inDim = !!home && sameDimension(bot, home)
      return stashDecision({
        precious: preciousCarried(inv, n => packKind(n, m => foodPoints(bot, m)), s),
        hasHome: inDim,
        homeDistance: inDim ? flatDist(bot.entity.position, home!) : null,
        startingOver: startingOver(agent),
        afterStartOver: settledUnstashed(agent),
        health: typeof bot.health === 'number' ? bot.health : 20,
        food: typeof bot.food === 'number' ? bot.food : 20,
        night: !isDay(bot, agent),
        armour: wornArmorPoints(bot)
      }, s)
    }
    let cached: { at: number, d: StashDecision } | null = null
    return {
      cooldownMs: 30_000,
      failureCooldownMs: 120_000,
      maxFailureCooldownMs: 30 * 60_000,
      score: ({ bot, now, current }) => {
        const b = bot as Bot
        if (!b.entity || !needsSurvival(b)) return 0
        if (!cached || now - cached.at > 5000) cached = { at: now, d: decide(b) }
        if (current === 'stash_precious') return settings().score
        return cached.d.do === 'stash' ? settings().score : 0
      },
      async run (ctx) {
        const bot = ctx.bot as Bot
        cached = null
        const d = decide(bot)
        if (d.do !== 'stash') return { ok: true, message: d.why }
        agent.log.info(`stash_precious: ${d.why}`)
        const home = getHome(agent)!
        if (flatDist(bot.entity.position, home) > 16 && agent.getAction('go_home')) {
          const r = await ctx.act('go_home', { range: 4 })
          if (!r.ok) return { ok: false, message: `couldn't get home to stash: ${r.message}` }
        }
        const isFood = (n: string) => foodPoints(bot, n) > 0
        const stackSize = (n: string) => (bot.registry.itemsByName as Record<string, { stackSize?: number }>)[n]?.stackSize ?? 64
        const canPlace = agent.settings.canPlace !== false && !!agent.getAction('place_chest')
        const done: string[] = []
        let items = { ...d.items }
        for (let i = 0; i < 4 && Object.keys(items).length; i++) {
          const plan = planDeposit(items, depositChests(agent, bot), { isFood, stackSize, canPlace })
          if (plan.do === 'nothing') { if (!done.length) return { ok: false, message: plan.why }; break }
          if (plan.do === 'place') {
            const r = await ctx.act('place_chest', {})
            if (!r.ok) return { ok: false, message: `${plan.why}; ${r.message}` }
            done.push(r.message)
            continue
          }
          if (flatDist(plan.at, bot.entity.position) > 24 && agent.getAction('goto')) {
            const r = await ctx.act('goto', { ...plan.at })
            if (!r.ok) return { ok: false, message: r.message }
          }
          const r = await ctx.act('deposit', { items: plan.items, ...plan.at })
          if (!r.ok) { if (!done.length) return r; break }
          done.push(r.message)
          const after = decide(bot)
          items = after.do === 'stash' ? after.items : {}
          if (!Object.keys(items).length) break
        }
        const st = startOverState(agent)
        if (st && st.phase === 'settled' && st.stashed === false) saveStartOver(agent, { ...st, stashed: true })
        return { ok: true, message: done.join('; ') || 'nothing stored' }
      }
    }
  }
})
