// Creepers, pure and unit tested (test/creeper-plan.test.ts): how much a blast hurts, which way
// to deal with one (hit it or bait it), and what the creeper watch does about one during any
// action (reflexes.ts runs it every 250 ms; the `creeper` action in creeper.ts moves the body).
//
// Why: Pax was blown up while climbing out of a cave. The creeper rules (fight.ts creeperMove,
// techniques.creeperEscape, the dodge layer's leap, the shield) only ran inside a fight that had
// picked the creeper as its target; climb_out, retreat, ranged_defense, mining and walking never
// looked at one.
//
// Vanilla numbers (1.21, Creeper / SwellGoal / ExplosionDamageCalculator):
//   - a creeper starts its fuse when its target is closer than 3 blocks, and stops walking while
//     it swells; the fuse is 30 ticks (1.5 s)
//   - the fuse runs down again (and the creeper walks on) when the target is more than 7 blocks
//     away or out of its sight
//   - the blast has power 3: entities within 2 x 3 = 6 blocks take
//       ((1 - d/6) * exposure)^2 + (1 - d/6) * exposure) / 2 * 7 * 6 + 1
//     where exposure is the share of rays from the blast that reach the entity (a block between
//     them blocks those rays). On Normal: 43 at the creeper, ~17 at 3 blocks, ~10 at 4, ~5 at 5,
//     1 at 6, nothing past 6. Armour, Blast Protection and a raised shield facing it apply
//     (a blocked blast does nothing); difficulty scales it like a mob hit.
//   - a creeper killed by its own blast drops no gunpowder; the blast breaks blocks (unless
//     mobGriefing is off) and destroys item drops in range.
//
// Two ways a player handles a creeper that walks up:
//   hit:  sprint-hit it as it comes into reach (knockback throws it out of fuse range), step
//         back, repeat until it dies; back off out of range if it does start to swell. Needs a
//         weapon worth the name (a creeper has 20 health: four stone-sword hits) and health to
//         spare for a mistake. Kills it: gunpowder, no crater. fight.ts does this.
//   bait: step in so it starts the fuse, then back off to just inside 7 blocks and past 6, so it
//         keeps swelling and blows up where it can't reach (1 damage at most at exactly 6). No
//         weapon needed and nothing to time, but it costs a crater where the creeper stood and
//         no gunpowder, and a misjudged distance or a block in the way of the back-off hurts.
//         So: never near the base (the crater, the chests), and with a shield ready.
// `auto` hits with a weapon and health to spare, baits otherwise, and near the base it hits
// with any weapon or walks it away from the base first (never baits there).
import { z } from 'zod'
import { afterArmour, difficultyDamage, type Defence, type Difficulty } from './retreatPlan.ts'
import { creeperEscape, CREEPER_FUSE_MS, LEAP_GAIN } from './techniques.ts'

export const CREEPER_POWER = 3
/** Entities within this many blocks of the blast are hurt (2 x power). */
export const BLAST_REACH = 2 * CREEPER_POWER
/** The fuse starts when the target is closer than this. */
export const IGNITE_DIST = 3
/** The fuse runs down again past this. */
export const FUSE_CANCEL_DIST = 7

/**
 * Blast damage at `dist` blocks (feet to feet) on `difficulty`, before armour unless `defence`
 * is given. `exposure` 0..1 is the share of rays that reach the bot (1: nothing in the way).
 */
export function blastDamage (dist: number, opts: { exposure?: number, difficulty?: Difficulty | null, defence?: Pick<Defence, 'points' | 'toughness' | 'epf'>, charged?: boolean } = {}): number {
  const reach = BLAST_REACH * (opts.charged ? 2 : 1)
  if (dist >= reach) return 0
  const e = (1 - dist / reach) * Math.max(0, Math.min(1, opts.exposure ?? 1))
  const raw = (e * e + e) / 2 * 7 * reach + 1
  const scaled = difficultyDamage(raw, opts.difficulty ?? 'normal')
  return opts.defence ? afterArmour(scaled, opts.defence) : scaled
}

export const CREEPER_TECHNIQUES = ['auto', 'hit', 'bait'] as const
export type CreeperTechnique = typeof CREEPER_TECHNIQUES[number]

/** settings.combat.creeper (live with config_set combat.creeper.*). */
export const CreeperSchema = z.object({
  enabled: z.boolean().default(true).describe('the creeper watch: react to a creeper close by during any action, not only in a fight'),
  technique: z.enum(CREEPER_TECHNIQUES).default('auto').describe('hit (sprint-hit and back off), bait (make it blow up out of reach) or auto (hit with a weapon and health to spare, bait otherwise, never bait near the base)'),
  range: z.number().min(3).max(16).default(6).describe('deal with a creeper that is not fusing yet when it comes this close'),
  hitMinHealth: z.number().min(0).max(20).default(10).describe('auto: hit only at this health or more'),
  minWeaponDamage: z.number().min(1).max(20).default(4).describe('auto: hit only with a weapon doing at least this much per hit (wooden sword 4, stone sword 5)'),
  baitDistance: z.number().min(6).max(6.9).default(6.4).describe('bait: stand this far from the fusing creeper (past the 6-block blast, inside the 7 where the fuse stops)'),
  baseRadius: z.number().min(0).max(128).default(24).describe('never bait within this many blocks of home (the crater, the chests); 0 = bait anywhere')
})
export type CreeperSettings = z.infer<typeof CreeperSchema>
export const CREEPER_DEFAULTS: CreeperSettings = CreeperSchema.parse({})

/** settings.combat.creeper over the defaults; a value that fails its schema keeps the default. `false` turns the watch off. */
export function creeperSettings (raw: unknown): CreeperSettings {
  if (raw === false) return { ...CREEPER_DEFAULTS, enabled: false }
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const out: Record<string, unknown> = { ...CREEPER_DEFAULTS }
  for (const [k, schema] of Object.entries(CreeperSchema.shape)) {
    if (o[k] === undefined) continue
    const r = (schema as z.ZodType).safeParse(o[k])
    if (r.success) out[k] = r.data
  }
  return out as CreeperSettings
}

/** How to deal with a creeper that is not fusing: 'hit', 'bait', or 'away' (walk it off: near the base with nothing to hit it with). */
export function creeperTechnique (i: { health: number, weaponDamage: number, nearBase: boolean, settings: CreeperSettings }): { how: 'hit' | 'bait' | 'away', why: string } {
  const s = i.settings
  const armed = i.weaponDamage >= s.minWeaponDamage
  if (s.technique === 'hit') return { how: 'hit', why: 'technique hit' }
  if (s.technique === 'bait') return i.nearBase ? (armed ? { how: 'hit', why: 'no baiting by the base' } : { how: 'away', why: 'no baiting by the base, nothing to hit it with' }) : { how: 'bait', why: 'technique bait' }
  if (i.nearBase) return armed || i.weaponDamage > 1 ? { how: 'hit', why: 'by the base: a blast there would wreck it' } : { how: 'away', why: 'by the base with bare hands: leading it away' }
  if (!armed) return { how: 'bait', why: i.weaponDamage <= 1 ? 'no weapon' : 'weapon too weak' }
  if (i.health < s.hitMinHealth) return { how: 'bait', why: `health ${Math.ceil(i.health)} too low to risk a swell in reach` }
  return { how: 'hit', why: 'weapon and health to spare' }
}

export type CreeperDo = 'none' | 'evade' | 'shield' | 'engage' | 'bait' | 'away'

export interface CreeperWatchInput {
  /** The nearest creeper (null: none in sight). */
  creeper: { dist: number, lit: boolean, litMs: number, dy: number } | null
  health: number
  /** Best melee damage carried (1 bare-handed). */
  weaponDamage: number
  /** A shield in the offhand or the inventory, not disabled. */
  shield: boolean
  /** Food above 6: it can sprint away (gains more per second). */
  canSprint: boolean
  /** Within settings.baseRadius of home. */
  nearBase: boolean
  /** A fight that handles creepers itself runs (defend, attack, protect, not escaping). */
  inFight: boolean
  /** Climbing out of a hole (climb_out, or a path out from underground). */
  climbing: boolean
  /** The creeper action already runs. */
  running: boolean
  settings: CreeperSettings
}

export interface CreeperWatch {
  do: CreeperDo
  /** Takes the body even from a reflex that just started (a lit fuse in blast range). */
  urgent: boolean
  why: string
}

const NONE: CreeperWatch = { do: 'none', urgent: false, why: '' }

/**
 * What to do about the nearest creeper during whatever runs now:
 *   - lit and within the blast: get out of range, or face it with a shield when the rest of the
 *     fuse is too short to get away (techniques.creeperEscape); urgent
 *   - not lit, within `range`: hit it (defend), bait it, or walk it away from the base
 *     (creeperTechnique); urgent once it is within the 3 blocks that start its fuse
 * Nothing while a fight that handles creepers runs, while climbing away from one below, or while
 * the creeper action already runs.
 */
export function creeperWatch (i: CreeperWatchInput): CreeperWatch {
  const s = i.settings
  const c = i.creeper
  if (!s.enabled || !c || i.running || i.health <= 0) return NONE
  if (i.inFight) return NONE
  // going on up a shaft beats stopping: it can't follow and the distance grows
  if (i.climbing && c.dy <= -2) return NONE
  if (c.lit) {
    if (c.dist >= BLAST_REACH) return NONE
    const msLeft = CREEPER_FUSE_MS - c.litMs
    const how = creeperEscape({ dist: c.dist, msLeft, shield: i.shield, gain: i.canSprint ? LEAP_GAIN : undefined })
    return how === 'shield'
      ? { do: 'shield', urgent: true, why: `creeper fusing ${c.dist.toFixed(1)} blocks off, too close to outrun: shield up` }
      : { do: 'evade', urgent: true, why: `creeper fusing ${c.dist.toFixed(1)} blocks off: getting out of the blast` }
  }
  if (c.dist > s.range) return NONE
  const t = creeperTechnique({ health: i.health, weaponDamage: i.weaponDamage, nearBase: i.nearBase, settings: s })
  const urgent = c.dist < IGNITE_DIST + 0.5
  const d = c.dist.toFixed(1)
  if (t.how === 'hit') return { do: 'engage', urgent, why: `creeper ${d} blocks off: hitting it (${t.why})` }
  if (t.how === 'bait') return { do: 'bait', urgent, why: `creeper ${d} blocks off: baiting it (${t.why})` }
  return { do: 'away', urgent, why: `creeper ${d} blocks off: ${t.why}` }
}

export type BaitStep = 'close_in' | 'back_off' | 'hold' | 'step_in' | 'shield' | 'done'

/**
 * One step of baiting: close in until the fuse starts, then back off to `baitDistance` and hold
 * there (inside 7, so the fuse keeps running), stepping in again if it drifts past 6.9. A shield
 * goes up when the fuse is nearly out and it is still inside the blast's damaging range.
 */
export function baitStep (i: { dist: number, lit: boolean, litMs: number, shield: boolean, gone: boolean, settings: Pick<CreeperSettings, 'baitDistance'> }): BaitStep {
  if (i.gone) return 'done'
  if (!i.lit) return 'close_in'
  const msLeft = CREEPER_FUSE_MS - i.litMs
  if (i.dist < BLAST_REACH - 1 && msLeft < 350 && i.shield) return 'shield'
  if (i.dist < i.settings.baitDistance - 0.2) return 'back_off'
  if (i.dist > FUSE_CANCEL_DIST - 0.15) return 'step_in'
  return 'hold'
}
