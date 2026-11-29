// Mineflayer glue for fights: reads the threats, armour and difficulty off the bot; retreatCheck()
// asks the safety planner (safety.ts) whether fighting on costs more than leaving. fight.ts and
// ranged.ts call it during a fight; escape.ts runs the routes.
import type { Bot } from 'mineflayer'
import type { Agent } from '../core/index.ts'
import { isHostile, FLYING } from '../core/index.ts'
import { armourDefence, retreatSettings, type RetreatSettings, type Threat, type Difficulty } from './retreatPlan.ts'
import { shouldDisengageToHeal } from './tactics.ts'
import { isRangedMob, meleeDamage } from './weapons.ts'
import { attackCooldownMs } from './tactics.ts'
import { agentFor, safetyNow, ESCAPES } from './safety.ts'
import { lineOfSight } from './fight.ts'
import { bestFood } from './survival.ts'

export function retreatOf (agent: Agent): RetreatSettings {
  return retreatSettings((agent.settings as { retreat?: unknown }).retreat)
}

/** Hostiles within 16 blocks as the planner sees them (ranged ones with their line of sight). */
export function threatsAround (bot: Bot, r = 16): (Threat & { id: number, ranged: boolean, flying: boolean, pos: { x: number, y: number, z: number } })[] {
  const me = bot.entity.position
  const out: (Threat & { id: number, ranged: boolean, flying: boolean, pos: { x: number, y: number, z: number } })[] = []
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !e.position || !isHostile(e)) continue
    const hp = ((e as any).metadata as unknown[] | undefined)?.[9]
    if (typeof hp === 'number' && hp <= 0) continue
    const dist = e.position.distanceTo(me)
    if (dist > r) continue
    const ranged = isRangedMob(e.name)
    out.push({ id: e.id, name: e.name ?? '', dist, ranged, flying: FLYING.has(e.name ?? ''), los: ranged ? lineOfSight(bot, e) : true, pos: e.position })
  }
  return out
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
