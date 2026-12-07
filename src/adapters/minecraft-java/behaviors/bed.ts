// keep_spawn_bed: keeps a bed at home and the respawn point on it, so a death ends at home
// instead of at world spawn. The decision is the pure planner nextBedStep (src/skills/bedPlan.ts);
// the spawn point itself is tracked by the spawn_bed skill (server messages, sleeping, where the
// bot respawns). The work goes through ctx.act().
import type { Bot } from 'mineflayer'
import { z, needsSurvival, homeBeyondDay, tripSettings, type Agent } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { getHome, sameDimension } from '../../../skills/navigation.ts'
import { inventoryCounts } from '../../../skills/toolkit.ts'
import { knownContainers, knownAt, ownChests, configuredChests, missingChest } from '../../../skills/containers.ts'
import { getSpawn, checkSpawnBed, ownBedsNear, spawnBedState } from '../../../skills/bed.ts'
import {
  nextBedStep, isBedItem, spawnBedScore, spawnFirstSettings, DEFAULT_ASK_TEXT, DEFAULT_REMIND_TEXT,
  type BedStep, type BedWorld, type OwnChest
} from '../../../skills/bedPlan.ts'
import { planNext, meetRequirements } from '../../../skills/requirements.ts'
import { isSearch } from '../../../skills/requirePlan.ts'
import { runtimeFor } from '../../../brains/behaviors/actions.ts'
import { flatDist } from './util.ts'

const options = z.object({
  homeRange: z.number().min(2).max(16).default(6).describe('the bed goes within this many blocks of home'),
  graceSeconds: z.number().min(0).max(120).default(12).describe('at night: how long to stay in bed waiting for the others before getting up'),
  ask: z.boolean().default(true).describe('at night: ask the players still up to go to bed'),
  askText: z.string().max(200).default(DEFAULT_ASK_TEXT).describe('first ask; {players} is replaced by the names'),
  remindText: z.string().max(200).default(DEFAULT_REMIND_TEXT).describe('reminders; {players}, {sleeping}, {needed}'),
  askEverySeconds: z.number().min(3).max(60).default(5).describe('between asks'),
  maxAsks: z.number().int().min(0).max(5).default(3).describe('asks per night, the first one included'),
  sleepingPercentage: z.number().int().min(0).max(101).default(100).describe("the server's playersSleepingPercentage, until the server reports a count"),
  ignore: z.array(z.string()).default([]).describe('players never asked to sleep (other bots)')
})
type Options = z.infer<typeof options>

/** Own and configured chests within `range` of home with what the bot last saw in them. */
function chestsNearHome (agent: Agent, bot: Bot, home: { x: number, z: number }, range: number): OwnChest[] {
  const seen = knownContainers(agent)
  const own = [...ownChests(agent), ...configuredChests(agent)]
  return own
    .filter(p => Math.hypot(p.x - home.x, p.z - home.z) <= range && !missingChest(bot, p))
    .map(p => { const k = knownAt(seen, p); return { ...p, contents: k?.contents ?? {}, ...(k ? {} : { unknown: true }) } })
}

export const keepSpawnBed = defineBehavior({
  name: 'keep_spawn_bed',
  capabilities: ['place', 'sleep', 'move', 'craft'],
  category: 'routine',
  description: 'Keeps a bed at home and the respawn point on it, so after a death it comes back at home. Knows whether the point is set ' +
    '(server messages, where it respawns); if not: uses its own bed near home, else places one from the inventory or its chests, then ' +
    'right-clicks it. With no bed to hand the requirements planner makes one from what is around (wool by shearing or hunting sheep, or from string; planks; the cheapest way). ' +
    'At night that is a short sleep: it waits a few seconds and asks players still up to go to bed. Never breaks a bed; ' +
    'while the respawn point is not at home it comes before gear, farm and wood work (settings.spawnBed), below safety and food; backs off with what is missing ("no sheep in sight and I don\'t go looking at night").',
  options,
  requires: ['place_bed', 'set_spawn'],
  uses: ['go_home', 'withdraw', 'check_chests', 'obtain', 'craft', 'shear', 'hunt', 'find_food', 'chop_tree'],
  needs: { place: true },
  priority: 'npc',
  create (o: Options, { agent }) {
    let cached: { at: number, step: BedStep | null } | null = null
    // settings.spawnBed (spawn first: above gear and farm work while the respawn point is not at home)
    const spawnFirst = () => spawnFirstSettings((agent.settings as { spawnBed?: unknown } | undefined)?.spawnBed)
    let lastStuck = ''
    const can = (n: string) => !!agent.getAction(n)
    const world = (bot: Bot, now: number): BedWorld | null => {
      if (!bot.entity || !needsSurvival(bot)) return null
      const home = getHome(agent) ?? null
      const spawn = checkSpawnBed(agent, bot)
      const inHomeDim = !!home && sameDimension(bot, home)
      const own = home && inHomeDim ? ownBedsNear(agent, bot, home, o.homeRange + 2)[0] : undefined
      return {
        home,
        inHomeDim,
        spawn,
        spawnBed: spawnBedState(bot, spawn),
        ownBed: own ? own.pos : null,
        inv: inventoryCounts(bot),
        chests: home ? chestsNearHome(agent, bot, home, 32) : [],
        can: { withdraw: can('withdraw'), place: agent.settings.canPlace !== false && can('place_bed'), use: can('set_spawn'), obtain: can('craft') }
      }
    }
    const plan = (bot: Bot, now: number, fresh = false): BedStep | null => {
      if (!fresh && cached && now - cached.at < 5000) return cached.step
      const w = world(bot, now)
      let step = w ? nextBedStep(w, { homeRange: o.homeRange + 2 }) : null
      // no bed to hand: only worth the slot when the planner sees a way to one from here
      if (step?.do === 'obtain') {
        const n = planNext(bot, agent, ['bed'])
        if (!n.goal) step = { do: 'stuck', why: n.skipped.map(k => k.why).join('; ') || 'no way to a bed now' }
        // a search (sheep out of sight) is the needs driver's call: meet_needs does what is at hand first
        else if (isSearch(n.plan!.steps[0]) && needsDriverArmed(agent)) step = { do: 'stuck', why: `${n.plan!.text} (the search is left to meet_needs)` }
        else step = { do: 'obtain', why: n.plan!.text }
      }
      // home more than a day's walk off (respawned at world spawn): the bed waits until it is back;
      // head_home walks there by day, and this picks up again on the way in (retryKey)
      if ((step?.do === 'use' || step?.do === 'place') && homeFar(bot)) step = { do: 'stuck', why: `home is ${Math.round(homeDist(bot) ?? 0)} blocks away, more than a day's walk: the bed waits until I am back (head_home)` }
      cached = { at: now, step }
      if (step?.do === 'stuck' && step.why !== lastStuck) agent.log.info(`keep_spawn_bed: ${step.why}`)
      lastStuck = step?.do === 'stuck' ? step.why : ''
      return step
    }
    const homeDist = (bot: Bot): number | null => {
      const home = getHome(agent)
      return home && bot.entity && sameDimension(bot, home) ? flatDist(bot.entity.position, home) : null
    }
    const homeFar = (bot: Bot) => homeBeyondDay(homeDist(bot), tripSettings((agent.settings as { trips?: unknown } | undefined)?.trips).speed)
    const sleepParams = () => ({
      grace_seconds: o.graceSeconds, ask: o.ask, ask_text: o.askText, remind_text: o.remindText,
      ask_every_seconds: o.askEverySeconds, max_asks: o.maxAsks, sleeping_percentage: o.sleepingPercentage, ignore: o.ignore
    })
    return {
      cooldownMs: 10_000,
      failureCooldownMs: 60_000,
      maxFailureCooldownMs: 30 * 60_000,
      score: ({ bot, now, current }) => {
        const step = plan(bot as Bot, now)
        const s = spawnFirst()
        if (current === 'keep_spawn_bed') return Math.max(s.normalScore, spawnBedScore(step, s))
        return spawnBedScore(step, s)
      },
      // the back-off ends early when what it holds for a bed changes (wool, planks, a bed, shears given or picked up)
      retryKey: ({ bot }) => {
        const inv = (bot as Bot).inventory ? inventoryCounts(bot as Bot) : {}
        const items = Object.entries(inv).filter(([k]) => isBedItem(k) || /_wool$|_planks$|_log$|^shears$|^iron_ingot$|^string$/.test(k)).map(([k, v]) => `${k}:${v}`).sort().join(',')
        // and when it gets back within a day's walk of home (a respawn far away backed it off)
        return `${items};${homeFar(bot as Bot) ? 'far' : 'near'}`
      },
      async run (ctx) {
        const bot = ctx.bot as Bot
        const step = plan(bot, ctx.now, true)
        if (!step) return { ok: true, message: 'respawn point is at home' }
        const home = getHome(agent)
        const farFromHome = !!home && !!bot.entity && flatDist(bot.entity.position, home) > 16
        switch (step.do) {
          case 'stuck':
            return { ok: false, message: step.why }
          case 'use': {
            if (farFromHome && can('go_home')) { const r = await ctx.act('go_home', { range: 3 }); if (!r.ok) return r }
            return ctx.act('set_spawn', { x: step.bed.x, y: step.bed.y, z: step.bed.z, ...sleepParams() })
          }
          case 'place': {
            if (farFromHome && can('go_home')) { const r = await ctx.act('go_home', { range: 3 }); if (!r.ok) return r }
            const r = await ctx.act('place_bed', { item: step.item, range: o.homeRange })
            if (!r.ok) return r
            const at = r.data as { x: number, y: number, z: number }
            return ctx.act('set_spawn', { x: at.x, y: at.y, z: at.z, ...sleepParams() })
          }
          case 'look':
            return ctx.act('check_chests', { x: step.at.x, y: step.at.y, z: step.at.z })
          case 'withdraw':
            return ctx.act('withdraw', { item: step.item, count: step.count, x: step.from.x, y: step.from.y, z: step.from.z })
          case 'obtain':
            // one planned step a run: the controller can take the body back between steps
            return meetRequirements(bot, agent, (n, p) => ctx.act(n, p), ['bed'], { maxSteps: 1, log: agent.log })
        }
      }
    }
  }
})

/** meet_needs is armed: it does the searches for what is missing (after what is at hand). */
function needsDriverArmed (agent: Agent): boolean {
  try { return !!runtimeFor(agent)?.store.isArmed('meet_needs') } catch { return false }
}

export { getSpawn }
