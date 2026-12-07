// What keeps the bot alive right now: one pure planner (test/safety-plan.test.ts) instead of a
// ladder of special cases (stay_safe's danger switch, the retreat route order, stand or flee,
// night shelter, ranged cover, the creeper technique, eat before a fight).
//
// It takes a snapshot of the situation (health, food, armour, shield, weapon, blocks and food
// carried, time to dawn, home and bed, threats with distance, line of sight and fuse, the ground
// it stands on, burning) and scores a fixed set of options by the damage expected over a horizon (60 s by
// day, until dawn at night up to 300 s), plus a penalty for the chance that damage kills it:
//
//   fight    kill the threats one after the other with the best weapon carried; each mob hits
//            from when it arrives until it dies (melee: `landed` of its swings land; ranged: when
//            it has a line of sight); a creeper adds its blast times the chance it swells in reach;
//            shooters and flyers 5+ blocks off are shot with a bow and arrows when it has them,
//            else walked up to (behind a raised shield, which stops most arrows); a ghast without
//            a bow is out of reach
//   flee     the hits mobs in reach land as it turns (`turnHits`), one more each when too hungry to
//            sprint, arrows until out of range; refused when a mob that outruns it is close
//   cover    (shooters with a line to it) the arrows until it is behind a block (the quickest of a
//            cover spot, a wall where it stands and digging in: params.how), the melee mobs that
//            keep hitting it there, then what is left once the shooters are still there (nothing
//            by day for undead that burn)
//   shelter  enclose itself until morning (or until the mobs leave): dig down and seal, wall
//            itself in with carried blocks, or a pillar against melee mobs only; walks to land
//            first on ice or water and out of a protected area first; digs in only where the
//            hole can be sealed (sealPlan.ts), else walks to the nearest ground that can (digSpot);
//            costs `shelterCost`
//   go_home  the walk at `walkFactor` x the distance, exposed to whatever the night spawns; refused
//            when the walk takes longer than the horizon (a home far away is no refuge from this;
//            head_home walks there by day in legs)
//   sleep    at night with a bed close and no mob within 8
//   hold     stay put (under a roof, in its hole, resting at low health)
//   eat      1.6 s of eating, then the best other option with the food (and sprint) it gives
//   creeper  bait an unlit creeper so it blows up out of reach (never near the base)
//   none     carry on: every threat hits undefended and the night does what it does
//
// Only threats that can get at the bot now count for fighting, running and taking cover
// (`threatens`): a shooter with a line of sight within its range, a melee mob with a way to it, and
// nothing at all for a bot sealed in. An option whose goal already holds (nothing left to run from,
// no shooter that sees it, sealed in, home) is refused (`alreadyDone`), so carrying on wins and
// the work behaviours get the body back. An option that ran `noProgressRepeats` times in
// `noProgressWindowS` with nothing changing (same spot, same mobs, same health) is passed over for
// `noProgressCooldownS`, doubling each time in a row up to `noProgressMaxCooldownS`
// (`noteSafetyRun`, `ineffectiveOptions`): what it measurably does is nothing, which is what
// carrying on does too. Pax "fled" from a pillager 2299 times from a sealed pit, each run a
// success without a step.
//
// Fire: a burning zombie's hits set the bot alight (0.3 and 2 s per difficulty level, through
// armour), so fighting it costs the fire too; an undead burning by day dies by itself, so its
// contact ends there and a slow one is not worth turning on.
//
// Being out at night costs `nightDps` a second, scaled by armour and weapon. Burning adds a point a
// second for the fire left (`burningS`: 8 s after fire, 15 after lava) to every option, so the
// chance of dying counts it. The option with the
// lowest loss wins when it beats carrying on by `minGain`; the running option counts `stick`
// cheaper so it doesn't flap at the edge. Two hard rules come first: a lit creeper in blast range
// (get out or shield it), then drowning (get air).
//
// With no dawn coming (the clock stopped at night: `frozen`, core/clock.ts; or dark by day) there
// is no "until morning": the day horizon, carrying on scored where it stands, shelter only from
// mobs in reach and until they leave, and holding sealed in capped by `frozenHoldMinutes`.
import { z } from 'zod'
import { MOB_HITS, mobHit, afterArmour, difficultyDamage, OUTRUN_US, type Defence, type Difficulty } from './retreatPlan.ts'
import { creeperEscape, CREEPER_FUSE_MS, LEAP_GAIN } from './techniques.ts'

export const SafetySchema = z.object({
  enabled: z.boolean().default(true).describe('the safety planner picks what keeps the bot alive (stay_safe, the reflexes\' fight or flee, escape routes, creeper technique); off = stay_safe does nothing and fights are only left at 4 health'),
  horizon: z.number().min(10).max(600).default(60).describe('seconds ahead each option is scored over by day'),
  nightHorizon: z.number().min(30).max(900).default(300).describe('at night: until dawn, at most this many seconds'),
  deathWeight: z.number().min(0).max(200).default(30).describe('health points a likely death counts for on top of the damage'),
  minGain: z.number().min(0).max(20).default(1).describe('act only when the best option beats carrying on by this much (health points)'),
  stick: z.number().min(0).max(10).default(1).describe('the option already running counts this much cheaper, so it does not flap at the edge'),
  nightDps: z.number().min(0).max(2).default(0.25).describe('damage a second out in the open at night (or in the dark) with no armour and a sword: what the night spawns'),
  dayDps: z.number().min(0).max(1).default(0.03).describe('damage a second roaming by day (chores, caves): makes a badly hurt bot rest'),
  landed: z.number().min(0.1).max(1).default(0.5).describe('share of a melee mob\'s swings that land while the bot fights it with spacing and knockback'),
  turnHits: z.number().min(0).max(4).default(2).describe('hits a mob within 3 blocks lands as the bot turns to run'),
  shieldBlocks: z.number().min(0).max(1).default(0.4).describe('share of hits a shield in the offhand blocks'),
  shelterCost: z.number().min(0).max(30).default(3).describe('cost of digging in or walling itself in (a lost night, a hole), health points'),
  escortCost: z.number().min(0).max(40).default(10).describe('cost of leaving the player it guards, health points'),
  baitCost: z.number().min(0).max(40).default(3).describe('cost of baiting a creeper (a crater, no gunpowder, a misjudged step), health points'),
  maxShelterTries: z.number().int().min(1).max(10).default(4).describe('failed shelter attempts in a row before it only holds its ground'),
  maxExitWalk: z.number().min(0).max(128).default(56).describe('walk at most this far out of a protected area (spawn) to dig in'),
  walkFactor: z.number().min(1).max(3).default(1.4).describe('path length over straight distance, for walks home, to land and out of protection'),
  frozenHoldMinutes: z.number().min(1).max(240).default(10).describe('with no dawn coming (the clock stopped at night, or dark where it stands), stay sealed in at most this long unless a mob is within 8 blocks'),
  noProgressRepeats: z.number().int().min(2).max(50).default(3).describe('the same option finishing this many times in a row with nothing changed (same spot, same mobs, same health) counts as not working'),
  noProgressWindowS: z.number().min(10).max(3600).default(120).describe('within this many seconds'),
  noProgressCooldownS: z.number().min(10).max(3600).default(180).describe('an option that is not working is passed over this long (it changed nothing, so it gains nothing over carrying on); doubles each time in a row'),
  noProgressMaxCooldownS: z.number().min(10).max(86_400).default(1800).describe('the longest an option that is not working is passed over')
})
export type SafetySettings = z.infer<typeof SafetySchema>
export const SAFETY_DEFAULTS: SafetySettings = SafetySchema.parse({})

/** settings.safety over the defaults; a value that fails its schema keeps the default. */
export function safetySettings (raw: unknown): SafetySettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const out: Record<string, unknown> = { ...SAFETY_DEFAULTS }
  for (const [k, schema] of Object.entries(SafetySchema.shape)) {
    if (o[k] === undefined) continue
    const r = (schema as z.ZodType).safeParse(o[k])
    if (r.success) out[k] = r.data
  }
  return out as SafetySettings
}

export type SafetyOption = 'none' | 'hold' | 'fight' | 'flee' | 'cover' | 'shelter' | 'go_home' | 'sleep' | 'eat' | 'creeper' | 'air'
export type ShelterMethod = 'dig' | 'enclose' | 'pillar'

export interface SafetyThreat {
  name: string
  dist: number
  /** Line of sight (shooters only shoot with one). Default true. */
  los?: boolean
  /** A creeper's fuse is lit, and for how long (ms). */
  lit?: boolean
  litMs?: number
  baby?: boolean
  /** Standing in water (a drowned there swims fast). */
  inWater?: boolean
  /** Health from its metadata, when known. */
  health?: number | null
  /** A melee mob has a way to the bot (not walled out). Default true. */
  reachable?: boolean
  /** On fire (entity flag): a burning zombie's hits set the bot on fire; by day an undead one burns down by itself. */
  burning?: boolean
}

export interface SafetySituation {
  health: number
  food: number
  defence: Defence
  /** Best melee weapon carried: damage per hit (1 bare-handed) and full cooldown, ms. */
  weapon: { name: string | null, damage: number, cooldownMs: number }
  /** A bow or crossbow with arrows (and ranged combat on): damage per arrow and seconds per shot. */
  bow?: { damage: number, cooldownMs: number } | null
  hasFood: boolean
  /** Filler blocks carried (dirt, cobblestone, planks...). */
  blocks: number
  difficulty?: Difficulty | null
  night: boolean
  /** Seconds until morning (night only). */
  toDawnS?: number
  /** Light below 8 where it stands (block light, or sky light less the night's dimming) when no dawn lights it: a cave by day, or anywhere unlit at a night that does not end. Mobs spawn there. */
  dark?: boolean
  /** The day/night cycle is stopped (core/clock.ts timeFrozen): a night that never ends. */
  frozen?: boolean
  /** Seconds it has been sealed in so far (the cap on holding with no dawn coming). */
  sealedS?: number
  /** Home in this dimension, null without one. */
  home: { dist: number, throughThreats?: boolean } | null
  atHome?: boolean
  /** A bed it can sleep in, and how far. */
  bed?: { dist: number } | null
  threats: readonly SafetyThreat[]
  /** A block over its head. */
  roofed?: boolean
  /** Closed in: its own bunker, a sealed pit. */
  sealed?: boolean
  onIce?: boolean
  inWater?: boolean
  /** Head under water and the air running out (airPlan.airTrigger). */
  drowning?: boolean
  /** A dug shelter can be sealed here (sealPlan.sealRead): a block carried, the shaft drops one with the tools carried, or snowballs for a snow block; never over powder snow. */
  diggable?: boolean
  /** Seconds to dig in and seal here (sealRead's digS); unknown: 3.5. */
  digS?: number
  /** Walk to the nearest ground where a dug shelter can be sealed, blocks, when it can't be here (null: none within 8). */
  digSpot?: number | null
  /** Blocks needed to wall itself in where it stands (open cells around feet and head, plus a roof). */
  encloseBlocks?: number
  protectedHere?: boolean
  /** Walk to the nearest spot outside the protected area, blocks. */
  exitDist?: number | null
  /** Walk to dry diggable ground, blocks (on ice or in water). */
  landDist?: number | null
  /** Open ground to run on away from the melee mobs, blocks (runRoom), up to 24; null: not looked at. */
  runRoom?: number | null
  canDig: boolean
  canPlace: boolean
  /** Free blocks above its head (pillar). */
  headroom?: number
  /** Why it can't build or dig where it stands (powder snow, magma...), null when it can. */
  hazard?: string | null
  /** Seconds of burning ahead (burningSeconds): 1 damage a second on top of every option. */
  burningS?: number
  /** Guarding a player (bodyguard). */
  escorting?: boolean
  /** Walk to the nearest block between it and the shooters, blocks (null: none known). */
  coverDist?: number | null
  /** Seconds to build a wall against the shooters where it stands (null: none fits). Unknown: 1.4 with 2+ blocks. */
  wallS?: number | null
  /** Seconds to dig in where it stands (null: it can't). Unknown: 1.8 when the floor can be dug. */
  digInS?: number | null
  /** Within the creeper baseRadius of home: no baiting there. */
  nearBase?: boolean
  /** Shelter attempts that failed in a row. */
  shelterFails?: number
  /** go_home failed recently and is backing off. */
  homeBlocked?: boolean
  /** The option running now (hysteresis). */
  current?: SafetyOption | null
  /** Options switched off (stay_safe options, the actions the agent has). */
  allow?: Partial<Record<SafetyOption, boolean>>
  /** Options that ran lately without changing anything (ineffectiveOptions): passed over. */
  ineffective?: readonly SafetyOption[]
}

export interface ScoredOption {
  option: SafetyOption
  /** Expected damage over the horizon. */
  damage: number
  /** Chance that damage kills it. */
  death: number
  /** damage + deathWeight x death + fixed costs (shelter, bait, leaving an escort). */
  loss: number
  params: Record<string, unknown>
  why: string
}

export interface SafetyDecision {
  option: SafetyOption
  params: Record<string, unknown>
  why: string
  /** How much better than carrying on (loss of none minus loss of the pick). */
  gain: number
  /** A hard rule fired (lit creeper, drowning). */
  urgent: boolean
  /** Every option that was possible, best first. */
  scores: ScoredOption[]
  /** Options that were not possible and why. */
  refused: { option: SafetyOption, why: string }[]
}

// ---- the numbers ----

const WALK = 4.3
const SPRINT = 5.6
const MELEE_REACH = 2
const RANGED_REACH = 16
/** Share of a shooter's shots that hit a moving target. */
const RANGED_ACC = 0.7
const EAT_S = 1.6
const SPRINT_FOOD = 6
/** A bow is drawn at 5+ blocks; closer it is melee. */
const BOW_MIN = 5
/** Share of arrows a shield raised while closing in on a shooter stops. */
const SHIELD_RAISED = 0.9
/** How far a run goes: past the reach every threat is counted in (threatens). */
export const FLEE_DISTANCE = RANGED_REACH + 4
/** Open ground a run needs to shake melee mobs off, blocks. */
export const FLEE_ROOM = 16
const FLYERS = new Set(['phantom', 'ghast', 'vex', 'blaze', 'breeze', 'bee'])
/** Mobs a pillar doesn't keep off: they climb, teleport or reach up. */
const CLIMBERS = new Set(['spider', 'cave_spider', 'enderman', 'ravager', 'slime', 'magma_cube'])
/** With no dawn coming, holding past frozenHoldMinutes needs a mob this close. */
const HOLD_CLOSE = 8
/** Undead shooters that burn by day. */
const BURNS = new Set(['skeleton', 'stray', 'bogged'])
/** Health per mob when its metadata doesn't say. */
const MOB_HP: Record<string, number> = {
  zombie: 20, husk: 20, drowned: 20, zombie_villager: 20, skeleton: 20, stray: 20, bogged: 16, creeper: 20, spider: 16, cave_spider: 12,
  enderman: 40, witch: 26, pillager: 24, vindicator: 24, evoker: 24, phantom: 20, slime: 16, magma_cube: 16, silverfish: 8, endermite: 8,
  blaze: 20, ghast: 10, breeze: 30, piglin: 16, piglin_brute: 50, hoglin: 40, zoglin: 40, ravager: 100, warden: 500, vex: 14,
  guardian: 30, elder_guardian: 80, wither_skeleton: 20, zombified_piglin: 20, wolf: 8, polar_bear: 30, bee: 10, goat: 10
}

/** Fire damage a second while burning (vanilla: 1 every 20 ticks; armour does not stop it). */
const FIRE_DPS = 1
/** Zombie kin: a hit from one that is on fire sets the target on fire (vanilla Zombie.doHurtTarget). */
const IGNITERS = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin'])
/** Undead that catch fire in the sun (a helmet aside) and burn down to nothing. */
const SUN_BURNS = new Set(['zombie', 'zombie_villager', 'drowned', 'skeleton', 'stray', 'bogged', 'phantom'])
/** Chance a burning zombie's hit sets the target on fire, and for how many seconds: 0.3 and 2 per difficulty level. */
const IGNITE: Record<Difficulty, { p: number, s: number }> = { peaceful: { p: 0, s: 0 }, easy: { p: 0.3, s: 2 }, normal: { p: 0.6, s: 4 }, hard: { p: 0.9, s: 6 } }

const round = (x: number) => Math.round(x * 10) / 10

/** Standard normal CDF (Abramowitz and Stegun 7.1.26). */
function phi (x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2)
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2)
  return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2
}

/** Chance that `damage` expected (in hits of about 3) adds up to `health` or more. */
export function deathChance (damage: number, health: number): number {
  if (damage <= 0) return 0
  if (health <= 0) return 1
  return 1 - phi((health - damage) / (Math.sqrt(damage * 3) + 0.5))
}

/** Creeper blast at `dist` on Normal (vanilla: power 3, nothing past 6 blocks). */
export function blast (dist: number, defence: Defence, difficulty?: Difficulty | null): number {
  if (dist >= 6) return 0
  const e = 1 - dist / 6
  return afterArmour(difficultyDamage((e * e + e) / 2 * 42 + 1, difficulty ?? 'normal'), defence)
}

/** Chance a creeper swells in reach before it dies, by the hits it takes (knockback buys time each hit). */
export const swellChance = (hits: number) => Math.max(0, Math.min(0.9, 0.1 * hits - 0.2))

const ranged = (t: SafetyThreat) => !!MOB_HITS[t.name]?.ranged
/** A night that ends at dawn (not with the clock stopped). */
const endingNight = (s: SafetySituation) => s.night && !s.frozen
/**
 * Waiting for the morning is no way out: the clock is stopped at night, or it is dark here by day
 * (a cave) and stays so. Pure, exported for tests.
 */
export const noDawn = (s: Pick<SafetySituation, 'night' | 'frozen' | 'dark'>): boolean => (s.night && !!s.frozen) || (!s.night && !!s.dark)
const shooting = (t: SafetyThreat) => ranged(t) && t.los !== false && t.dist <= RANGED_REACH

/**
 * Can this mob hurt the bot now? The one definition the planner and the actions that carry out its
 * picks share (flee's "got away" is this turning false). A shooter needs a line of sight and to be
 * within its range; a melee mob a way to the bot (`reachable`) and to be within 16 blocks; nothing
 * gets at a bot sealed in (a lit creeper is the hard rule's). Pure.
 */
export function threatens (t: SafetyThreat, s: { sealed?: boolean } = {}): boolean {
  if (s.sealed) return false
  if (ranged(t)) return shooting(t)
  return t.reachable !== false && t.dist <= RANGED_REACH
}

/** The threats that can hurt it now, lit creepers left to the hard rule. */
const live = (s: SafetySituation, threats = s.threats) => threats.filter(t => !t.lit && threatens(t, s))

/**
 * Why an option has nothing left to do (its goal already holds), else null: running or fighting
 * with nothing that can reach it, cover with no shooter that sees it, shelter sealed in, going home
 * at home. Such an option is never picked, so carrying on wins. Pure.
 */
export function alreadyDone (option: SafetyOption, s: SafetySituation): string | null {
  switch (option) {
    case 'fight': case 'flee': return live(s).length ? null : 'nothing that can reach it now'
    case 'cover': return live(s).some(ranged) ? null : 'no shooter can see it'
    case 'shelter': return s.sealed ? 'already sealed in' : null
    case 'go_home': return s.atHome ? 'home already' : null
    default: return null
  }
}

interface Ctx { s: SafetySituation, o: SafetySettings, H: number }

/** Damage per second from one mob hitting every cooldown, after armour, shield and difficulty. */
function dps (t: SafetyThreat, c: Ctx): number {
  const h = mobHit(t.name)
  if (!h) return 0
  if (h.ranged && t.los === false) return 0
  const block = c.s.defence.shield ? c.o.shieldBlocks : 0
  const per = afterArmour(difficultyDamage(h.damage, c.s.difficulty), c.s.defence) * (1 - block)
  // a burning zombie's hits keep the bot alight while it is in contact (fire goes through armour)
  const fire = ignites(t, c) ? Math.min(FIRE_DPS, ignite(c).p * ignite(c).s * FIRE_DPS / h.cooldown) * (1 - block) : 0
  return per / h.cooldown * (h.ranged ? RANGED_ACC : 1) + fire
}

const perHit = (t: SafetyThreat, c: Ctx) => dps(t, c) * (mobHit(t.name)?.cooldown ?? 1)

const ignite = (c: Ctx) => IGNITE[c.s.difficulty ?? 'normal']
/** A melee hit from this mob may set the bot on fire: zombie kin on fire, not under water. */
const ignites = (t: SafetyThreat, c: Ctx) => !!t.burning && IGNITERS.has(t.name) && !c.s.inWater && !(t.name === 'drowned' && t.inWater)
/** The fire that goes on after contact with a burning zombie ends, from `hits` landed hits. */
function afterburn (t: SafetyThreat, c: Ctx, hits: number): number {
  if (!ignites(t, c) || hits <= 0) return 0
  const { p, s } = ignite(c)
  const block = c.s.defence.shield ? c.o.shieldBlocks : 0
  return (1 - (1 - p * (1 - block)) ** hits) * s * FIRE_DPS
}
/** Seconds a mob burning in daylight has left before the sun kills it (Infinity when it isn't). */
function burnLife (t: SafetyThreat, c: Ctx): number {
  if (!t.burning || !SUN_BURNS.has(t.name) || c.s.night || c.s.dark || t.inWater) return Infinity
  return (t.health && t.health > 0 ? t.health : MOB_HP[t.name] ?? 20) / FIRE_DPS
}

/** Seconds until a mob hits: melee walks up (babies and drowned in water faster), a shooter in range with a line shoots now. */
function arrival (t: SafetyThreat): number {
  const h = mobHit(t.name) ?? (t.name === 'creeper' ? { speed: 2.5, ranged: false } : null)
  if (!h) return Infinity
  if (h.ranged) return shooting(t) ? 0 : Infinity
  if (t.reachable === false) return Infinity
  const speed = h.speed * (t.baby ? 1.5 : 1) * (t.name === 'drowned' && t.inWater ? 2 : 1)
  return Math.max(0, t.dist - MELEE_REACH) / speed
}

/**
 * What the night (or a dark cave) costs a second here. Nothing sealed in, at home or while guarding
 * someone. At a night that never ends it goes by the light where it stands: dark ground costs the
 * night, lit ground the day.
 */
function exposure (c: Ctx, where: 'open' | 'roofed' | 'sealed'): number {
  const s = c.s
  if (where === 'sealed' || s.escorting) return 0
  const base = endingNight(s) ? c.o.nightDps : s.dark ? (s.night ? c.o.nightDps : c.o.nightDps / 2) : c.o.dayDps
  const armour = afterArmour(3, s.defence) / 3
  const weapon = s.weapon.damage <= 1 ? 1.5 : s.weapon.damage >= 7 ? 0.6 : 1
  const regen = s.food >= 18 ? 0.5 : 1
  return base * armour * weapon * regen * (where === 'roofed' ? 0.5 : 1)
}

const here = (s: SafetySituation): 'open' | 'roofed' | 'sealed' => s.sealed || s.atHome ? 'sealed' : s.roofed ? 'roofed' : 'open'

type Cost = { damage: number, extra?: number, params?: Record<string, unknown>, why: string } | string

/** Undefended: every mob hits from when it arrives until the horizon (or until the sun burns it down). */
function undefended (threats: readonly SafetyThreat[], c: Ctx, seconds: number): number {
  let d = 0
  for (const t of threats) {
    const contact = Math.max(0, Math.min(seconds, burnLife(t, c)) - arrival(t))
    d += dps(t, c) * contact + (contact < seconds ? afterburn(t, c, contact / (mobHit(t.name)?.cooldown ?? 1)) : 0)
  }
  return d
}

function fight (c: Ctx, threats = c.s.threats): Cost {
  const { s, o, H } = c
  const close = live(s, threats)
  if (!close.length) return 'nothing to fight'
  const canShoot = (m: SafetyThreat) => !!s.bow && (ranged(m) || FLYERS.has(m.name)) && m.dist >= BOW_MIN
  const ghast = close.find(m => m.name === 'ghast' && !canShoot(m))
  if (ghast) return 'a ghast and nothing to shoot it with'
  const swing = Math.max(s.weapon.cooldownMs, 500) / 1000 * (s.inWater ? 1.5 : 1)
  const hit = Math.max(0.5, s.weapon.damage)
  let t = 0
  let damage = 0
  const ends: number[] = []
  const walks: number[] = []
  const shot = new Set<SafetyThreat>()
  const order = close.slice().sort((a, b) => a.dist - b.dist)
  for (const m of order) {
    const hp = m.health && m.health > 0 ? m.health : MOB_HP[m.name] ?? 20
    // a shooter is walked up to, a melee mob walks up itself; a bow shoots from here when that is quicker
    const reach = ranged(m) ? Math.max(0, m.dist - 3) / WALK : arrival(m)
    const melee = Math.max(t, reach) + Math.ceil(hp / hit) * swing * (FLYERS.has(m.name) ? 2 : 1)
    const bowEnd = canShoot(m) ? t + Math.ceil(hp / s.bow!.damage) * s.bow!.cooldownMs / 1000 : Infinity
    if (bowEnd < melee) shot.add(m)
    walks.push(ranged(m) && !shot.has(m) ? Math.max(0, reach - t) : 0)
    const hits = shot.has(m) ? Math.ceil(hp / s.bow!.damage) : Math.ceil(hp / hit)
    t = Math.min(melee, bowEnd)
    ends.push(t)
    if (m.name === 'creeper') damage += swellChance(hits) * blast(2.5, s.defence, s.difficulty)
  }
  const shield = !!s.defence.shield
  order.forEach((m, i) => {
    const landed = ranged(m) || s.inWater ? 1 : o.landed * (m.baby ? 1.4 : 1)
    // walking up to a shooter behind a raised shield: most of its arrows hit the shield
    const raised = shield ? Math.min(walks[i]!, H) * SHIELD_RAISED : 0
    // in contact until it dies (to the sword, or to the sun when it burns by day); a burning zombie leaves the bot alight after
    const contact = Math.max(0, Math.min(ends[i]!, H, arrival(m) + burnLife(m, c)) - arrival(m) - raised)
    damage += dps(m, c) * Math.min(1, landed) * contact + afterburn(m, c, contact * Math.min(1, landed) / (mobHit(m.name)?.cooldown ?? 1))
  })
  damage += exposure(c, here(s)) * Math.max(0, H - t)
  const what = [...new Set(order.map(m => m.name))].join(', ')
  const bowed = shot.size > 0
  const arms = s.weapon.damage <= 1 ? 'bare hands' : `a ${s.weapon.name ?? 'weapon'}`
  return { damage, params: bowed ? { bow: true } : {}, why: `fight ${order.length > 1 ? `${order.length}: ` : ''}${what} with ${bowed ? `a bow${shot.size === order.length ? '' : ` and ${arms}`}` : arms}${shield && walks.some(w => w > 0) ? ', shield up' : ''} (about ${Math.round(t)} s)` }
}

function flee (c: Ctx, threats = c.s.threats): Cost {
  const { s, o, H } = c
  const close = live(s, threats)
  if (!close.length) return 'nothing to flee from'
  const catcher = close.find(t => t.dist <= 12 && (FLYERS.has(t.name) || OUTRUN_US.has(t.name) || (t.baby && !ranged(t)) || (t.name === 'drowned' && t.inWater)))
  if (catcher) return `a ${catcher.baby ? 'baby ' : ''}${catcher.name} would catch it`
  const sprint = s.food > SPRINT_FOOD
  let damage = 0
  for (const t of close) {
    if (ranged(t)) damage += dps(t, c) * (shooting(t) ? Math.min(4, (RANGED_REACH - t.dist) / (sprint ? SPRINT : WALK) + 1) : 0)
    else {
      const hits = (t.dist <= 3 ? o.turnHits : 0) + (!sprint && t.dist <= 6 ? 1 : 0)
      damage += perHit(t, c) * hits + afterburn(t, c, hits)
    }
  }
  // they are still about afterwards: a slow zombie follows (unless the sun burns it down first), a shooter takes another shot
  damage += close.reduce((a, t) => a + ((t.dist <= 8 && burnLife(t, c) > 10) || shooting(t) ? perHit(t, c) : 0), 0)
  // cornered (a walled yard, a cliff edge): the melee mobs catch up when the room runs out and keep on
  const cornered = s.runRoom != null && s.runRoom < FLEE_ROOM
  if (cornered) {
    const runFor = s.runRoom! / (sprint ? SPRINT : WALK)
    for (const t of close) if (!ranged(t)) damage += dps(t, c) * o.landed * Math.max(0, H - arrival(t) - runFor)
  }
  damage += exposure(c, 'open') * Math.max(0, H - 4)
  return { damage, extra: s.escorting ? o.escortCost : 0, params: { distance: FLEE_DISTANCE }, why: `run${sprint ? '' : ' (too hungry to sprint)'}${cornered ? ` (only ${Math.round(s.runRoom!)} blocks of room)` : ''}` }
}

function cover (c: Ctx): Cost {
  const { s, o, H } = c
  const shooters = live(s).filter(ranged)
  if (!shooters.length) return 'no shooter with a line to it'
  // the quickest way out of sight: a cover spot, a wall where it stands, digging in; else backing out of range
  const ways: [string, number | null, string][] = [
    ['spot', s.coverDist != null ? s.coverDist / 5 : null, `cover ${Math.round(s.coverDist ?? 0)} blocks off`],
    ['wall', s.wallS !== undefined ? s.wallS : s.canPlace && s.blocks >= 2 ? 1.4 : null, 'a wall where it stands'],
    ['dig', s.digInS !== undefined ? s.digInS : s.canDig && s.diggable && !s.onIce ? 1.8 : null, 'digging in']
  ]
  const way = ways.filter((w): w is [string, number, string] => w[1] !== null).sort((a, b) => a[1] - b[1])[0] ?? ['away', 4, 'backing out of range']
  const [mode, hide, how] = way
  let damage = shooters.reduce((a, t) => a + dps(t, c) * hide, 0)
  const melee = live(s).filter(t => !ranged(t))
  damage += melee.reduce((a, t) => a + dps(t, c) * o.landed * Math.max(0, H - arrival(t)), 0)
  // the shooters are still there afterwards, unless they burn
  const burn = !s.night && !s.dark && shooters.every(t => BURNS.has(t.name))
  if (burn) damage += exposure(c, 'roofed') * H
  else {
    const after: Ctx = { ...c, s: { ...s, health: s.health - damage } }
    const f = fight(after, shooters)
    const r = flee(after, shooters)
    const next = Math.min(typeof f === 'string' ? Infinity : f.damage, typeof r === 'string' ? Infinity : r.damage / 2)
    damage += Number.isFinite(next) ? next : exposure(c, here(s)) * H
  }
  return { damage, extra: s.escorting ? o.escortCost : 0, params: { cover: true, how: mode }, why: `hide from ${shooters.length > 1 ? `${shooters.length} shooters` : `a ${shooters[0]!.name}`} (${how})${burn ? ' until they burn' : ''}` }
}

function shelter (c: Ctx): Cost {
  const { s, o, H } = c
  if (s.sealed) return 'already sealed in'
  if ((s.shelterFails ?? 0) >= o.maxShelterTries) return `${s.shelterFails} shelters failed`
  if (s.hazard) return s.hazard
  if (!s.night && !s.dark && !live(s).length) return 'nothing to hide from by day'
  // no morning to wait for: hiding only from mobs in reach, never from the dark itself
  if (noDawn(s) && !live(s).length) return s.night ? 'no dawn to wait for (the clock is stopped)' : 'nothing in reach, and the dark here stays'
  // first get somewhere it may dig and build: out of a protected area, onto land
  let walk = 0
  const notes: string[] = []
  const params: Record<string, unknown> = { untilDay: endingNight(s) }
  if (s.protectedHere) {
    if (s.exitDist == null || s.exitDist > o.maxExitWalk) return 'protected here and no way out close'
    walk += s.exitDist
    params.exit = true
    notes.push(`walk ${Math.round(s.exitDist)} out of the protected area`)
  }
  const need = s.encloseBlocks ?? 9
  // walled in, it digs its way out again: no enclosing without digging. Nothing open around it:
  // walling in places nothing and changes nothing (it already stands in a closed cell that does
  // not count as sealed, e.g. one with water in it). Pax "walled itself in with 0 blocks" from a
  // skeleton every minute at full health.
  const enclose = need > 0 && s.canPlace && s.canDig && s.blocks >= need && !s.inWater
  const wet = s.onIce || s.inWater
  if (wet && !enclose) {
    if (s.landDist == null) return s.onIce ? 'on ice (it drops nothing) and no land known' : 'in water and no land known'
    walk += s.landDist
    params.land = true
    notes.push(`get to land ${Math.round(s.landDist)} blocks off`)
  }
  // the bunker refuses under a roof: it would dig into a cave. Where the hole can't be sealed (snow
  // dug by hand, ice, powder snow under, stone without a pickaxe) it digs only after walking to
  // ground that can (digSpot), never here
  const digHere = !!s.diggable && !s.roofed
  const digWalk = !wet && !digHere && s.digSpot != null ? s.digSpot : 0
  const dig = s.canDig && (wet ? !enclose : digHere || s.digSpot != null)
  const pillarOk = s.canPlace && s.blocks >= 2 && (s.headroom ?? 4) >= 2 && !s.inWater &&
    !s.threats.some(t => ranged(t) || FLYERS.has(t.name) || CLIMBERS.has(t.name))
  const methods: [ShelterMethod, number, number][] = []
  if (dig) methods.push(['dig', s.digS ?? 3.5, digWalk])
  if (enclose) methods.push(['enclose', need * 0.45, 0])
  if (pillarOk && !params.land && s.threats.length) methods.push(['pillar', 1.2, 0])
  if (!methods.length) {
    if (need === 0 && !wet) return 'walled in already where it stands, nothing to place'
    if (!s.canDig && !s.canPlace) return 'may neither dig nor place'
    return s.blocks < need && !s.diggable ? `nothing to seal with (${s.blocks} blocks, the ground here drops none and no ground near does)` : 'no way to close itself in here'
  }
  const sprint = s.food > SPRINT_FOOD
  let best: { damage: number, extra: number, method: ShelterMethod } | null = null
  for (const [method, build, toSpot] of methods) {
    const busy = (walk + toSpot) * o.walkFactor / WALK + build
    let damage = exposure(c, here(s)) * busy
    for (const t of s.threats) {
      if (t.lit) continue
      if (ranged(t) || FLYERS.has(t.name)) { damage += dps(t, c) * busy * (method === 'dig' ? 0.5 : 1); continue }
      // break contact first (a few blocks' sprint), then it catches up while the bot digs or builds
      const turn = t.dist <= 3 ? perHit(t, c) * o.turnHits : 0
      const after = arrival({ ...t, dist: t.dist + (t.dist <= 3 ? 7 : 0) })
      damage += turn + dps(t, c) * Math.max(0, busy - after) + (!sprint && t.dist <= 6 ? perHit(t, c) : 0)
    }
    const rest = Math.max(0, H - busy)
    damage += method === 'pillar' ? exposure(c, 'open') * 0.3 * rest : 0
    const extra = (method === 'pillar' ? o.shelterCost / 2 : o.shelterCost) + (s.escorting ? o.escortCost : 0)
    if (!best || damage + extra < best.damage + best.extra) best = { damage, extra, method }
  }
  params.method = best!.method
  if (best!.method === 'dig' && digWalk) { params.spot = true; notes.push(`walk ${Math.round(digWalk)} to ground it can seal`) }
  const verb = best!.method === 'dig' ? 'dig in and seal the hole' : best!.method === 'enclose' ? `wall itself in (${need} blocks)` : 'pillar up out of reach'
  return { damage: best!.damage, extra: best!.extra, params, why: [...notes, verb].join(', then ') + (endingNight(s) ? ' until morning' : s.night ? ' until the mobs leave' : '') }
}

function goHome (c: Ctx): Cost {
  const { s, o, H } = c
  if (!s.home) return 'no home'
  if (s.atHome) return 'home already'
  if (s.homeBlocked) return 'go_home failed a moment ago'
  const walkS = s.home.dist * o.walkFactor / WALK
  // not there within the horizon: home is no refuge from this (it only ends the exposure on arrival),
  // and the walk is the movement planner's (head_home, by day in legs). Pax respawned 3803 blocks
  // out and stay_safe picked go_home again and again without a step.
  if (walkS > H) return `home is ${Math.round(s.home.dist)} blocks off (about ${Math.round(walkS)} s): not there within the ${Math.round(H)} s that count`
  let damage = exposure(c, 'open') * Math.min(walkS, H)
  const r = flee(c)
  if (typeof r !== 'string') damage += r.damage - exposure(c, 'open') * Math.max(0, H - 4)
  else if (live(s).length) return r
  if (s.home.throughThreats) damage += s.threats.filter(t => !ranged(t) && t.dist <= 12).reduce((a, t) => a + dps(t, c) * 3, 0)
  // a bed beats home at night when both are there
  return { damage, extra: (s.escorting ? o.escortCost : 0) + (s.night && s.bed ? 0.5 : 0), params: {}, why: `walk home, ${Math.round(s.home.dist)} blocks (about ${Math.round(walkS)} s)` }
}

function sleep (c: Ctx): Cost {
  const { s, o } = c
  if (!s.night) return 'daytime'
  if (s.frozen) return 'the night does not end (the clock is stopped)'
  if (!s.bed || s.bed.dist > 32) return 'no bed close'
  const near = s.threats.find(t => t.dist <= 8)
  if (near) return `a ${near.name} within 8 blocks`
  const walkS = s.bed.dist * o.walkFactor / WALK
  return { damage: exposure(c, here(s)) * walkS, extra: s.escorting ? o.escortCost : 0, params: {}, why: `sleep in the bed ${Math.round(s.bed.dist)} blocks off` }
}

function hold (c: Ctx): Cost {
  const { s, H } = c
  const where = here(s)
  // sealed in, the mobs outside can't get at it (a creeper's blast aside, which the hard rule handles)
  const near = where === 'sealed' ? undefined : live(s)[0]
  if (near) return `a ${near.name} close`
  // no dawn coming: sealed in, it waits a while for the mobs to go, then carries on unless one is close
  if (where === 'sealed' && noDawn(s) && (s.sealedS ?? 0) >= c.o.frozenHoldMinutes * 60 && !s.threats.some(t => !t.lit && t.dist <= HOLD_CLOSE)) {
    return `sealed in ${Math.round((s.sealedS ?? 0) / 60)} min with no dawn coming`
  }
  // staying put in the dark with no dawn coming spares nothing: the dark keeps spawning
  const spared = noDawn(s) && where !== 'sealed' ? 1 : 0.7
  return { damage: exposure(c, where) * H * spared, params: {}, why: where === 'sealed' ? 'stay sealed in' : where === 'roofed' ? 'stay under cover' : 'stay put and rest' }
}

function bait (c: Ctx): Cost {
  const { s, o } = c
  const cr = s.threats.find(t => t.name === 'creeper' && !t.lit && t.dist <= 8 && threatens(t, s))
  if (!cr) return 'no creeper walking up'
  if (s.nearBase) return 'no baiting by the base'
  const others = s.threats.filter(t => t !== cr)
  return { damage: undefended(others, c, 5) + exposure(c, here(s)) * c.H, extra: o.baitCost, params: { mode: 'bait' }, why: 'bait the creeper into blowing up out of reach' }
}

function none (c: Ctx): Cost {
  const { s, H } = c
  // carrying on hands the body to the other behaviours, which walk out of a shelter: at night that
  // is the open, wherever it stands now (Pax sealed itself in, then a food search walked it out,
  // eight times in one night). By day a shelter is left anyway and costs next to nothing.
  // Only the time of day counts here, never the light where it stands: a sealed cell is always
  // dark, and counting that kept production Pax walled in for days of daylight.
  // With the clock stopped the night never ends, so there is no "until dawn" to weigh: carrying on
  // counts where it stands (production Pax held a shelter 18 hours at a frozen night).
  const where = endingNight(s) && !s.atHome ? 'open' : here(s)
  let damage = undefended(s.threats, c, H) + exposure(c, where) * H
  for (const t of s.threats) if (t.name === 'creeper' && !t.lit && t.dist <= 8 && t.reachable !== false) damage += blast(1.5, s.defence, s.difficulty) * 0.8
  return { damage, params: {}, why: 'carry on' }
}

const SCORERS: [SafetyOption, (c: Ctx) => Cost][] = [
  ['fight', fight], ['flee', flee], ['cover', cover], ['shelter', shelter], ['go_home', goHome],
  ['sleep', sleep], ['hold', hold], ['creeper', bait]
]

function scoreAll (c: Ctx, withEat: boolean): { scores: ScoredOption[], refused: { option: SafetyOption, why: string }[], base: ScoredOption } {
  const { s, o } = c
  const scores: ScoredOption[] = []
  const refused: { option: SafetyOption, why: string }[] = []
  const burn = burnDamage(s, c.H)
  const score = (option: SafetyOption, r: Cost): ScoredOption | null => {
    if (typeof r === 'string') { refused.push({ option, why: r }); return null }
    if (burn) r = { ...r, damage: r.damage + burn }
    const death = deathChance(r.damage, s.health)
    const loss = r.damage + o.deathWeight * death + (r.extra ?? 0) - (s.current === option ? o.stick : 0)
    return { option, damage: round(r.damage), death: Math.round(death * 1000) / 1000, loss: round(loss), params: r.params ?? {}, why: r.why }
  }
  const base = score('none', none(c))!
  for (const [option, f] of SCORERS) {
    if (c.s.allow?.[option] === false) { refused.push({ option, why: 'switched off' }); continue }
    const done = alreadyDone(option, c.s)
    if (done) { refused.push({ option, why: `already done: ${done}` }); continue }
    if (c.s.ineffective?.includes(option)) { refused.push({ option, why: 'not working lately: it ran again and again with nothing changed' }); continue }
    const x = score(option, f(c))
    if (x) scores.push(x)
  }
  if (withEat && s.allow?.eat !== false) {
    if (!s.hasFood || s.food >= 20) refused.push({ option: 'eat', why: s.hasFood ? 'not hungry' : 'no food' })
    else {
      // eating takes 1.6 s, then the best of the rest with the food (and sprint) it gives
      let damage = 0
      for (const t of s.threats) if (!t.lit) damage += dps(t, c) * Math.max(0, EAT_S - arrival(t))
      const next0 = { ...s, burningS: Math.max(0, (s.burningS ?? 0) - EAT_S) }
      damage += burnDamage(s, EAT_S)
      const food = Math.min(20, s.food + 6)
      const heal = food >= 18 && s.food < 18 ? Math.min(20 - s.health, 3) : 0
      const next = scoreAll({ ...c, s: { ...next0, health: s.health - damage, food } }, false)
      const then = [...next.scores, next.base].sort((a, b) => a.loss - b.loss)[0]!
      const death = deathChance(damage, s.health)
      scores.push({
        option: 'eat',
        damage: round(damage + then.damage),
        death: Math.round(death * 1000) / 1000,
        loss: round(damage - heal + o.deathWeight * death + then.loss - (s.current === 'eat' ? o.stick : 0)),
        params: { then: then.option },
        why: `eat first (food ${Math.round(s.food)}), then ${then.why}`
      })
    }
  }
  scores.sort((a, b) => a.loss - b.loss)
  return { scores, refused, base }
}

/**
 * Burning ahead, seconds: a fire keeps burning 8 s after the bot leaves it, lava 15 s; none in
 * water or with fire resistance. Pure.
 */
export function burningSeconds (b: { burning: boolean, inLava?: boolean, inWater?: boolean, fireResistance?: boolean }): number {
  if (!b.burning || b.inWater || b.fireResistance) return 0
  return b.inLava ? 15 : 8
}

/** Damage from burning over `seconds` (1 a second, vanilla on_fire). */
export function burnDamage (s: Pick<SafetySituation, 'burningS'>, seconds: number): number {
  return Math.min(s.burningS ?? 0, seconds)
}

/** The hard rules: a lit creeper in blast range, then drowning. Null when neither applies. */
export function hardRule (s: Pick<SafetySituation, 'threats' | 'drowning' | 'defence' | 'food'>): SafetyDecision | null {
  const lit = s.threats.filter(t => t.name === 'creeper' && t.lit && t.dist < 6).sort((a, b) => a.dist - b.dist)[0]
  if (lit) {
    const how = creeperEscape({ dist: lit.dist, msLeft: CREEPER_FUSE_MS - (lit.litMs ?? 0), shield: !!s.defence.shield, gain: s.food > SPRINT_FOOD ? LEAP_GAIN : undefined })
    const mode = how === 'shield' ? 'shield' : 'evade'
    return { option: 'creeper', params: { mode }, why: `creeper fusing ${lit.dist.toFixed(1)} blocks off: ${mode === 'shield' ? 'too close to outrun, shield up' : 'out of the blast'}`, gain: Infinity, urgent: true, scores: [], refused: [] }
  }
  if (s.drowning) return { option: 'air', params: {}, why: 'drowning: air first', gain: Infinity, urgent: true, scores: [], refused: [] }
  return null
}

/** What keeps the bot alive right now. */
export function safetyPlan (s: SafetySituation, o: SafetySettings = SAFETY_DEFAULTS): SafetyDecision {
  const hard = hardRule(s)
  if (hard) return hard
  if (!o.enabled || s.health <= 0) return { option: 'none', params: {}, why: o.enabled ? 'dead' : 'safety planner off', gain: 0, urgent: false, scores: [], refused: [] }
  const H = endingNight(s) ? Math.max(o.horizon, Math.min(o.nightHorizon, s.toDawnS ?? o.nightHorizon)) : o.horizon
  const { scores, refused, base } = scoreAll({ s, o, H }, true)
  const best = scores[0]
  const gain = best ? round(base.loss - best.loss) : 0
  if (!best || gain < o.minGain) return { option: 'none', params: {}, why: best ? `nothing beats carrying on by ${o.minGain} (best: ${best.why}, ${gain})` : 'nothing to do', gain, urgent: false, scores: [base, ...scores], refused }
  return { option: best.option, params: best.params, why: `${best.why} (expected ${Math.round(best.damage)} damage vs ${Math.round(base.damage)} carrying on)`, gain, urgent: false, scores: [...scores, base].sort((a, b) => a.loss - b.loss), refused }
}

/** Ways to deal with a creeper walking up: hit it, bait it or walk it away (the creeper watch, defend). */
export function creeperChoice (s: SafetySituation, o: SafetySettings = SAFETY_DEFAULTS): { how: 'hit' | 'bait' | 'away', why: string } {
  const cr = s.threats.filter(t => t.name === 'creeper' && !t.lit).sort((a, b) => a.dist - b.dist)[0]
  if (!cr) return { how: 'hit', why: 'no creeper' }
  const c: Ctx = { s: { ...s, threats: [cr] }, o, H: o.horizon }
  const opts: ['hit' | 'bait' | 'away', Cost][] = [['hit', fight(c)], ['bait', bait(c)], ['away', flee(c)]]
  let best: { how: 'hit' | 'bait' | 'away', loss: number, why: string } | null = null
  for (const [how, r] of opts) {
    if (typeof r === 'string') continue
    // walking away leaves it on its heels: it comes again (and blocks the work)
    const loss = r.damage + o.deathWeight * deathChance(r.damage, s.health) + (r.extra ?? 0) + (how === 'away' ? 4 : 0)
    if (!best || loss < best.loss) best = { how, loss, why: `${r.why}, about ${Math.round(r.damage)} damage` }
  }
  return best ?? { how: 'hit', why: 'nothing else possible' }
}

/** Seconds to morning at `timeOfDay` (ticks), 0 by day. */
export function toDawnS (timeOfDay: number): number {
  const t = ((timeOfDay % 24_000) + 24_000) % 24_000
  return t >= 12_542 && t <= 23_460 ? (23_460 - t) / 20 : 0
}

/**
 * The nearest point outside a protected area (spawn), searched along 8 directions (the one
 * towards `toward` first, so it ends up on the way home) in `step`-block steps out to `maxDist`,
 * then `margin` blocks further out. Null when every direction stays protected that far.
 */
export function exitPoint (pos: { x: number, z: number }, toward: { x: number, z: number } | null, isProtected: (p: { x: number, z: number }) => boolean, o: { step?: number, maxDist: number, margin: number }): { x: number, z: number, dist: number } | null {
  const step = Math.max(1, o.step ?? 4)
  const base = toward && Math.hypot(toward.x - pos.x, toward.z - pos.z) >= 1 ? Math.atan2(toward.z - pos.z, toward.x - pos.x) : 0
  let best: { x: number, z: number, dist: number } | null = null
  for (const k of [0, 1, -1, 2, -2, 3, -3, 4]) {
    const a = base + k * Math.PI / 4
    for (let d = step; d <= o.maxDist; d += step) {
      if (best && d + o.margin >= best.dist) break
      if (isProtected({ x: pos.x + Math.cos(a) * d, z: pos.z + Math.sin(a) * d })) continue
      const dist = d + o.margin
      best = { x: Math.round(pos.x + Math.cos(a) * dist), z: Math.round(pos.z + Math.sin(a) * dist), dist }
      break
    }
  }
  return best
}

/**
 * How far it can run away from the melee mobs: the longest straight run on open ground (feet and
 * head free, a floor at most 3 down, no water or lava) in the directions within 90 degrees of
 * straight away from them, up to `max` blocks. `cell` says what a block is. Pure.
 */
export function runRoom (start: { x: number, y: number, z: number }, away: { x: number, z: number }, cell: (x: number, y: number, z: number) => 'free' | 'solid' | 'liquid', max = 24): number {
  const len = Math.hypot(away.x, away.z)
  if (len < 1e-6) return max
  const base = Math.atan2(away.z, away.x)
  let best = 0
  for (const deg of [0, 30, -30, 60, -60, 90, -90]) {
    const a = base + deg * Math.PI / 180
    const dx = Math.cos(a); const dz = Math.sin(a)
    let y = Math.floor(start.y)
    let run = 0
    for (let d = 1; d <= max; d++) {
      const x = Math.floor(start.x + dx * d); const z = Math.floor(start.z + dz * d)
      // a step up, level, or down up to 3
      let ok = false
      for (const dy of [0, 1, -1, -2, -3]) {
        const yy = y + dy
        if (cell(x, yy, z) !== 'free' || cell(x, yy + 1, z) !== 'free') continue
        if (dy === 1 && cell(x, y + 2, z) !== 'free') continue
        const under = cell(x, yy - 1, z)
        if (under === 'liquid') break
        if (under !== 'solid') continue
        y = yy; ok = true; break
      }
      if (!ok) break
      run = d
    }
    best = Math.max(best, run)
    if (best >= max) break
  }
  return best
}

// ---- options that do nothing: the no-progress guard ----

/** One safety option that finished: where, against what, at what health. */
export interface SafetyRun {
  option: SafetyOption
  /** ms */
  at: number
  pos: { x: number, y: number, z: number }
  /** The kinds of mob about, sorted ("pillager,skeleton"). */
  threats: string
  health: number
}

export interface SafetyProgress {
  runs: SafetyRun[]
  /** Option -> until when (ms) it counts as not working. */
  until: Partial<Record<SafetyOption, number>>
  /** Option -> times in a row it was found not working (the cooldown doubles each). */
  strikes: Partial<Record<SafetyOption, number>>
  /** Option -> its last run (a run that changed something since clears the strikes). */
  last: Partial<Record<SafetyOption, SafetyRun>>
}

export const newSafetyProgress = (): SafetyProgress => ({ runs: [], until: {}, strikes: {}, last: {} })

/** Options that never count as not working: carrying on and holding still are meant to change nothing. */
const STILL = new Set<SafetyOption>(['none', 'hold', 'sleep', 'air'])

/** Two runs left things as they were: within a block, the same mobs, health within one point. Pure. */
export function sameOutcome (a: SafetyRun, b: SafetyRun): boolean {
  return Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y, a.pos.z - b.pos.z) <= 1 && a.threats === b.threats && Math.abs(a.health - b.health) < 1
}

/**
 * Notes an option that finished (ok or not). When it is the `noProgressRepeats`-th run in a row of
 * that option within `noProgressWindowS` that left everything as it was, the option counts as not
 * working for `noProgressCooldownS`, twice that the next time in a row, up to
 * `noProgressMaxCooldownS`. A run that changed something clears its strikes. Pure.
 */
export function noteSafetyRun (p: SafetyProgress, run: SafetyRun, o: SafetySettings = SAFETY_DEFAULTS): SafetyProgress {
  if (STILL.has(run.option)) return p
  const prev = p.last[run.option]
  const strikes = { ...p.strikes }
  if (prev && !sameOutcome(prev, run)) delete strikes[run.option]
  const last = { ...p.last, [run.option]: run }
  const runs = [...p.runs.filter(r => run.at - r.at <= o.noProgressWindowS * 1000), run]
  let same = 0
  for (let i = runs.length - 1; i >= 0; i--) {
    const r = runs[i]!
    if (r.option !== run.option || !sameOutcome(r, run)) break
    same++
  }
  if (same < o.noProgressRepeats) return { runs, until: p.until, strikes, last }
  const n = (strikes[run.option] ?? 0) + 1
  const cooldownS = Math.min(o.noProgressMaxCooldownS, o.noProgressCooldownS * 2 ** (n - 1))
  return { runs: runs.filter(r => r.option !== run.option), until: { ...p.until, [run.option]: run.at + cooldownS * 1000 }, strikes: { ...strikes, [run.option]: n }, last }
}

/** The options not working at `now` (for SafetySituation.ineffective). Pure. */
export function ineffectiveOptions (p: SafetyProgress, now: number): SafetyOption[] {
  return (Object.entries(p.until) as [SafetyOption, number][]).filter(([, until]) => until > now).map(([o]) => o)
}

/** The kinds of mob about, sorted and once each, for SafetyRun.threats (a second pillager wandering in and out is no change). Pure. */
export const threatNames = (threats: readonly { name: string }[]): string => [...new Set(threats.map(t => t.name))].sort().join(',')

/** The safety option each escape route carries out (escape.ts routes: home, shelter, flee). */
const ROUTE_OPTION: Record<string, SafetyOption> = { home: 'go_home', shelter: 'shelter', flee: 'flee' }

/**
 * The safety option a finished retreat carried out, from its result data ({ route }), for the
 * no-progress guard; null when it ran no route. Pure.
 */
export function retreatOption (data: unknown): SafetyOption | null {
  const route = (data as { route?: unknown } | null | undefined)?.route
  return typeof route === 'string' && Object.hasOwn(ROUTE_OPTION, route) ? ROUTE_OPTION[route]! : null
}

/**
 * Sealed in a shelter: is it still worth staying? Carrying on in the open (the rest of the night,
 * the mobs about) scored as if the hole were not there, against what the shelter costs. Gear
 * handed over in the hole, a full belly or the night nearly over make it cheaper than the hole:
 * production Pax sat sealed in after the owner gave it a diamond kit (2026-12-07). Pure.
 */
export function shelterStillWorth (s: SafetySituation, o: SafetySettings): { stay: boolean, open: number, why: string } {
  const plan = safetyPlan({ ...s, sealed: false }, o)
  const open = plan.scores.find(x => x.option === 'none')?.damage ?? Infinity
  const stay = open >= o.shelterCost - o.stick
  return { stay, open, why: `out in the open I'd expect ${open.toFixed(1)} damage, the shelter costs ${o.shelterCost}` }
}
