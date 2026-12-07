// head_home: the walk home from far away (after a respawn at world spawn thousands of blocks out).
// Decisions in skills/homewardPlan.ts (homewardStep): legs towards home by day as long as the
// daylight allows, under cover at night wherever it is (the shelter action: dig in, wall in,
// pillar), on again in the morning, go_home for the last stretch. Once home, keep_spawn_bed puts
// the respawn point there so the next death ends at home.
import type { Bot } from 'mineflayer'
import { z, needsSurvival, activeTrip, tripSettings, fmtPos } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { homewardStep, afterLeg, HOMEWARD_DEFAULTS, type HomewardFacts, type HomewardSettings, type HomewardStep } from '../../../skills/homewardPlan.ts'
import { getHome, sameDimension, homeAway } from '../../../skills/navigation.ts'
import { daylightMs } from '../../../skills/trip.ts'
import { clockStopped } from '../../../skills/daylight.ts'
import { shelteredHere } from '../../../skills/survival.ts'
import { recentDeaths } from '../../../skills/search.ts'

/** Its own deaths this recent are places a leg goes round (a monument's guardians, a mob spawner). */
const DANGER_MS = 6 * 3600_000

/** By day: above chores, tools, wood and keep_spawn_bed (42), below start_over (58), hunger and recover_drops. */
export const HEAD_HOME_SCORE = 50
/** At night, getting under cover: like start_over's night (stay_safe's shelter usually gets there first). */
export const HEAD_HOME_NIGHT_SCORE = 64

/** How long it stands back after maxBlocked legs in a row got nowhere. */
const PAUSE_MS = 10 * 60_000

const options = z.object({
  minDistance: z.number().min(64).max(100_000).default(HOMEWARD_DEFAULTS.minDistance).describe('start walking home when home is further than this, blocks'),
  arriveWithin: z.number().min(8).max(256).default(HOMEWARD_DEFAULTS.arriveWithin).describe('the last stretch is go_home\'s, blocks'),
  shelterTries: z.number().int().min(0).max(10).default(HOMEWARD_DEFAULTS.shelterTries).describe('failed shelters in a night before it only waits for the morning'),
  maxBlocked: z.number().int().min(1).max(20).default(HOMEWARD_DEFAULTS.maxBlocked).describe('blocked legs in a row before it backs off for a while')
})
type Options = z.infer<typeof options>

export const headHome = defineBehavior({
  name: 'head_home',
  capabilities: ['move'],
  category: 'routine',
  description: 'Walks home when home is far away (a respawn at world spawn thousands of blocks out): legs towards home by day as long as ' +
    'the daylight allows (trips.homeLeg blocks at most), under cover at night wherever it is (dig in, wall in, pillar), on again in the morning, ' +
    'go_home for the last stretch. Leaves trips and start_over alone. Arm it on any survival bot with a home.',
  options,
  requires: ['homeward_leg', 'go_home'],
  uses: ['shelter'],
  priority: 'behavior',
  create (o: Options, { agent }) {
    let going = false
    let blocked = 0
    let shelterFails = 0
    let lastNight = false
    /** Blocked legs in a row reached maxBlocked: it stands back this long before trying again. */
    let pauseUntil = 0
    const settings = (): HomewardSettings => {
      const t = tripSettings((agent.settings as { trips?: unknown } | undefined)?.trips)
      return { ...HOMEWARD_DEFAULTS, minDistance: o.minDistance, arriveWithin: o.arriveWithin, shelterTries: o.shelterTries, maxBlocked: o.maxBlocked, maxLeg: t.homeLeg, speed: t.speed, duskS: t.daylightMarginS }
    }
    const step = (bot: Bot): HomewardStep => {
      const home = getHome(agent)
      const pos = bot.entity.position
      const light = clockStopped(bot, agent) ? null : daylightMs(bot)
      const night = light === 0
      if (night !== lastNight) { lastNight = night; if (!night) shelterFails = 0 }
      const facts: HomewardFacts = {
        pos: { x: pos.x, z: pos.z },
        home: home && sameDimension(bot, home) ? home : null,
        daylightMs: light,
        going,
        sealed: night && shelteredHere(bot, false, agent),
        shelterFails,
        blockedLegs: blocked,
        busy: homeAway(agent) ? 'no home on purpose (starting over)' : activeTrip(bot) ? 'on a trip' : Date.now() < pauseUntil ? 'backing off after legs that got nowhere' : null,
        dangers: recentDeaths(agent)
          .filter(d => d.player.toLowerCase() === bot.username.toLowerCase() && d.pos && Date.now() - d.at < DANGER_MS && (!d.dim || d.dim === bot.game?.dimension))
          .map(d => ({ x: d.pos!.x, z: d.pos!.z }))
      }
      const s = homewardStep(facts, settings())
      if (s.do === 'leg' || s.do === 'arrive' || s.do === 'shelter') going = true
      else if (s.do === 'none' && !facts.busy) { going = false; blocked = 0 }
      return s
    }
    return {
      failureCooldownMs: 30_000,
      maxFailureCooldownMs: 10 * 60_000,
      score ({ bot }) {
        const b = bot as Bot
        if (!b.entity || !needsSurvival(b)) return 0
        const s = step(b)
        return s.do === 'leg' || s.do === 'arrive' ? HEAD_HOME_SCORE : s.do === 'shelter' ? HEAD_HOME_NIGHT_SCORE : 0
      },
      async run (ctx) {
        const bot = ctx.bot as Bot
        const s = step(bot)
        switch (s.do) {
          case 'none': case 'wait': return { ok: true, message: s.why }
          case 'arrive': {
            const r = await ctx.act('go_home', { range: 3 })
            if (r.ok) { going = false; blocked = 0; agent.log.info(`head_home: home (${r.message})`) }
            return r
          }
          case 'shelter': {
            const r = await ctx.act('shelter', { method: 'auto', untilDay: true })
            shelterFails = r.ok ? 0 : shelterFails + 1
            agent.log.info(`head_home: ${s.why}: ${r.message}`)
            return r
          }
          case 'leg': {
            agent.log.info(`head_home: ${s.why}, from ${fmtPos(bot.entity.position)}`)
            const r = await ctx.act('homeward_leg', { x: s.target.x, z: s.target.z, minutes: s.minutes })
            const moved = (r.data as { moved?: number } | undefined)?.moved ?? 0
            blocked = afterLeg(blocked, moved)
            agent.log.info(`head_home: leg ${r.ok ? 'done' : 'cut short'}: ${r.message}`)
            // blocked every way it tried: stand back a while, then start over from the straight line
            if (blocked >= o.maxBlocked) { pauseUntil = Date.now() + PAUSE_MS; blocked = 0; return { ok: false, message: `on the way home: ${o.maxBlocked} legs in a row got nowhere, trying again in ${PAUSE_MS / 60_000} min` } }
            return r
          }
        }
      }
    }
  }
})
