import { defineSkill, defineAction, z, noParams, ok, fail, goals, goto, travel, surfaceY, roofed, TravelUndergroundError, TravelUnderwaterError, holdGoal, playerEntity, fmtPos, checkAborted, sleep, type ActionContext, type ActionResult } from '../core/index.ts'
import { pathEndOf, comeStep, cantReachText, COME_LIMITS } from './comePlan.ts'
import { climbOut, assertNotSheltered, ShelteredError } from './survival.ts'
import { drive } from './steer.ts'
import { reachDryLand } from './navigation.ts'

/** Solid on every side at feet and head with a block overhead (nowhere to walk without digging). */
function walledIn (bot: any): boolean {
  try {
    const p = bot.entity.position.floored()
    const solid = (dx: number, dy: number, dz: number) => bot.blockAt(p.offset(dx, dy, dz))?.boundingBox === 'block'
    return [0, 1].every(dy => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => solid(dx!, dy, dz!))) && solid(0, 2, 0)
  } catch { return false }
}

/** Feet or head in water (waterlogged blocks, kelp and seagrass count). */
function wet (bot: any): boolean {
  try {
    const p = bot.entity.position.floored()
    return [0, 1].some(dy => {
      const b = bot.blockAt(p.offset(0, dy, 0))
      return !!b && (/water|kelp|seagrass|bubble_column/.test(b.name) || (b.getProperties?.() as { waterlogged?: unknown } | undefined)?.waterlogged === true)
    })
  } catch { return false }
}

/**
 * Walks to a player who asked (come, goto_player), re-reading where they stand on every walk. A walk
 * cut short by someone else while this still holds the body (a reflex's cleanup, the lock handover)
 * is walked again; a real failure gets another go when the last walk got closer (comePlan.ts). Gives
 * up with a plain-words reason, never the pathfinder's text.
 */
async function walkToPlayer (ctx: ActionContext, who: string | undefined, label: string): Promise<ActionResult> {
  const { bot, signal, log } = ctx
  const lim = COME_LIMITS
  let interruptions = 0
  let failures = 0
  while (true) {
    checkAborted(signal)
    const target = playerEntity(bot, who)
    if (!target) return fail(`can't see ${label} any more`)
    const p = target.position
    const distBefore = bot.entity.position.distanceTo(p)
    try {
      await goto(bot, new goals.GoalNear(p.x, p.y, p.z, 1), signal)
      // they walked off meanwhile: catch up while they are still close by
      const now = playerEntity(bot, who)
      if (now && bot.entity.position.distanceTo(now.position) > 4 && failures + interruptions < lim.maxInterruptions) { interruptions++; continue }
      return ok(`reached ${who}`)
    } catch (e) {
      checkAborted(signal)
      const end = pathEndOf(e)
      if (end === 'interrupted') interruptions++
      else failures++
      const after = playerEntity(bot, who)
      const distNow = after ? bot.entity.position.distanceTo(after.position) : distBefore
      const step = comeStep({ end, interruptions, failures, distBefore, distNow }, lim)
      log.info(`walk to ${who} ended early (${end}: ${(e as Error).message}); ${step === 'retry' ? 'walking again' : 'giving up'}`, { interruptions, failures, dist: Math.round(distNow) })
      if (step === 'give_up') {
        const q = after?.position ?? p
        return fail(cantReachText({ end, who: label, dy: q.y - bot.entity.position.y, dist: distNow, walledIn: walledIn(bot), inWater: wet(bot), canDig: ctx.agent.canDig }))
      }
      await sleep(lim.pauseMs, signal)
    }
  }
}

const come = defineAction({
  name: 'come',
  targetsPlayer: true,
  description: 'Walk to a player (default: whoever asked).',
  params: z.object({ player: z.string().optional().describe('player name; defaults to the requesting player') }),
  // a reflex that takes the body (air, a fight) suspends it; it walks on afterwards
  longRunning: true,
  async run (ctx, { player }) {
    const who = player ?? ctx.player
    if (!playerEntity(ctx.bot, who)) return fail(`can't see ${who ?? 'you'}`)
    return walkToPlayer(ctx, who, who === ctx.player ? 'you' : who!)
  }
})

const follow = defineAction({
  name: 'follow',
  targetsPlayer: true,
  description: 'Follow a player, staying close, until stopped.',
  params: z.object({
    player: z.string().optional().describe('player name; defaults to the requesting player'),
    distance: z.number().min(1).max(16).default(2).describe('how close to stay, in blocks')
  }),
  longRunning: true,
  async run ({ bot, signal, player: caller }, { player, distance }) {
    const who = player ?? caller
    const target = playerEntity(bot, who)
    if (!target) return fail(`can't see ${who ?? 'you'}`)
    await holdGoal(bot, new goals.GoalFollow(target, distance), signal)
    return ok(`stopped following ${who}`)
  }
})

/** Climbs per goto before giving up on getting out of a cave. */
const CLIMB_ATTEMPTS = 2

const gotoAction = defineAction({
  name: 'goto',
  description: 'Walk to block coordinates, any distance (long trips go in legs and can take minutes; ' +
    'it keeps going in the background until it arrives, gets stuck or is stopped). Omit y to go to the surface at x/z.',
  params: z.object({
    x: z.number(),
    y: z.number().optional(),
    z: z.number()
  }),
  longRunning: true,
  async run (ctx, p) {
    const { bot, signal, log } = ctx
    const start = bot.entity.position.clone()
    const total = Math.round(Math.hypot(p.x - start.x, p.z - start.z))
    // Far trips start on the surface: from a cave the pathfinder just goes deeper.
    // A fight that preempts the climb pauses it: the abort goes up as an abort (goto is
    // long-running, so the action lock suspends and resumes it; the climb then picks up from
    // wherever the bot is). Only a real failure is a failure, and that gets one more climb.
    const climb = async (why: string) => {
      let last = 'unknown'
      for (let attempt = 0; attempt < CLIMB_ATTEMPTS; attempt++) {
        log.info(`goto: ${why}, climbing out first`, { at: fmtPos(bot.entity.position), attempt: attempt + 1 })
        const r = await (climbOut as any).run(ctx, { maxBlocks: 64 }).catch((e: Error) => ({ ok: false, message: e.message }))
        checkAborted(signal)
        if (r?.ok) return null
        last = r?.message ?? 'unknown'
      }
      return `couldn't climb out (${last})`
    }
    // sealed in a pit at night: stay (any other hole is the local planner's when the pathfinder finds no way)
    try { assertNotSheltered(ctx) } catch (e) { if (e instanceof ShelteredError) return fail(`${e.message}, at ${fmtPos(bot.entity.position)}`); throw e }
    const sy = surfaceY(bot, bot.entity.position.x, bot.entity.position.z)
    if (total > 24 && roofed(bot, 32) && sy !== null && sy - bot.entity.position.y > 8) {
      const err = await climb('starting underground')
      if (err) return fail(`${err}; I'm underground at ${fmtPos(bot.entity.position)} (target ${p.x} ${p.y ?? '~'} ${p.z})`)
    }
    // a walk that sticks without moving (a tree top, a pit, water) falls back on the local planner (localMove.ts)
    const go = () => travel(bot, p, signal, { onProgress: ({ remaining, at }) => log.debug('travel progress', { remaining, at, total }) })
    try {
      try {
        await go()
      } catch (e) {
        if (signal.aborted || !(e instanceof TravelUndergroundError)) throw e
        const err = await climb('the route went underground')
        if (err) throw new Error(`${(e as Error).message}, and ${err}`)
        await go()
      }
    } catch (e) {
      if (signal.aborted) throw e
      // gave up under water: don't end afloat (an idle bot sinks), and a retry starts from the shore
      if (e instanceof TravelUnderwaterError) {
        const dry = await reachDryLand(bot, signal)
        return fail(`${(e as Error).message}${dry ? `, back on land at ${fmtPos(bot.entity.position)}` : ' (and found no dry land close by)'} (target ${p.x} ${p.y ?? '~'} ${p.z})`)
      }
      return fail(`${(e as Error).message} (target ${p.x} ${p.y ?? '~'} ${p.z})`)
    }
    return ok(`arrived at ${fmtPos(bot.entity.position)} (${total} blocks)`)
  }
})

const gotoPlayer = defineAction({
  name: 'goto_player',
  targetsPlayer: true,
  description: 'Walk to where a player currently is (one-off, does not keep following).',
  params: z.object({ player: z.string() }),
  longRunning: true,
  async run (ctx, { player }) {
    if (!playerEntity(ctx.bot, player)) return fail(`can't see ${player}`)
    return walkToPlayer(ctx, player, player === ctx.player ? 'you' : player)
  }
})

const lookAt = defineAction({
  name: 'look_at',
  targetsPlayer: true,
  capabilities: ['look'],
  description: 'Turn to look at a player.',
  params: z.object({ player: z.string().optional() }),
  exclusive: false,
  async run ({ bot, player: caller }, { player }) {
    const target = playerEntity(bot, player ?? caller)
    if (!target) return fail('can\'t see them')
    await bot.lookAt(target.position.offset(0, target.height, 0))
    return ok('looking')
  }
})

const jump = defineAction({
  name: 'jump',
  description: 'Jump once.',
  params: noParams,
  exclusive: false,
  async run ({ bot }) {
    drive(bot, { jump: true })
    await bot.waitForTicks(5)
    drive(bot, { jump: false })
    return ok('boing')
  }
})

const lookAround = defineAction({
  name: 'look_around',
  capabilities: ['look'],
  description: 'Glance around: at a nearby player now and then, otherwise a random direction (idle fidget).',
  params: z.object({ radius: z.number().min(1).max(32).default(10).describe('look at players within this distance') }),
  exclusive: false,
  internal: true,
  async run ({ bot }, { radius }) {
    const near = bot.nearestEntity(e => e.type === 'player' && e.position.distanceTo(bot.entity.position) < radius)
    if (near && Math.random() < 0.6) {
      await bot.lookAt(near.position.offset(0, near.height ?? 1.6, 0))
      return ok(`glanced at ${near.username ?? 'a player'}`)
    }
    await bot.look(bot.entity.yaw + (Math.random() - 0.5) * 1.6, bot.nearestEntity(e => e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < 48) ? -0.7 : (Math.random() - 0.5) * 0.6) // never a random glance at an enderman
    return ok('looked around')
  }
})

export const movement = () => defineSkill({
  name: 'movement',
  capabilities: ['move'],
  description: 'Walking around: come, follow, goto.',
  actions: [come, follow, gotoAction, gotoPlayer, lookAt, jump, lookAround]
})
