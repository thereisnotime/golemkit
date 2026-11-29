// The `creeper` action: what the creeper watch (reflexes.ts, creeperPlan.creeperWatch) does
// with the body during any other action. Modes:
//   evade   a lit fuse in blast range: turn and run (sprint when food allows) until 7 blocks off,
//           the fuse is out or it blew; walk backwards or path away when straight away is unsafe
//   shield  a lit fuse too close to outrun: face it behind the shield, stepping back
//   bait    make it blow up out of reach: close in until the fuse starts, back off to
//           combat.creeper.baitDistance and hold there, repeat if the fuse goes out
//   away    keep it at 7+ blocks for a while (near the base with nothing to hit it with: it
//           follows the bot away from the chests)
// Hitting it is `defend` (fight.ts already sprint-hits creepers and backs off from a swell).
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import type { Agent } from '../core/index.ts'
import { defineAction, z, ok, fail, goals, sleep, checkAborted } from '../core/index.ts'
import { safeStep, clearMoves, creeperFuseLit, shieldDisabled } from './fight.ts'
import { readyShield } from './weapons.ts'
import { baitStep, creeperSettings, FUSE_CANCEL_DIST, BLAST_REACH, type CreeperSettings } from './creeperPlan.ts'
import { getHome, sameDimension, homeOffset } from './navigation.ts'
import { bestCarriedWeapon } from './retreat.ts'

export function creeperSettingsOf (agent: Agent): CreeperSettings {
  return creeperSettings((agent.settings.combat as { creeper?: unknown } | undefined)?.creeper)
}

/** Within combat.creeper.baseRadius of home (same dimension). */
export function nearBase (bot: Bot, agent: Agent, s: CreeperSettings): boolean {
  const home = getHome(agent)
  if (!home || s.baseRadius <= 0 || !sameDimension(bot, home)) return false
  return homeOffset(bot.entity.position, home) <= s.baseRadius
}

/** Best melee damage carried (1 bare-handed). */
export function carriedDamage (bot: Bot): number {
  return bestCarriedWeapon(bot.inventory.items().map(i => i.name)).damage
}

// when each creeper's fuse was first seen lit (id -> ms), shared by the watch and the action
const litAt = new WeakMap<Bot, Map<number, number>>()
/** ms since the creeper's fuse was first seen lit (0 when it is not lit); call it often to keep it right. */
export function litFor (bot: Bot, c: Entity): number {
  let m = litAt.get(bot)
  if (!m) litAt.set(bot, m = new Map())
  if (!creeperFuseLit(c)) { m.delete(c.id); return 0 }
  const at = m.get(c.id) ?? Date.now()
  m.set(c.id, at)
  if (m.size > 32) for (const k of [...m.keys()].slice(0, 16)) m.delete(k)
  return Date.now() - at
}

const gone = (c: Entity) => (c as any).isValid === false
const dist = (bot: Bot, c: Entity) => bot.entity.position.distanceTo(c.position)

/** Turns away from the creeper and runs one tick (sprint when food allows); false when no direction is safe. */
async function runTick (bot: Bot, c: Entity): Promise<boolean> {
  const me = bot.entity.position
  const away = Math.atan2(c.position.x - me.x, c.position.z - me.z) // facing away: yaw = atan2(-vx, -vz) of (me - c)
  for (const off of [0, 0.5, -0.5, 1, -1, 1.57, -1.57]) {
    await bot.look(away + off, 0, true).catch(() => {})
    if (safeStep(bot, 'forward') && safeStep(bot, 'forward', 2)) {
      bot.setControlState('forward', true)
      bot.setControlState('sprint', bot.food > 6)
      return true
    }
  }
  clearMoves(bot)
  return false
}

/** Faces the creeper and walks backwards one tick when that is safe. */
async function backTick (bot: Bot, c: Entity): Promise<boolean> {
  await bot.lookAt(c.position.offset(0, 1, 0), true).catch(() => {})
  const can = safeStep(bot, 'back')
  bot.setControlState('back', can)
  bot.setControlState('forward', false)
  bot.setControlState('sprint', false)
  return can
}

/** Gets out of the blast of a lit creeper: run, else walk back, else path away. */
export async function evadeCreeper (bot: Bot, c: Entity, signal: AbortSignal, maxMs = 2500): Promise<string> {
  const until = Date.now() + maxMs
  let pathing = false
  try {
    while (Date.now() < until) {
      checkAborted(signal)
      if (gone(c)) return `it blew ${dist(bot, c).toFixed(1)} blocks off`
      litFor(bot, c)
      const d = dist(bot, c)
      if (d >= FUSE_CANCEL_DIST + 0.2) return `got ${d.toFixed(1)} blocks off`
      if (!creeperFuseLit(c) && d >= BLAST_REACH) return 'the fuse went out'
      if (!pathing && !await runTick(bot, c) && !await backTick(bot, c)) {
        clearMoves(bot)
        bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(c, FUSE_CANCEL_DIST + 0.5)), true)
        pathing = true
      }
      await sleep(50, signal)
    }
    return `still ${dist(bot, c).toFixed(1)} blocks off`
  } finally {
    clearMoves(bot)
    if (pathing) bot.pathfinder.setGoal(null)
  }
}

/** Faces a lit creeper behind a raised shield, stepping back, until it blows or the fuse goes out. */
export async function shieldCreeper (bot: Bot, c: Entity, signal: AbortSignal): Promise<string> {
  if (shieldDisabled(bot) || !await readyShield(bot)) return evadeCreeper(bot, c, signal)
  bot.activateItem(true)
  try {
    const until = Date.now() + 1900
    while (Date.now() < until && !gone(c) && creeperFuseLit(c)) {
      checkAborted(signal)
      await backTick(bot, c)
      await sleep(50, signal)
    }
    return gone(c) ? 'took the blast on the shield' : 'the fuse went out behind the shield'
  } finally {
    try { bot.deactivateItem() } catch {}
    clearMoves(bot)
  }
}

/**
 * Baits a creeper into blowing up out of reach (creeperPlan.baitStep): close in until the fuse
 * starts, back off to baitDistance, hold, shield up at the end if still in range. Up to 3 tries.
 */
export async function baitCreeper (bot: Bot, c: Entity, signal: AbortSignal, s: CreeperSettings): Promise<{ blew: boolean, note: string }> {
  const start = Date.now()
  const hp = bot.health
  let tries = 0
  let wasLit = false
  let shieldUp = false
  let pathing = false
  const stopPath = () => { if (pathing) { bot.pathfinder.setGoal(null); pathing = false } }
  try {
    while (Date.now() - start < 15_000) {
      checkAborted(signal)
      const lit = creeperFuseLit(c)
      if (lit && !wasLit) tries++
      if (!lit && wasLit && tries >= 3) return { blew: false, note: 'the fuse went out three times, gave up baiting' }
      wasLit = lit
      const shield = !shieldDisabled(bot) && (bot.inventory.slots[45]?.name === 'shield' || bot.inventory.items().some(i => i.name === 'shield'))
      const step = baitStep({ dist: gone(c) ? Infinity : dist(bot, c), lit, litMs: litFor(bot, c), shield, gone: gone(c), settings: s })
      if (step === 'done') {
        const lost = Math.max(0, hp - bot.health)
        return { blew: true, note: `baited a creeper into blowing up${lost ? ` (lost ${Math.ceil(lost)} health)` : ' out of reach'}` }
      }
      if (step === 'shield') {
        stopPath()
        clearMoves(bot)
        if (!shieldUp && await readyShield(bot)) { bot.activateItem(true); shieldUp = true }
        await bot.lookAt(c.position.offset(0, 1, 0), true).catch(() => {})
      } else if (step === 'close_in') {
        if (shieldUp) { try { bot.deactivateItem() } catch {} shieldUp = false }
        // walk at it; it comes at us too, and the fuse starts inside 3 blocks
        if (!pathing) { clearMoves(bot); bot.pathfinder.setGoal(new goals.GoalFollow(c, 2), true); pathing = true }
      } else if (step === 'back_off') {
        stopPath()
        if (!await backTick(bot, c) && !await runTick(bot, c)) {
          bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(c, s.baitDistance)), true)
          pathing = true
        }
      } else if (step === 'step_in') {
        stopPath()
        await bot.lookAt(c.position.offset(0, 1, 0), true).catch(() => {})
        bot.setControlState('back', false)
        bot.setControlState('forward', safeStep(bot, 'forward'))
      } else {
        stopPath()
        clearMoves(bot)
        await bot.lookAt(c.position.offset(0, 1, 0), true).catch(() => {}) // in its sight, or the fuse stops
      }
      await sleep(50, signal)
    }
    return { blew: false, note: 'baiting took too long' }
  } finally {
    if (shieldUp) { try { bot.deactivateItem() } catch {} }
    stopPath()
    clearMoves(bot)
  }
}

/** Keeps a creeper at 7+ blocks for up to `ms` (it follows, away from wherever the bot was). */
async function keepAway (bot: Bot, c: Entity, signal: AbortSignal, ms = 6000): Promise<string> {
  const until = Date.now() + ms
  bot.pathfinder.setGoal(new goals.GoalInvert(new goals.GoalFollow(c, FUSE_CANCEL_DIST + 1)), true)
  try {
    while (Date.now() < until && !gone(c)) {
      checkAborted(signal)
      if (creeperFuseLit(c) && dist(bot, c) < BLAST_REACH) { bot.pathfinder.setGoal(null); return evadeCreeper(bot, c, signal) }
      await sleep(150, signal)
    }
    return `kept a creeper ${dist(bot, c).toFixed(1)} blocks off`
  } finally { bot.pathfinder.setGoal(null) }
}

function nearestCreeper (bot: Bot, r = 16): Entity | null {
  return bot.nearestEntity(e => e.name === 'creeper' && e.position.distanceTo(bot.entity.position) <= r) ?? null
}

export const creeperAction = defineAction({
  name: 'creeper',
  capabilities: ['move'],
  description: 'Deal with the nearest creeper without fighting it: evade (get out of a lit fuse\'s blast), shield (face a lit fuse too close to outrun behind a shield), bait (make it start its fuse, then stand just out of the blast so it blows up harmlessly) or away (keep it at 7+ blocks). Used by the creeper watch reflex.',
  params: z.object({ mode: z.enum(['evade', 'shield', 'bait', 'away']).describe('what to do about it') }),
  internal: true,
  async run (ctx, { mode }) {
    const { bot, agent, signal } = ctx
    const c = nearestCreeper(bot)
    if (!c) return ok('no creeper near')
    const s = creeperSettingsOf(agent)
    if (mode === 'evade') return ok(`creeper: ${await evadeCreeper(bot, c, signal)}`)
    if (mode === 'shield') return ok(`creeper: ${await shieldCreeper(bot, c, signal)}`)
    if (mode === 'away') return ok(`creeper: ${await keepAway(bot, c, signal)}`)
    const r = await baitCreeper(bot, c, signal, s)
    return r.blew ? ok(r.note) : fail(r.note)
  }
})
