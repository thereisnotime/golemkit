// The `air` action: the drowning reflex (brains/reflexes.ts starts it, reflexPlan.ts keeps
// everything but water_bucket from interrupting it). Gets air the cheapest way (airPlan.ts:
// straight up, break ice or a roof above, swim to an opening), then gets out of the water with the
// local planner (localMove.ts: onto a ledge, up a shaft whose rim is too high, through a lid with
// water over it, with the air it has), or swims to dry land further off. Air always comes first:
// whenever it runs low again on the way out, it goes back up for air.
import { defineAction, z, ok, fail, getAir, planAir, headInWater, oxygen, fmtPos, Scope } from '../core/index.ts'
import { airSettings, noteAirRun, type V, type AirRun } from './airPlan.ts'
import { reachDryLand } from './navigation.ts'
import { localMove, planHere } from './localMove.ts'
import type { ActionContext } from '../core/index.ts'

/** On the way out, back for air below this (of 20). */
const LOW_ON_THE_WAY = 12

/** Recent air runs per bot, for loop detection (airPlan.noteAirRun). */
const runs = new WeakMap<object, AirRun[]>()

export const air = defineAction({
  name: 'air',
  capabilities: ['move'],
  description: 'Get air when drowning: swim up, break ice or a roof above the head, or swim to the nearest opening, then get out of the water (climb a ledge, build or dig out of a shaft, or swim to dry land) (used by reflexes).',
  params: z.object({
    land: z.boolean().default(true).describe('get out of the water afterwards')
  }),
  internal: true,
  async run (ctx, { land }) {
    const { agent, bot, signal, log } = ctx
    // the action's logger: the plan of every re-plan goes to the debug log
    const opts = { canDig: agent.canDig, isProtected: (p: V) => agent.protectedAreas.isProtected(p), log: (m: string) => log.debug(m) }
    const notes: string[] = []
    const st = airSettings(agent.settings.reflexes as Parameters<typeof airSettings>[0])
    const here = bot.entity.position
    const noted = noteAirRun(runs.get(bot) ?? [], { at: Date.now(), x: here.x, y: here.y, z: here.z }, st)
    runs.set(bot, noted.history)
    for (let round = 0; round < 4; round++) {
      // when air is more than swimming up or across (a lid out of reach, a slow dig afloat), the
      // movement planner's way to a breath with the air it has: raise the floor of a flooded shaft
      // with blocks and dig the lid standing, dig sideways, swim around
      const viaPlanner = headInWater(bot) ? breathByPlanner(ctx, opts) : null
      if (viaPlanner) {
        const lm = await localMove(ctx, { kind: 'breath' }, { why: 'air' })
        notes.push(`air by the movement planner (${viaPlanner}): ${lm.message}`)
        agent.log.info(notes[notes.length - 1]!)
      }
      const r = await getAir(bot, signal, opts)
      notes.push(r.summary)
      agent.log.info(r.summary)
      if (!r.ok) return fail(`${notes.join('; ')} at ${fmtPos(bot.entity.position)}`)
      if (!land) break
      // out of the water nearby (a ledge, a shaft, a hole in the ice) with the local planner; the
      // same spot again and again means getting air here leads back under: up to the sky instead
      const goal = noted.loop && agent.canDig ? { kind: 'sky' as const } : { kind: 'dry' as const }
      const out = await localMove(ctx, goal, { why: 'out of the water' })
      if (out.ok) {
        notes.push(goal.kind === 'sky' ? 'dug out to the sky (kept coming back for air here)' : `out of the water (${out.message})`)
        if (goal.kind === 'sky') runs.set(bot, [])
        break
      }
      notes.push(`no way out close by: ${out.message}`)
      // else to dry land, but back for air if it runs low on the way (the pathfinder walks lake beds)
      const low = new AbortController()
      const watchScope = new Scope('air-watch', signal)
      watchScope.interval(() => { if (headInWater(bot) && oxygen(bot) < LOW_ON_THE_WAY) low.abort() }, 250)
      let dry = false
      try {
        // out to reflexes.airShoreRadius: in the middle of a lake 12 blocks found nothing and it bobbed up and down for minutes
        dry = await reachDryLand(bot, AbortSignal.any([signal, low.signal]), st.shoreRadius)
      } catch (e) {
        if (signal.aborted || !low.signal.aborted) throw e
      } finally {
        watchScope.dispose()
      }
      if (dry) { notes.push('on dry land'); break }
      if (!low.signal.aborted) { notes.push('no dry land close by'); break }
    }
    return ok(`${notes.join('; ')} at ${fmtPos(bot.entity.position)}`)
  }
})

/**
 * Whether to get air with the movement planner instead of airPlan: airPlan found nothing, or only a
 * block to break that takes longer than the planner's whole way to a breath. Says why, or null.
 */
function breathByPlanner (ctx: ActionContext, opts: Parameters<typeof planAir>[1]): string | null {
  const quick = planAir(ctx.bot, opts)
  if (quick.act === 'up' || quick.act === 'swim') return null
  const plan = planHere(ctx.bot, ctx.agent, { kind: 'breath' })
  if (!plan.ok || !plan.complete || !plan.steps.length) return null
  const ms = plan.cost * 50
  if (quick.act === 'break' && quick.cost <= ms) return null
  return quick.act === 'none' ? `nothing straight up: ${quick.why}` : `${plan.steps.length} steps, ${Math.round(ms / 1000)} s against ${Math.round(quick.cost / 1000)} s to break ${quick.name}`
}
