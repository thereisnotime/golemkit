// Mineflayer glue for fights: reads the threats, armour and difficulty off the bot; retreatCheck()
// asks the safety planner (safety.ts) whether fighting on costs more than leaving. fight.ts and
// ranged.ts call it during a fight; escape.ts runs the routes.
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import type { Agent } from '../core/index.ts'
import { isHostile, FLYING } from '../core/index.ts'
import { armourDefence, retreatSettings, type RetreatSettings, type Threat, type Difficulty } from './retreatPlan.ts'
import { shouldDisengageToHeal } from './tactics.ts'
import { isRangedMob, meleeDamage } from './weapons.ts'
import { attackCooldownMs } from './tactics.ts'
import { agentFor, safetyNow, ESCAPES } from './safety.ts'
import { mobSees } from './fight.ts'
import { bestFood, shelteredHere } from './survival.ts'
import { threatens } from './safetyPlan.ts'

export function retreatOf (agent: Agent): RetreatSettings {
  return retreatSettings((agent.settings as { retreat?: unknown }).retreat)
}

type Around = Threat & { id: number, ranged: boolean, flying: boolean, reachable: boolean, pos: { x: number, y: number, z: number } }

/** Where the bot stands, for reach: sealed in (walls and a lid), or in a 1-wide shaft (walls, open above). */
export interface Cover { sealed: boolean, shaft: boolean }

/**
 * One hostile as the planner sees it: a shooter with whether it can see the bot, a melee mob with
 * whether it has a way to it. Sealed in, nothing does. In a 1-wide shaft (walls at the feet and the
 * head, open above) a walking mob cannot get beside it: only a creeper (its blast reaches over the
 * rim) and flyers.
 */
export function threatOf (bot: Bot, e: Entity, cover: Cover = coverHere(bot)): Around {
  const name = e.name ?? ''
  const ranged = isRangedMob(name)
  const flying = FLYING.has(name)
  return {
    id: e.id, name, dist: e.position.distanceTo(bot.entity.position), ranged, flying,
    los: ranged ? !cover.sealed && mobSees(bot, e) : true,
    reachable: !cover.sealed && (!cover.shaft || flying || name === 'creeper'),
    pos: e.position
  }
}

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

/** Sealed in or down a 1-wide shaft, at any time of day. */
export function coverHere (bot: Bot): Cover {
  try {
    const p = bot.entity.position.floored()
    const shaft = [0, 1].every(dy => SIDES.every(([dx, dz]) => bot.blockAt(p.offset(dx, dy, dz))?.boundingBox === 'block'))
    return { sealed: shaft && shelteredHere(bot, true), shaft }
  } catch { return { sealed: false, shaft: false } }
}

/** Hostiles within `r` blocks as the planner sees them (threatOf). */
export function threatsAround (bot: Bot, r = 16): Around[] {
  const me = bot.entity.position
  const out: Around[] = []
  let cover: Cover | null = null
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || !isHostile(e)) continue
    const hp = ((e as any).metadata as unknown[] | undefined)?.[9]
    if (typeof hp === 'number' && hp <= 0) continue
    if (e.position.distanceTo(me) > r) continue
    cover ??= coverHere(bot)
    out.push(threatOf(bot, e, cover))
  }
  return out
}

/**
 * Can this mob hurt the bot now (safetyPlan.threatens, the planner's own test)? What flee runs
 * until it turns false. A mob gone or dead cannot.
 */
export function threatensNow (bot: Bot, e: Entity | undefined | null): boolean {
  if (!e || (e as any).isValid === false || !bot.entities[e.id]) return false
  const hp = ((e as any).metadata as unknown[] | undefined)?.[9]
  if (typeof hp === 'number' && hp <= 0) return false
  return threatens(threatOf(bot, e))
}

const ARMOUR_SLOTS = [5, 6, 7, 8]

export function defenceOf (bot: Bot): { points: number, toughness: number, shield: boolean } {
  const worn = ARMOUR_SLOTS.map(i => bot.inventory.slots[i]?.name)
  return { ...armourDefence(worn), shield: bot.inventory.slots[45]?.name === 'shield' }
}

export function difficultyOf (bot: Bot): Difficulty | null {
  const d = (bot.game as any)?.difficulty
  return d === 'peaceful' || d === 'easy' || d === 'normal' || d === 'hard' ? d : null
}

// ---- the weapon the fight would use ----

/** The melee weapon fight.ts would pick: highest damage per second (bare hands: 1 per 0.5 s). */
export function bestCarriedWeapon (items: readonly string[]): { name: string | null, damage: number, cooldownMs: number } {
  let best: { name: string | null, damage: number, cooldownMs: number } = { name: null, damage: 1, cooldownMs: attackCooldownMs(null) }
  const dps = (w: { damage: number, cooldownMs: number }) => w.damage / Math.max(w.cooldownMs, 500)
  for (const n of items) {
    if (!/_(sword|axe)$|^(trident|mace)$/.test(n)) continue
    const w = { name: n, damage: meleeDamage(n), cooldownMs: attackCooldownMs(n) }
    if (dps(w) > dps(best)) best = w
  }
  return best
}

// ---- leaving, with memory (hysteresis across fights) ----

const leavingUntil = new WeakMap<Bot, number>()
/** How long "leaving" is remembered after the last time the rule fired. */
const LEAVING_MS = 90_000

export function leaving (bot: Bot): boolean {
  return (leavingUntil.get(bot) ?? 0) > Date.now()
}
export function clearLeaving (bot: Bot): void { leavingUntil.delete(bot) }

/**
 * Why the bot should leave the fight now, or null: the safety planner scores an escape (run, go
 * home, shelter) below fighting on. With settings.retreat.enabled off, or no agent known for the
 * bot, it is the old rule (combat.disengageToHeal at 4 health when backing off heals). Remembers
 * that it is leaving until health is back to returnAbove.
 */
export function retreatCheck (bot: Bot, s: RetreatSettings | undefined, disengageToHeal = true): string | null {
  const agent = agentFor(bot)
  if (!s || !s.enabled || !agent) {
    const apple = bot.inventory.items().some(i => /^(enchanted_)?golden_apple$/.test(i.name))
    return shouldDisengageToHeal({ enabled: disengageToHeal, health: bot.health, food: bot.food, hasFood: !!bestFood(bot), hasGoldenApple: apple })
      ? `health ${Math.ceil(bot.health)}`
      : null
  }
  if (!disengageToHeal) return null
  const d = safetyNow(bot, agent, { current: leaving(bot) ? null : 'fight', allow: { hold: false, sleep: false, eat: false, creeper: false } })
  const fight = d.scores.find(x => x.option === 'fight')
  const away = d.scores.find(x => ESCAPES.has(x.option))
  if (fight && away && away.loss < fight.loss) {
    leavingUntil.set(bot, Date.now() + LEAVING_MS)
    return `${away.why} beats fighting on (${fight.loss} vs ${away.loss})`
  }
  if (leaving(bot) && bot.health >= s.returnAbove) clearLeaving(bot)
  return null
}

// ---- what happened, for status, logs and the bench ----

export interface RetreatEvent { at: number, why: string, route: string | null, ok: boolean, detail: string }
const history = new WeakMap<Bot, RetreatEvent[]>()

export function noteRetreat (bot: Bot, e: RetreatEvent): void {
  let h = history.get(bot)
  if (!h) history.set(bot, h = [])
  h.push(e)
  if (h.length > 200) h.shift()
}

/** The escapes this bot made since it connected (oldest first). */
export function retreatHistory (bot: Bot): readonly RetreatEvent[] {
  return history.get(bot) ?? []
}
