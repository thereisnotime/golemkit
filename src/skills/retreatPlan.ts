// Fights, pure and unit tested (test/retreat-plan.test.ts): what mobs hit for (MOB_HITS, the
// difficulty, armour, toughness, protection), settings.retreat for leaving a fight and coming
// back (recoverStep), and which way home lies. Whether to leave and where to go is the safety
// planner's call (safetyPlan.ts); escape.ts runs the routes.
//
// Why: Pax died 62 times in `defend`, median health 1.7 before the last hit, with no armour and
// a stone sword. The old rule left at 4 health, which against two zombies is one swing from death.
import { z } from 'zod'

// ---- settings ----

/** settings.retreat (profile `settings: retreat:`, live with config_set retreat.*). */
export const RetreatSchema = z.object({
  enabled: z.boolean().default(true).describe('leave a fight when the safety planner says fighting on costs more than leaving; off = the old fixed rule (back off to eat at 4 health)'),
  returnAbove: z.number().min(1).max(20).default(16).describe('after escaping, come back to the fight only at this health or more'),
  healSeconds: z.number().min(0).max(600).default(60).describe('longest wait for health to come back after escaping'),
  comeBack: z.boolean().default(true).describe('after healing, fight the mobs still around (at home after going home, where it left otherwise)'),
  maxEscapes: z.number().int().min(0).max(10).default(2).describe('escapes per defend run; after that it fights where it stands'),
  closeDoors: z.boolean().default(true).describe('shut open doors next to it once home'),
  pillarHeight: z.number().int().min(1).max(4).default(2).describe('blocks to pillar up (2 is above zombie reach, low enough to hit down)'),
  sprintDistance: z.number().min(6).max(48).default(24).describe('how far to sprint away from the threats')
})
export type RetreatSettings = z.infer<typeof RetreatSchema>
export const RETREAT_DEFAULTS: RetreatSettings = RetreatSchema.parse({})

/** settings.retreat merged over the defaults; a value that doesn't fit its schema keeps the default. */
export function retreatSettings (raw: unknown): RetreatSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const out: Record<string, unknown> = { ...RETREAT_DEFAULTS }
  for (const [k, schema] of Object.entries(RetreatSchema.shape)) {
    if (o[k] === undefined) continue
    const r = (schema as z.ZodType).safeParse(o[k])
    if (r.success) out[k] = r.data
  }
  return out as RetreatSettings
}

// ---- mob damage ----

export interface MobHit {
  /** Damage per hit on Normal before armour (vanilla 1.21, held weapons included where mobs spawn with them). */
  damage: number
  /** Seconds between hits on Normal (and on Hard where it differs). */
  cooldown: number
  cooldownHard?: number
  /** Shoots from range (needs a line of sight); else melee. */
  ranged?: boolean
  /** Walking speed, blocks per second (approach time). */
  speed: number
}

const melee = (damage: number, speed = 2.3, cooldown = 1): MobHit => ({ damage, cooldown, speed })
const shooter = (damage: number, cooldown: number, cooldownHard?: number): MobHit => ({ damage, cooldown, ranged: true, speed: 2.5, ...(cooldownHard ? { cooldownHard } : {}) })

/**
 * Per-hit damage and timing by mob (Normal difficulty). Creepers are left out: the blast is the
 * fight loop's creeper rules' business, and counting it here would make every creeper a retreat.
 */
export const MOB_HITS: Record<string, MobHit> = {
  zombie: melee(3), husk: melee(3), drowned: melee(3), zombie_villager: melee(3),
  zombified_piglin: melee(8), piglin: melee(5), piglin_brute: melee(13, 3.5), wither_skeleton: melee(8),
  spider: melee(2, 3), cave_spider: melee(3, 3), // cave spider: 2 plus poison
  enderman: melee(7, 3), vindicator: melee(13, 3.5), ravager: melee(12, 3, 2), hoglin: melee(6, 3, 1.5), zoglin: melee(6, 3, 1.5),
  slime: melee(4, 2), magma_cube: melee(6, 2), silverfish: melee(1, 2.5), endermite: melee(2, 2.5),
  wolf: melee(4, 3.5), polar_bear: melee(6, 2.5), bee: melee(2, 3), goat: melee(2, 2.5, 3), vex: melee(9, 5),
  phantom: { damage: 2, cooldown: 4, speed: 6 }, warden: melee(30, 2.5, 1.5),
  skeleton: shooter(3.5, 2, 1), stray: shooter(3.5, 2, 1), bogged: shooter(3.5, 3.5, 2.5),
  pillager: shooter(4, 2.5), witch: shooter(6, 3), blaze: shooter(5, 1.7), ghast: shooter(6, 3),
  guardian: shooter(6, 3), elder_guardian: shooter(8, 3), evoker: shooter(6, 5), breeze: shooter(1, 2)
}
const UNKNOWN_HOSTILE: MobHit = melee(4)
const NO_HIT = new Set(['creeper'])

export function mobHit (name: string): MobHit | null {
  if (NO_HIT.has(name)) return null
  return MOB_HITS[name] ?? UNKNOWN_HOSTILE
}

export type Difficulty = 'peaceful' | 'easy' | 'normal' | 'hard'

/** Vanilla difficulty scaling of damage a mob does to a player: easy min(d/2+1, d), hard x1.5. */
export function difficultyDamage (d: number, difficulty: Difficulty | null | undefined): number {
  if (difficulty === 'peaceful') return 0
  if (difficulty === 'easy') return Math.min(d / 2 + 1, d)
  if (difficulty === 'hard') return d * 1.5
  return d
}

// ---- armour ----

const ARMOUR: Record<string, { head: number, torso: number, legs: number, feet: number, tough: number }> = {
  leather: { head: 1, torso: 3, legs: 2, feet: 1, tough: 0 },
  golden: { head: 2, torso: 5, legs: 3, feet: 1, tough: 0 },
  chainmail: { head: 2, torso: 5, legs: 4, feet: 1, tough: 0 },
  iron: { head: 2, torso: 6, legs: 5, feet: 2, tough: 0 },
  diamond: { head: 3, torso: 8, legs: 6, feet: 3, tough: 2 },
  netherite: { head: 3, torso: 8, legs: 6, feet: 3, tough: 3 }
}
const SLOT: Record<string, 'head' | 'torso' | 'legs' | 'feet'> = { helmet: 'head', chestplate: 'torso', leggings: 'legs', boots: 'feet' }

export interface Defence {
  /** Armour points worn (0-20+). */
  points: number
  /** Armour toughness worn. */
  toughness: number
  /** Enchantment protection factor (protection I-IV is 1-4 per piece), capped at 20 by the game. */
  epf?: number
  /** A shield in the offhand. */
  shield?: boolean
}

/** Armour points and toughness of the worn pieces (item names; anything else counts 0). */
export function armourDefence (worn: readonly (string | null | undefined)[]): { points: number, toughness: number } {
  let points = 0
  let toughness = 0
  for (const n of worn) {
    if (!n) continue
    if (n === 'turtle_helmet') { points += 2; continue }
    const m = /^([a-z]+)_(helmet|chestplate|leggings|boots)$/.exec(n)
    const mat = m ? ARMOUR[m[1]!] : undefined
    if (!m || !mat) continue
    points += mat[SLOT[m[2]!]!]
    toughness += mat.tough
  }
  return { points, toughness }
}

/** Damage left after armour (vanilla 1.21: armour - 4d/(toughness+8), at least armour/5, at most 20, 4% each) and protection. */
export function afterArmour (damage: number, d: Pick<Defence, 'points' | 'toughness' | 'epf'>): number {
  const f = Math.min(20, Math.max(d.points / 5, d.points - 4 * damage / (d.toughness + 8)))
  const armoured = damage * (1 - f / 25)
  return armoured * (1 - Math.min(20, d.epf ?? 0) / 25)
}

// ---- risk ----

export interface Threat {
  name: string
  /** Distance from the bot, blocks. */
  dist: number
  /** Line of sight (ranged mobs only shoot with one). Default true. */
  los?: boolean
}

/**
 * Ground mobs that run down a sprinting bot: running or walking home only turns its back.
 * Flyers (phantoms, vexes) are left out here; the safety planner treats them on their own.
 */
export const OUTRUN_US = new Set(['vindicator', 'ravager', 'wolf', 'piglin_brute', 'hoglin', 'zoglin'])

/**
 * Whether home lies on the threats' side: the direction home is within 60 degrees of the
 * threats' centre and a threat is closer than home. Vectors are relative to the bot.
 */
export function homeThroughThreats (home: { x: number, z: number }, threats: readonly { x: number, z: number }[]): boolean {
  const hd = Math.hypot(home.x, home.z)
  if (!threats.length || hd < 2) return false
  for (const t of threats) {
    const td = Math.hypot(t.x, t.z)
    if (td < 1 || td > hd) continue
    const cos = (home.x * t.x + home.z * t.z) / (hd * td)
    if (cos > 0.5) return true
  }
  return false
}

// ---- after escaping ----

export type RecoverStep = 'eat' | 'wait' | 'fight' | 'healed' | 'give_up'

/**
 * One step of recovering after an escape: fight when a mob is right on it, eat when that heals
 * (hungry and has food), stop when healthy enough to come back (`returnAbove`), give up waiting
 * after `healSeconds`, else wait for regeneration.
 */
export function recoverStep (i: { health: number, food: number, hasFood: boolean, mobInReach: boolean, elapsedMs: number, settings: Pick<RetreatSettings, 'returnAbove' | 'healSeconds'> }): RecoverStep {
  if (i.mobInReach) return 'fight'
  if (i.health >= i.settings.returnAbove) return 'healed'
  if (i.elapsedMs >= i.settings.healSeconds * 1000) return 'give_up'
  if (i.hasFood && i.food < 20) return 'eat'
  return 'wait'
}
