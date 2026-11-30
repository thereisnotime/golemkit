// What keeps the bot alive right now: one pure planner (test/safety-plan.test.ts) instead of a
// ladder of special cases (stay_safe's danger switch, the retreat route order, stand or flee,
// night shelter, ranged cover, the creeper technique, eat before a fight).
//
// It takes a snapshot of the situation (health, food, armour, shield, weapon, blocks and food
// carried, time to dawn, home and bed, threats with distance, line of sight and fuse, the ground
// it stands on) and scores a fixed set of options by the damage expected over a horizon (60 s by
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
//            first on ice or water and out of a protected area first; costs `shelterCost`
//   go_home  the walk at `walkFactor` x the distance, exposed to whatever the night spawns
//   sleep    at night with a bed close and no mob within 8
//   hold     stay put (under a roof, in its hole, resting at low health)
//   eat      1.6 s of eating, then the best other option with the food (and sprint) it gives
//   creeper  bait an unlit creeper so it blows up out of reach (never near the base)
//   none     carry on: every threat hits undefended and the night does what it does
//
// Being out at night costs `nightDps` a second, scaled by armour and weapon. The option with the
// lowest loss wins when it beats carrying on by `minGain`; the running option counts `stick`
// cheaper so it doesn't flap at the edge. Two hard rules come first: a lit creeper in blast range
// (get out or shield it), then drowning (get air).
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
  walkFactor: z.number().min(1).max(3).default(1.4).describe('path length over straight distance, for walks home, to land and out of protection')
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
  /** Burns in daylight (an undead with no helmet). Default by name: zombie, zombie villager, drowned, skeleton, stray. */
  burns?: boolean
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
  /** Light below 8 where it stands by day (a cave): mobs spawn there too. */
  dark?: boolean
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
  /** On a pillar or perch, nothing to stand on beside it within 2 below: melee mobs that don't climb can't reach it. */
  perched?: boolean
  onIce?: boolean
  inWater?: boolean
  /** Head under water and the air running out (airPlan.airTrigger). */
  drowning?: boolean
  /** The floor can be dug down and the hole sealed: a block carried, the floor drops one, or a pickaxe. */
  diggable?: boolean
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
/** Open ground a run needs to shake melee mobs off, blocks. */
export const FLEE_ROOM = 8
const FLYERS = new Set(['phantom', 'ghast', 'vex', 'blaze', 'breeze', 'bee'])
/** Mobs a pillar doesn't keep off: they climb, teleport or reach up. */
const CLIMBERS = new Set(['spider', 'cave_spider', 'enderman', 'ravager', 'slime', 'magma_cube'])
/** Undead shooters that burn by day. */
const BURNS = new Set(['skeleton', 'stray', 'bogged'])
/** Mobs that burn in daylight unless they wear a helmet (husks and strays' cousins don't). */
const SUN_BURNS = new Set(['zombie', 'zombie_villager', 'drowned', 'skeleton', 'stray', 'bogged', 'phantom'])
const burnsByDay = (t: SafetyThreat) => t.burns ?? SUN_BURNS.has(t.name)
/**
 * Seconds a block of a shelter hole takes by hand, dig, drop in and land (dirt digs in 0.75 s, but
 * on the test server the first block dug inside the hole takes 3 s or more), and the lid. Shorter
 * estimates had it start digging with a zombie 10 blocks off and get caught in the hole.
 */
const DIG_BLOCK_S = 3
const SEAL_S = 2.5
const DIG_SHELTER_S = 3 * DIG_BLOCK_S + SEAL_S

/**
 * While digging in: go on or give up, by whether the nearest melee mob gets to the hole before it
 * is sealed (the lid goes in the ground above the head, so only the full depth can be sealed). A
 * mob there first stands at the rim and hits down into it. Up to one deep it can still step out
 * and fight or run, so it gives up; deeper, climbing out takes longer than finishing. Pure.
 */
export function digInRace (dug: number, depth: number, threats: readonly SafetyThreat[]): 'dig' | 'abort' {
  if (dug >= 2) return 'dig'
  const melee = threats.filter(t => !t.lit && !ranged(t) && !FLYERS.has(t.name) && mobHit(t.name))
  if (!melee.length) return 'dig'
  const first = Math.min(...melee.map(arrival))
  return first >= (depth - dug) * DIG_BLOCK_S + SEAL_S ? 'dig' : 'abort'
}
/** Health per mob when its metadata doesn't say. */
const MOB_HP: Record<string, number> = {
  zombie: 20, husk: 20, drowned: 20, zombie_villager: 20, skeleton: 20, stray: 20, bogged: 16, creeper: 20, spider: 16, cave_spider: 12,
  enderman: 40, witch: 26, pillager: 24, vindicator: 24, evoker: 24, phantom: 20, slime: 16, magma_cube: 16, silverfish: 8, endermite: 8,
  blaze: 20, ghast: 10, breeze: 30, piglin: 16, piglin_brute: 50, hoglin: 40, zoglin: 40, ravager: 100, warden: 500, vex: 14,
  guardian: 30, elder_guardian: 80, wither_skeleton: 20, zombified_piglin: 20, wolf: 8, polar_bear: 30, bee: 10, goat: 10
}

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
const shooting = (t: SafetyThreat) => ranged(t) && t.los !== false && t.dist <= RANGED_REACH

interface Ctx { s: SafetySituation, o: SafetySettings, H: number }

/** Damage per second from one mob hitting every cooldown, after armour, shield and difficulty. */
function dps (t: SafetyThreat, c: Ctx): number {
  const h = mobHit(t.name)
  if (!h) return 0
  if (h.ranged && t.los === false) return 0
  const block = c.s.defence.shield ? c.o.shieldBlocks : 0
  const per = afterArmour(difficultyDamage(h.damage, c.s.difficulty), c.s.defence) * (1 - block)
  return per / h.cooldown * (h.ranged ? RANGED_ACC : 1)
}

const perHit = (t: SafetyThreat, c: Ctx) => dps(t, c) * (mobHit(t.name)?.cooldown ?? 1)

/** Seconds until a mob hits: melee walks up (babies and drowned in water faster), a shooter in range with a line shoots now. */
function arrival (t: SafetyThreat): number {
  const h = mobHit(t.name) ?? (t.name === 'creeper' ? { speed: 2.5, ranged: false } : null)
  if (!h) return Infinity
  if (h.ranged) return shooting(t) ? 0 : Infinity
  const speed = h.speed * (t.baby ? 1.5 : 1) * (t.name === 'drowned' && t.inWater ? 2 : 1)
  return Math.max(0, t.dist - MELEE_REACH) / speed
}

/** What the night (or a dark cave) costs a second here. Nothing sealed in, at home or while guarding someone. */
function exposure (c: Ctx, where: 'open' | 'roofed' | 'sealed'): number {
  const s = c.s
  if (where === 'sealed' || s.escorting) return 0
  const base = s.night ? c.o.nightDps : s.dark ? c.o.nightDps / 2 : c.o.dayDps
  const armour = afterArmour(3, s.defence) / 3
  const weapon = s.weapon.damage <= 1 ? 1.5 : s.weapon.damage >= 7 ? 0.6 : 1
  const regen = s.food >= 18 ? 0.5 : 1
  return base * armour * weapon * regen * (where === 'roofed' ? 0.5 : 1)
}

const here = (s: SafetySituation): 'open' | 'roofed' | 'sealed' => s.sealed || s.atHome ? 'sealed' : s.roofed ? 'roofed' : 'open'

type Cost = { damage: number, extra?: number, params?: Record<string, unknown>, why: string } | string

/** Undefended: every mob hits from when it arrives until the horizon. */
function undefended (threats: readonly SafetyThreat[], c: Ctx, seconds: number): number {
  let d = 0
  for (const t of threats) d += dps(t, c) * Math.max(0, seconds - arrival(t))
  return d
}

function fight (c: Ctx, threats = c.s.threats): Cost {
  const { s, o, H } = c
  const close = threats.filter(t => t.dist <= RANGED_REACH && !t.lit && !(ranged(t) && t.los === false))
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
    damage += dps(m, c) * Math.min(1, landed) * Math.max(0, Math.min(ends[i]!, H) - arrival(m) - raised)
  })
  damage += exposure(c, here(s)) * Math.max(0, H - t)
  const what = [...new Set(order.map(m => m.name))].join(', ')
  const bowed = shot.size > 0
  const arms = s.weapon.damage <= 1 ? 'bare hands' : `a ${s.weapon.name ?? 'weapon'}`
  return { damage, params: bowed ? { bow: true } : {}, why: `fight ${order.length > 1 ? `${order.length}: ` : ''}${what} with ${bowed ? `a bow${shot.size === order.length ? '' : ` and ${arms}`}` : arms}${shield && walks.some(w => w > 0) ? ', shield up' : ''} (about ${Math.round(t)} s)` }
}

function flee (c: Ctx, threats = c.s.threats): Cost {
  const { s, o, H } = c
  const close = threats.filter(t => t.dist <= RANGED_REACH && !t.lit)
  if (!close.length) return 'nothing to flee from'
  const catcher = close.find(t => t.dist <= 12 && (FLYERS.has(t.name) || OUTRUN_US.has(t.name) || (t.baby && !ranged(t)) || (t.name === 'drowned' && t.inWater)))
  if (catcher) return `a ${catcher.baby ? 'baby ' : ''}${catcher.name} would catch it`
  const sprint = s.food > SPRINT_FOOD
  let damage = 0
  for (const t of close) {
    if (ranged(t)) damage += dps(t, c) * (shooting(t) ? Math.min(4, (RANGED_REACH - t.dist) / (sprint ? SPRINT : WALK) + 1) : 0)
    else damage += perHit(t, c) * ((t.dist <= 3 ? o.turnHits : 0) + (!sprint && t.dist <= 6 ? 1 : 0))
  }
  // they are still about afterwards: a slow zombie follows, a shooter takes another shot
  damage += close.reduce((a, t) => a + (t.dist <= 8 || shooting(t) ? perHit(t, c) : 0), 0)
  // cornered (a walled yard, a cliff edge): the melee mobs catch up when the room runs out and keep on
  const cornered = s.runRoom != null && s.runRoom < FLEE_ROOM
  if (cornered) {
    const runFor = s.runRoom! / (sprint ? SPRINT : WALK)
    for (const t of close) if (!ranged(t)) damage += dps(t, c) * o.landed * Math.max(0, H - arrival(t) - runFor)
  }
  // the rest of the night out in the open, unless it can dig or wall itself in once it is clear of
  // them (running first buys the time a shelter needs: a creeper 6 off, a zombie 4 off)
  const rest = exposure(c, 'open') * Math.max(0, H - 4)
  const shelterAfter = (s.night || s.dark) && s.allow?.shelter !== false && !s.onIce && !s.inWater && !s.protectedHere &&
    ((s.canDig && !!s.diggable && !s.roofed) || (s.canDig && s.canPlace && s.blocks >= (s.encloseBlocks ?? 9)))
  damage += shelterAfter ? Math.min(rest, exposure(c, 'open') * DIG_SHELTER_S + o.shelterCost) : rest
  return { damage, extra: s.escorting ? o.escortCost : 0, params: { distance: 20 }, why: `run${sprint ? '' : ' (too hungry to sprint)'}${cornered ? ` (only ${Math.round(s.runRoom!)} blocks of room)` : ''}` }
}

function cover (c: Ctx): Cost {
  const { s, o, H } = c
  const shooters = s.threats.filter(t => shooting(t) || (ranged(t) && t.los !== false && t.dist <= 24))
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
  const melee = s.threats.filter(t => !ranged(t) && !t.lit && t.dist <= RANGED_REACH)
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
  if (!s.night && !s.dark && !s.threats.some(t => t.dist <= RANGED_REACH)) return 'nothing to hide from by day'
  // first get somewhere it may dig and build: out of a protected area, onto land
  let walk = 0
  const notes: string[] = []
  const params: Record<string, unknown> = { untilDay: s.night }
  if (s.protectedHere) {
    if (s.exitDist == null || s.exitDist > o.maxExitWalk) return 'protected here and no way out close'
    walk += s.exitDist
    params.exit = true
    notes.push(`walk ${Math.round(s.exitDist)} out of the protected area`)
  }
  const need = s.encloseBlocks ?? 9
  // walled in, it digs its way out again: no enclosing without digging
  const enclose = s.canPlace && s.canDig && s.blocks >= need && !s.inWater
  const wet = s.onIce || s.inWater
  if (wet && !enclose) {
    if (s.landDist == null) return s.onIce ? 'on ice (it drops nothing) and no land known' : 'in water and no land known'
    walk += s.landDist
    params.land = true
    notes.push(`get to land ${Math.round(s.landDist)} blocks off`)
  }
  // the bunker refuses under a roof: it would dig into a cave; on a perch it would dig the perch away
  const dig = s.canDig && !s.perched && (wet ? !enclose : !!s.diggable && !s.roofed)
  const pillarOk = s.canPlace && s.blocks >= 2 && (s.headroom ?? 4) >= 2 && !s.inWater &&
    !s.threats.some(t => ranged(t) || FLYERS.has(t.name) || CLIMBERS.has(t.name))
  const methods: [ShelterMethod, number][] = []
  if (dig) methods.push(['dig', DIG_SHELTER_S])
  if (enclose) methods.push(['enclose', need * 0.9])
  if (pillarOk && !params.land && s.threats.length) methods.push(['pillar', 1.2])
  if (!methods.length) {
    if (!s.canDig && !s.canPlace) return 'may neither dig nor place'
    return s.blocks < need && !s.diggable ? `nothing to seal with (${s.blocks} blocks, the ground drops none)` : 'no way to close itself in here'
  }
  const sprint = s.food > SPRINT_FOOD
  let best: { damage: number, extra: number, method: ShelterMethod } | null = null
  for (const [method, build] of methods) {
    const busy = walk * o.walkFactor / WALK + build
    let damage = exposure(c, here(s)) * busy
    for (const t of s.threats) {
      if (t.lit) continue
      // a creeper that gets there before it is closed in swells next to it (production Pax was
      // blown up twice walling itself in with one 6 blocks off); a pillar 2 up is still in its blast
      if (t.name === 'creeper') { if (arrival(t) < busy + (method === 'pillar' ? 3 : 0)) damage += blast(1.5, s.defence, s.difficulty) * 0.8; continue }
      if (ranged(t) || FLYERS.has(t.name)) { damage += dps(t, c) * busy * (method === 'dig' ? 0.5 : 1); continue }
      // break contact first (a few blocks' sprint), then it catches up while the bot digs or builds
      const turn = t.dist <= 3 ? perHit(t, c) * o.turnHits : 0
      const after = arrival({ ...t, dist: t.dist + (t.dist <= 3 ? 7 : 0) })
      // there before the hole is sealed or the wall closed, it stands at the hole and hits down into
      // it (or into the gap) for good: the shelter never closes and the bot can't space or run.
      // A pillar is quick and out of reach once up, so only the build time counts there.
      const caught = method !== 'pillar' && after < busy
      damage += turn + dps(t, c) * Math.max(0, (caught ? H : busy) - after) + (!sprint && t.dist <= 6 ? perHit(t, c) : 0)
    }
    const rest = Math.max(0, H - busy)
    damage += method === 'pillar' ? exposure(c, 'open') * 0.3 * rest : 0
    // by day it hides until the mobs leave, and ones that don't burn wait at the hole: they still
    // have to be fought when it comes out
    if (!s.night && !s.dark) {
      const wait = s.threats.filter(t => !t.lit && !ranged(t) && !FLYERS.has(t.name) && t.dist <= RANGED_REACH && !burnsByDay(t))
      if (wait.length) {
        const f = fight({ ...c, s: { ...s, health: Math.max(1, s.health - damage) } }, wait.map(t => ({ ...t, dist: MELEE_REACH })))
        damage += typeof f === 'string' ? undefended(wait, c, H) : f.damage
      }
    }
    const extra = (method === 'pillar' ? o.shelterCost / 2 : o.shelterCost) + (s.escorting ? o.escortCost : 0)
    if (!best || damage + extra < best.damage + best.extra) best = { damage, extra, method }
  }
  params.method = best!.method
  const verb = best!.method === 'dig' ? 'dig in and seal the hole' : best!.method === 'enclose' ? `wall itself in (${need} blocks)` : 'pillar up out of reach'
  return { damage: best!.damage, extra: best!.extra, params, why: [...notes, verb].join(', then ') + (s.night ? ' until morning' : '') }
}

function goHome (c: Ctx): Cost {
  const { s, o, H } = c
  if (!s.home) return 'no home'
  if (s.atHome) return 'home already'
  if (s.homeBlocked) return 'go_home failed a moment ago'
  const walkS = s.home.dist * o.walkFactor / WALK
  let damage = exposure(c, 'open') * Math.min(walkS, H)
  const r = flee(c)
  if (typeof r !== 'string') damage += r.damage - exposure(c, 'open') * Math.max(0, H - 4)
  else if (s.threats.some(t => t.dist <= RANGED_REACH && !t.lit)) return r
  if (s.home.throughThreats) damage += s.threats.filter(t => !ranged(t) && t.dist <= 12).reduce((a, t) => a + dps(t, c) * 3, 0)
  // a bed beats home at night when both are there
  return { damage, extra: (s.escorting ? o.escortCost : 0) + (s.night && s.bed ? 0.5 : 0), params: {}, why: `walk home, ${Math.round(s.home.dist)} blocks (about ${Math.round(walkS)} s)` }
}

function sleep (c: Ctx): Cost {
  const { s, o } = c
  if (!s.night) return 'daytime'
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
  const near = where === 'sealed' ? undefined : s.threats.find(t => t.dist <= RANGED_REACH && !t.lit && (!ranged(t) || t.los !== false))
  if (near) return `a ${near.name} close`
  return { damage: exposure(c, where) * H * 0.7, params: {}, why: where === 'sealed' ? 'stay sealed in' : where === 'roofed' ? 'stay under cover' : 'stay put and rest' }
}

function bait (c: Ctx): Cost {
  const { s, o } = c
  const cr = s.threats.find(t => t.name === 'creeper' && !t.lit && t.dist <= 8)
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
  const where = s.night && !s.atHome ? 'open' : here(s)
  let damage = undefended(s.threats, c, H) + exposure(c, where) * H
  for (const t of s.threats) if (t.name === 'creeper' && !t.lit && t.dist <= 8) damage += blast(1.5, s.defence, s.difficulty) * 0.8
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
  const score = (option: SafetyOption, r: Cost): ScoredOption | null => {
    if (typeof r === 'string') { refused.push({ option, why: r }); return null }
    const death = deathChance(r.damage, s.health)
    const loss = r.damage + o.deathWeight * death + (r.extra ?? 0) - (s.current === option ? o.stick : 0)
    return { option, damage: round(r.damage), death: Math.round(death * 1000) / 1000, loss: round(loss), params: r.params ?? {}, why: r.why }
  }
  const base = score('none', none(c))!
  for (const [option, f] of SCORERS) {
    if (c.s.allow?.[option] === false) { refused.push({ option, why: 'switched off' }); continue }
    const x = score(option, f(c))
    if (x) scores.push(x)
  }
  if (withEat && s.allow?.eat !== false) {
    if (!s.hasFood || s.food >= 20) refused.push({ option: 'eat', why: s.hasFood ? 'not hungry' : 'no food' })
    else {
      // eating takes 1.6 s, then the best of the rest with the food (and sprint) it gives
      let damage = 0
      for (const t of s.threats) if (!t.lit) damage += dps(t, c) * Math.max(0, EAT_S - arrival(t))
      const food = Math.min(20, s.food + 6)
      const heal = food >= 18 && s.food < 18 ? Math.min(20 - s.health, 3) : 0
      const next = scoreAll({ ...c, s: { ...s, health: s.health - damage, food } }, false)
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
  const H = s.night ? Math.max(o.horizon, Math.min(o.nightHorizon, s.toDawnS ?? o.nightHorizon)) : o.horizon
  // up on a perch the walkers below can't reach it (it hits down at them from there): they don't count
  if (s.perched) s = { ...s, threats: s.threats.filter(t => ranged(t) || FLYERS.has(t.name) || CLIMBERS.has(t.name) || t.name === 'creeper') }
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
