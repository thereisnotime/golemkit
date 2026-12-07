// Evicting hostile mobs from a build site (settings build.evictHostiles): every `every` seconds a
// creative builder with an active build site (its own running job, or the group's job when it is
// the group's evictor) sends the hostile mobs near the site far away with /spreadplayers by UUID.
// It never attacks; pets, named, leashed and non-hostile mobs are left alone. A refused command
// (no operator rights) is logged once and the timer backs off for backoffMinutes. The rules
// (which mobs, where to) are in evictPlan.ts (unit tests in test/evict-plan.test.ts).
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import type { Agent, Scope } from '../core/index.ts'
import { isCreative } from './creative.ts'
import { noCommandRights } from './creative-build.ts'
import { loadJobs } from './buildJobStore.ts'
import { groupBoard } from '../core/group/boardStore.ts'
import { evictSettings, planEviction, evictSummary, groupEvictor, type Box, type EvictCandidate } from './evictPlan.ts'

/** How long the first command's reply is waited for, ms. */
const REPLY_MS = 3000

/** The build site this bot evicts for: its group's job (when it is the group's evictor), else its own active job. */
function evictSite (agent: Agent): { box: Box, why: string } | 'not-mine' | null {
  try {
    const g = groupBoard(agent.settings)
    const j = g?.store.read().job
    if (j && j.kind === 'build' && (j.status === 'running' || j.status === 'paused') && j.members[agent.username]) {
      const box = (j.spec as { box?: Box }).box
      if (box) return groupEvictor(j.members, agent.username, Date.now()) === agent.username ? { box, why: `group ${j.name}` } : 'not-mine'
    }
  } catch { /* no board: fall through to the bot's own job */ }
  const job = loadJobs(agent).active
  const box = job?.meta?.box as Box | undefined
  if (job && box && (job.status === 'running' || job.status === 'paused')) return { box, why: job.name }
  return null
}

/** An entity as the planner sees it: hostility, tamed, named and leashed read from mineflayer. */
function candidate (bot: Bot, e: Entity): EvictCandidate {
  const name = e.name ?? ''
  const keys = (bot.registry as any).entitiesByName?.[name]?.metadataKeys as string[] | undefined
  const md = (e as any).metadata as unknown[] | undefined
  const at = (key: string, fallback: number) => { const i = keys?.indexOf(key) ?? -1; return md?.[i >= 0 ? i : fallback] }
  const custom = at('custom_name', 2)
  const tameable = !!keys?.includes('owneruuid')
  const flags = tameable && keys?.includes('flags') ? at('flags', -1) : undefined
  return {
    ...((e as any).uuid ? { uuid: String((e as any).uuid) } : {}),
    name,
    ...(e.type ? { type: e.type } : {}),
    pos: { x: e.position.x, y: e.position.y, z: e.position.z },
    named: custom !== undefined && custom !== null && custom !== '',
    owned: !!at('owneruuid', -1) || (typeof flags === 'number' && (flags & 0x04) !== 0),
    attached: !!(e as any).vehicle,
    ...(e.username ? { username: e.username } : {})
  }
}

export function setupEviction (agent: Agent, bot: Bot, scope: Scope): void {
  let lastRun = 0
  let busy = false
  let backoffUntil = 0
  let lines: string[] | null = null
  const recent = new Map<string, number>()

  scope.on(agent, 'serverMessage', (t: string) => { if (lines && lines.length < 20) lines.push(t) })

  const run = async () => {
    const s = evictSettings(agent.settings.build)
    const now = Date.now()
    if (!s.enabled || busy || now < backoffUntil || now - lastRun < s.every * 1000) return
    if (!agent.inSession || !bot.entity || !isCreative(bot)) return
    // /spreadplayers finds the top block: in the Nether that is the roof
    const dim = String((bot.game as any)?.dimension ?? 'overworld')
    if (!/overworld/.test(dim)) return
    const site = evictSite(agent)
    if (site === 'not-mine' || (!site && !s.withoutSite)) return
    lastRun = now
    for (const [k, t] of recent) if (now - t > 10 * 60_000) recent.delete(k)
    const me = bot.entity.position
    const players = Object.values(bot.players ?? {})
      .filter(p => p.username !== bot.username && p.entity)
      .map(p => ({ x: p.entity!.position.x, y: p.entity!.position.y, z: p.entity!.position.z }))
    const entities = Object.values(bot.entities ?? {}).filter(e => e && e !== bot.entity && (e as any).isValid !== false).map(e => candidate(bot, e))
    const plan = planEviction({ box: site?.box ?? null, bot: { x: me.x, y: me.y, z: me.z }, entities, players, settings: s, recent, now })
    if (!plan.commands.length) return
    busy = true
    lines = []
    let sent = 0
    try {
      for (const [i, cmd] of plan.commands.entries()) {
        if (scope.disposed || !await agent.command(cmd)) break
        sent++
        recent.set(plan.picks[i]!.uuid, Date.now())
        if (i === 0) {
          const until = Date.now() + REPLY_MS
          while (!lines.length && Date.now() < until && !scope.disposed) await scope.sleep(50)
          await scope.sleep(200)
          const no = noCommandRights(lines)
          if (no) {
            backoffUntil = Date.now() + s.backoffMinutes * 60_000
            agent.log.warn('evict hostiles: command refused, backing off', { minutes: s.backoffMinutes, reply: no.slice(0, 160) })
            return
          }
        }
      }
      agent.log.info('evict hostiles', { sent, types: evictSummary(plan.picks.slice(0, sent)), to: `${plan.to.x} ${plan.to.z}`, site: site?.why ?? 'around the bot', ...(plan.later ? { later: plan.later } : {}), ...(lines[0] ? { reply: lines[0].slice(0, 120) } : {}) })
    } finally {
      lines = null
      busy = false
    }
  }

  scope.interval(() => { void run().catch(e => { busy = false; lines = null; agent.log.warn('evict hostiles failed', { error: (e as Error).message }) }) }, 5000)
}
