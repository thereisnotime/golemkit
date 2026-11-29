// Fight or flee against slow melee mobs, pure and unit tested (test/stand-plan.test.ts).
//
// Why: Pax died three times in a row turning its back on one or two zombies. Every flight from a
// mob that is already in reach costs a hit as it turns, a hungry bot (food 6 or less) cannot
// sprint and is caught again, and the escape routes (home, chokepoint, climb out, sprint) each
// started with that free hit. A player with a sword (or even bare hands at full health) just
// fights a lone zombie: sprint hits knock it back, spacing keeps it out of reach, and the fight
// is over in a few seconds.
//
// The rule compares two estimates for the mobs close by, when every one of them is a slow melee
// mob (zombie, zombie villager, husk, drowned on land; not babies, which are fast):
//   fight: the time to kill them one after the other with the best weapon carried (its damage,
//          its cooldown, but never faster than a hit per 0.5 s: the mob's invulnerability
//          frames), times each mob's damage per second after armour and difficulty, times
//          `standLanded` (the share of its swings that land against spacing and knockback)
//   flee:  the hits a mob within 3 blocks lands as the bot turns (`standTurnHits`), one more
//          per mob within 6 when the bot is too hungry to sprint, one more per mob when it is
//          cornered (underground, no route)
// It stands when the fight leaves at least `standMargin` health, or when the fight costs no
// more than running. Otherwise it has no opinion and the retreat rules decide as before.
// Anything else close (an archer, a spider, a creeper, three zombies) is not this rule's call.
import { MOB_HITS, afterArmour, difficultyDamage, type Defence, type Difficulty, type RetreatSettings } from './retreatPlan.ts'

/** Melee mobs a walking player outruns and a player with a sword handles one or two at a time. */
export const SLOW_MELEE = new Set(['zombie', 'zombie_villager', 'husk', 'drowned'])

/** Vanilla invulnerability after a hit: 10 ticks. Hits faster than this do (almost) nothing. */
export const HURT_COOLDOWN_MS = 500
/** Mob health when its metadata does not say (all four slow melee mobs have 20). */
const DEFAULT_MOB_HEALTH = 20
/** Mobs closer than this take part in the estimate. */
export const STAND_RADIUS = 8
/** The bot reaches a mob at about this distance (its own reach is 3 from the eyes). */
const REACH = 2

export interface StandMob {
  name: string
  dist: number
  /** Health from the entity's metadata, when known. */
  health?: number | null
  baby?: boolean
  /** Standing in water (a drowned in water is not slow). */
  inWater?: boolean
  /** Ranged mobs that cannot see the bot (no line of sight) do not count against standing. */
  los?: boolean
  ranged?: boolean
}

export type StandSettings = Pick<RetreatSettings, 'standGround' | 'standMobs' | 'standMargin' | 'standLanded' | 'standTurnHits' | 'standFists'>

export interface StandInput {
  health: number
  food: number
  /** Hostiles around (any kind); the rule looks at those within STAND_RADIUS. */
  mobs: readonly StandMob[]
  /** Best melee weapon carried: damage per hit (1 bare-handed) and full cooldown, ms. */
  weapon: { name: string | null, damage: number, cooldownMs: number }
  defence: Defence
  difficulty?: Difficulty | null
  /** Share of hits a shield in the offhand blocks (retreat.shieldBlocks), when one is there. */
  shieldBlocks?: number
  /** No way out worth the name: underground, or every escape route refused. */
  cornered?: boolean
  settings: StandSettings
}

export interface StandDecision {
  stand: boolean
  why: string
  /** Expected damage taken fighting them all, and running. */
  fightDamage: number
  fleeDamage: number
}

const round = (x: number) => Math.round(x * 10) / 10

/** Food at or below this stops sprinting (vanilla). */
export const SPRINT_FOOD = 6

/**
 * Whether to stand and fight the slow melee mobs close by instead of leaving, or null when the
 * rule doesn't apply (off, nothing close, something other than one or two slow melee mobs).
 * `stand: false` means fighting looks worse than running: the caller's retreat rules decide.
 */
export function standDecision (i: StandInput): StandDecision | null {
  const s = i.settings
  if (!s.standGround || i.health <= 0) return null
  const close = i.mobs.filter(m => m.dist <= STAND_RADIUS && !(m.ranged && m.los === false))
  if (!close.length) return null
  if (close.some(m => !SLOW_MELEE.has(m.name) || m.baby || (m.name === 'drowned' && m.inWater))) return null
  if (close.length > s.standMobs) return null
  const fists = i.weapon.damage <= 1
  if (fists && !s.standFists) return null
  const block = i.defence.shield ? Math.max(0, Math.min(1, i.shieldBlocks ?? 0)) : 0
  const swingS = Math.max(i.weapon.cooldownMs, HURT_COOLDOWN_MS) / 1000
  const dmg = Math.max(0.5, i.weapon.damage)
  // nearest first: that's the order the fight takes them in
  const order = close.slice().sort((a, b) => a.dist - b.dist)
  let t = 0
  let fight = 0
  let flee = 0
  const canSprint = i.food > SPRINT_FOOD
  for (const m of order) {
    const h = MOB_HITS[m.name]!
    const per = afterArmour(difficultyDamage(h.damage, i.difficulty), i.defence) * (1 - block)
    const hp = typeof m.health === 'number' && m.health > 0 ? m.health : DEFAULT_MOB_HEALTH
    const arrive = Math.max(0, m.dist - REACH) / h.speed
    // it can be hit once it is in reach and the one before it is dead
    t = Math.max(t, arrive) + Math.ceil(hp / dmg) * swingS
    // swings it gets in from arriving until it dies, of which standLanded land
    const swings = Math.max(0, t - arrive) / h.cooldown
    fight += swings * s.standLanded * per
    const turnHits = (m.dist <= 3 ? s.standTurnHits : 0) + (!canSprint && m.dist <= 6 ? 1 : 0) + (i.cornered ? 1 : 0)
    flee += turnHits * per
  }
  fight = round(fight)
  flee = round(flee)
  const what = `${order.length > 1 ? `${order.length} ` : ''}${[...new Set(order.map(m => m.name))].join(', ')}`
  const by = fists ? 'bare-handed' : `with a ${i.weapon.name ?? 'weapon'}`
  if (i.health - fight >= s.standMargin) return { stand: true, why: `${what} ${by}: about ${Math.round(fight)} damage to win at health ${Math.ceil(i.health)}`, fightDamage: fight, fleeDamage: flee }
  if (fight <= flee) return { stand: true, why: `${what} ${by}: running costs more (about ${Math.round(flee)}) than fighting (about ${Math.round(fight)})`, fightDamage: fight, fleeDamage: flee }
  return { stand: false, why: `${what} ${by}: fighting costs about ${Math.round(fight)} at health ${Math.ceil(i.health)}, running about ${Math.round(flee)}`, fightDamage: fight, fleeDamage: flee }
}
