// Pure decisions about mobs that shoot at the bot (no bot, unit-tested): which mobs shoot, whether
// a projectile in flight will hit the bot, how big a pillager patrol is, a graded gear score, where
// the nearest cover is (a spot with a solid block between it and every shooter), where to put blocks
// for cover on open ground, whether it can dig in, how long hiding takes and lasts, and how far to
// back off. Whether to fight, hide or back off is the safety planner's call (safetyPlan.ts);
// ranged.ts reads the world into these and runs the pick; nothing here touches the world.

export interface V3 { x: number, y: number, z: number }

/** Mobs that attack from range. Drowned only count while they hold a trident (isShooter). */
export const SHOOTERS = new Set(['skeleton', 'stray', 'bogged', 'pillager', 'witch', 'blaze', 'ghast'])
/** Mobs of a pillager patrol or raid. */
export const ILLAGERS = new Set(['pillager', 'vindicator', 'evoker', 'illusioner', 'ravager'])
/** Projectile entities that hurt, with their gravity (blocks/tick^2) and drag per tick. */
export const PROJECTILES: Record<string, { gravity: number, drag: number }> = {
  arrow: { gravity: 0.05, drag: 0.99 },
  spectral_arrow: { gravity: 0.05, drag: 0.99 },
  trident: { gravity: 0.05, drag: 0.99 },
  potion: { gravity: 0.05, drag: 0.99 },
  splash_potion: { gravity: 0.05, drag: 0.99 },
  lingering_potion: { gravity: 0.05, drag: 0.99 },
  small_fireball: { gravity: 0, drag: 1 },
  fireball: { gravity: 0, drag: 1 },
  wither_skull: { gravity: 0, drag: 1 },
  shulker_bullet: { gravity: 0, drag: 1 },
  llama_spit: { gravity: 0.06, drag: 0.99 }
}

/** Whether a mob shoots: skeletons, strays, bogged, pillagers, witches, blazes, ghasts, and drowned holding a trident. */
export function isShooter (name: string | undefined, held?: string | null): boolean {
  const n = name ?? ''
  if (SHOOTERS.has(n)) return true
  return n === 'drowned' && held === 'trident'
}

/** How far each shooter attacks from (vanilla follow/attack ranges, blocks). Beyond it the bot is out of range. */
export function shooterRange (name: string): number {
  if (name === 'ghast') return 64
  if (name === 'blaze') return 48
  if (name === 'pillager') return 16 // shoots inside 8, but walks up from 16+
  if (name === 'witch') return 10
  if (name === 'drowned') return 10
  return 16 // skeleton, stray, bogged
}

/**
 * Whether a projectile at `pos` moving with `vel` (blocks per tick) passes through the bot's body
 * (a column `radius` wide around `target`, the bot's feet, 1.8 tall) within `horizon` ticks.
 * Simulates gravity and drag per tick. Returns the ticks until it gets there and how close it
 * passes, or null when it misses or is not moving.
 */
export function incoming (p: { name?: string, pos: V3, vel: V3 }, target: V3, opts: { radius?: number, height?: number, horizon?: number } = {}): { ticks: number, miss: number } | null {
  const phys = PROJECTILES[p.name ?? 'arrow'] ?? PROJECTILES.arrow!
  const radius = opts.radius ?? 1.0
  const height = opts.height ?? 1.8
  const horizon = opts.horizon ?? 40
  let { x, y, z } = p.pos
  let { x: vx, y: vy, z: vz } = p.vel
  if (Math.hypot(vx, vy, vz) < 0.15) return null // lying in the ground
  let best = Infinity
  let bestT = 0
  for (let t = 1; t <= horizon; t++) {
    // sub-steps: an arrow moves ~3 blocks a tick, the body is 0.6 wide
    for (let s = 1; s <= 4; s++) {
      const f = s / 4
      const px = x + vx * f
      const py = y + vy * f
      const pz = z + vz * f
      const dy = py < target.y ? target.y - py : py > target.y + height ? py - (target.y + height) : 0
      const d = Math.hypot(px - target.x, pz - target.z, dy)
      if (d < best) { best = d; bestT = t - 1 + f }
    }
    x += vx; y += vy; z += vz
    vx *= phys.drag; vy = vy * phys.drag - phys.gravity; vz *= phys.drag
    // past the bot and moving away: stop looking
    if (t > 2 && (x - target.x) * vx + (z - target.z) * vz > 0 && Math.hypot(x - target.x, z - target.z) > 3) break
  }
  return best <= radius ? { ticks: Math.round(bestT * 10) / 10, miss: Math.round(best * 100) / 100 } : null
}

/** Pillager-patrol mobs (pillagers, vindicators, evokers, ravagers) within `radius` of `center`. */
export function patrolCount (mobs: readonly { name: string, pos: V3 }[], center: V3, radius = 24): number {
  let n = 0
  for (const m of mobs) {
    if (ILLAGERS.has(m.name) && Math.hypot(m.pos.x - center.x, m.pos.y - center.y, m.pos.z - center.z) <= radius) n++
  }
  return n
}

// ---- what ranged_defense does (the safety planner picks, safetyPlan.ts) ----

export interface ShooterView {
  id: number
  name: string
  /** Distance to the bot, blocks. */
  dist: number
  /** Clear line between the bot's eyes and the mob. */
  los: boolean
  /** Hurt the bot (projectile or melee) in the last few seconds. */
  hurtMe?: boolean
}

export type RangedAct = 'shoot' | 'shield_close' | 'charge' | 'cover' | 'build' | 'dig_in' | 'retreat'
export interface RangedDecision {
  act: RangedAct
  target: number | null
  why: string
}

// ---- gear score ----

export interface GearView {
  /** Armour points worn (0-20). */
  armor: number
  shield: boolean
  /** Damage of the best melee weapon (fist 1, iron sword 6, netherite sword 8). */
  weaponDamage: number
  /** A bow or crossbow. */
  bow: boolean
  arrows: number
  health: number
}

/** Points each part of the gear is worth at most (they add up to 100). */
export const GEAR_WEIGHTS = { armor: 35, shield: 20, weapon: 15, bow: 15, health: 15 } as const

/**
 * How well equipped the bot is against shooters, 0-100: armour points (35 for a full 20), a
 * shield (20), the best melee weapon's damage (15 at 8+), a bow or crossbow with arrows (15 at
 * 16+ arrows, none without arrows) and health (15 at 20). Iron armour, a shield and an iron
 * sword at full health score about 72; the same with a bow and arrows about 88; a bare-handed
 * bot at full health 17.
 */
export function gearScore (g: GearView): number {
  const w = GEAR_WEIGHTS
  const armor = Math.max(0, Math.min(20, g.armor)) / 20 * w.armor
  const shield = g.shield ? w.shield : 0
  const weapon = Math.max(0, Math.min(8, g.weaponDamage)) / 8 * w.weapon
  const bow = g.bow ? Math.min(16, Math.max(0, g.arrows)) / 16 * w.bow : 0
  const health = Math.max(0, Math.min(20, g.health)) / 20 * w.health
  return Math.round((armor + shield + weapon + bow + health) * 10) / 10
}

/** The shooters that matter now: those with a line to the bot and those that just hurt it. */
export function activeShooters<T extends ShooterView> (list: readonly T[], range = 24): T[] {
  return list.filter(s => (s.los && s.dist <= range) || s.hurtMe).sort((a, b) => a.dist - b.dist)
}

// ---- how long each way of hiding leaves the bot in the open (safetyPlan's cover inputs) ----

/** Seconds to place one cover block (equip, look, click, the server's answer), and one pillar block (jump and place). */
export const WALL_BLOCK_S = 0.45
export const PILLAR_BLOCK_S = 0.6
/** Seconds in the open to build a wall of `blocks` (`pillar` of them under the bot). */
export function wallSeconds (blocks: number, pillar: number): number {
  return Math.max(0, blocks - pillar) * WALL_BLOCK_S + Math.max(0, pillar) * PILLAR_BLOCK_S
}

/** Digging in: the longest dig of the block under its feet worth trying under fire (ms). */
export const DIG_IN_MAX_MS = 1500
/** Seconds for dropping into the hole after the dig. */
export const DIG_IN_DROP_S = 0.35

/** Seconds in the open to dig in: the dig, the drop, then `blocks` blocks placed around the hole. */
export function digInSeconds (digMs: number, blocks: number): number {
  return Math.round((Math.max(0, digMs) / 1000 + DIG_IN_DROP_S + Math.max(0, blocks) * WALL_BLOCK_S) * 100) / 100
}

/** Floors it never digs out from under itself: unbreakable or slow, turns to water (ice), or the base's own blocks. */
const NO_DIG_FLOOR = /^(bedrock|barrier|obsidian|crying_obsidian|reinforced_deepslate|end_portal_frame|ice|frosted_ice|farmland|spawner|.*_bed|chest|trapped_chest|barrel|.*shulker_box|crafting_table|furnace|blast_furnace|smoker|.*anvil|hopper|beacon|lodestone|respawn_anchor|.*_ore)$/
/** Floors that hurt or swallow the bot once it drops onto them. */
const BAD_HOLE_FLOOR = /^(lava|water|fire|soul_fire|magma_block|campfire|soul_campfire|cactus|powder_snow|pointed_dripstone|sweet_berry_bush)$/
const FLUID = /^(water|lava|bubble_column)$/

export interface DigInView {
  /** Digging allowed (agent.canDig and the action's digIn option). */
  canDig: boolean
  /** The block under its feet, and whether it is a full solid block. */
  floor: string | undefined
  floorSolid: boolean
  /** The block under that (the hole's floor), and whether it is a full solid block. */
  below: string | undefined
  belowSolid: boolean
  /** The four blocks beside the floor block (the hole's walls) and the block its feet are in. */
  sides: readonly (string | undefined)[]
  feet: string | undefined
  /** How long digging the floor takes with its best tool (ms), or null when it can't be dug. */
  digMs: number | null
  /** The floor block lies in a protected area. */
  protected: boolean
}

/**
 * Why it can't dig in here (stand in a 1-block hole, so shots from the side hit the ground), or
 * null when it can: digging allowed, a solid floor that is quick to dig (DIG_IN_MAX_MS) and not
 * ice, ore or a base block, not protected, a solid safe block under it (no drop, no void, no
 * lava), and no water or lava beside the hole or at its feet that would flow in.
 */
export function digInRefusal (v: DigInView): string | null {
  if (!v.canDig) return 'digging is off'
  if (!v.floor || !v.floorSolid) return 'no solid floor'
  if (NO_DIG_FLOOR.test(v.floor)) return `won't dig ${v.floor}`
  if (v.protected) return 'protected area'
  if (v.digMs === null || v.digMs > DIG_IN_MAX_MS) return `${v.floor} is too slow to dig`
  if (!v.below || !v.belowSolid || BAD_HOLE_FLOOR.test(v.below)) return 'nothing safe to stand on under it'
  if (v.feet && FLUID.test(v.feet)) return 'standing in liquid'
  if (v.sides.some(b => b && FLUID.test(b))) return 'liquid beside the hole'
  return null
}

/**
 * Whether a cell can take a cover block: 'place' when it is empty or replaceable (air, grass, a
 * single snow layer), 'dig' for deeper snow (2+ layers, which the server only replaces with snow)
 * when it may dig, else null. Lava never.
 */
export function coverCell (c: { name: string | undefined, replaceable: boolean, layers?: number, canDig: boolean }): 'place' | 'dig' | null {
  if (c.name === 'lava') return null
  if (c.name === 'snow' && (c.layers ?? 1) > 1) return c.canDig ? 'dig' : null
  return c.replaceable ? 'place' : null
}

/** Rough cells to choose the filler for cover from: stone and dirt first (cheap, quick to place), logs and planks last (worth more), snow blocks never first. */
export function coverBlockRank (name: string): number {
  if (/^(cobblestone|cobbled_deepslate|dirt|coarse_dirt|netherrack|stone|deepslate|andesite|diorite|granite|tuff|blackstone|mossy_cobblestone)$/.test(name)) return 0
  if (/(_planks|_log|_wood|_stem)$/.test(name)) return 2
  if (name === 'snow_block') return 3
  return 1
}

/** The filler to build cover with: the best ranked one with enough for the wall (`need`), else the most plentiful. */
export function pickCoverBlock (items: readonly { name: string, count: number }[], need = 2): string | null {
  const by = new Map<string, number>()
  for (const i of items) by.set(i.name, (by.get(i.name) ?? 0) + i.count)
  const list = [...by].map(([name, count]) => ({ name, count }))
  if (!list.length) return null
  list.sort((a, b) => {
    const ea = a.count >= need ? 0 : 1
    const eb = b.count >= need ? 0 : 1
    return ea - eb || coverBlockRank(a.name) - coverBlockRank(b.name) || b.count - a.count
  })
  return list[0]!.name
}

/** Its feet cell for planning: the block layer most of its feet are in (on a path block or farmland it is the layer above). */
export function feetCellY (y: number): number {
  return Math.floor(y + 0.25)
}

/**
 * Whether to raise a shield for a moment while getting away: an arrow on its way, not more often
 * than every 1.5 s (each block stops the bot), and only when that is worth the time lost: hurt
 * (12 or less) or at most 2 shooters (a raised shield faces one way only).
 */
export function shieldWhileFleeing (s: { shield: boolean, incoming: boolean, sinceBlockMs: number, health: number, shooters: number }): boolean {
  if (!s.shield || !s.incoming || s.sinceBlockMs < 1500) return false
  return s.health <= 12 || s.shooters <= 2
}

/** Minimum time a way of hiding is kept before switching to another (ms). */
export const COMMIT_MS = 2000
const HIDE_ACTS: ReadonlySet<RangedAct> = new Set(['cover', 'build', 'dig_in', 'retreat'])

/**
 * Hysteresis between ways of hiding: a cover / build / dig-in / retreat choice made less than
 * `commitMs` ago is kept while it is still possible (`possible`), so the bot doesn't flap between
 * backing off and a cover spot many times a second. Fighting back (shoot, shield, charge) and a
 * choice that is no longer possible switch at once.
 */
export function holdDecision (prev: { d: RangedDecision, at: number } | null, next: RangedDecision, now: number, possible: (act: RangedAct) => boolean, commitMs = COMMIT_MS): RangedDecision {
  if (!prev || prev.d.act === next.act) return next
  if (!HIDE_ACTS.has(prev.d.act) || !HIDE_ACTS.has(next.act)) return next
  if (now - prev.at >= commitMs || !possible(prev.d.act)) return next
  return { ...prev.d, target: next.target }
}

// ---- how long to hide ----

/**
 * After a fight against shooters went badly (it had to back off to heal, was outnumbered or gave
 * up): how long to keep hiding before fighting again. Short when healthy (3 s at 16+), up to 15 s
 * at 8 or less.
 */
export function hideMs (health: number): number {
  if (health >= 16) return 3000
  if (health >= 12) return 6000
  if (health > 8) return 10_000
  return 15_000
}

/** Whether the "last fight went badly" hiding still applies: until it runs out, or at once when healthy (16+) and no shooter can see the bot. */
export function stillHiding (s: { until: number, now: number, health: number, seen: boolean }): boolean {
  if (s.now >= s.until) return false
  return !(s.health >= 16 && !s.seen)
}

/** Longest stay behind one cover spot, by health: 4 s at 16+, 8 s at 12+, 15 s below. */
export function coverHoldMs (health: number): number {
  if (health >= 16) return 4000
  if (health >= 12) return 8000
  return 15_000
}

/**
 * Whether to leave cover now. Not while a shooter sees it (the caller looks for other cover then);
 * yes when every shooter is gone, when healthy (16+) with nothing shooting at it, or when the hold
 * time for its health (coverHoldMs) has run out.
 */
export function leaveCover (s: { health: number, heldMs: number, seen: boolean, shooters: number, underFire: boolean }): boolean {
  if (s.seen) return false
  if (!s.shooters) return true
  if (!s.underFire && s.health >= 16) return true
  return s.heldMs >= coverHoldMs(s.health)
}

/**
 * Whether to eat now while shooters are around: only out of their sight (behind cover or out of
 * range) and with nothing in flight at the bot, when hurt or hungry enough that food helps.
 */
export function canEatUnderFire (s: { health: number, food: number, hasFood: boolean, exposed: boolean, incoming: boolean }): boolean {
  if (!s.hasFood || s.exposed || s.incoming) return false
  return s.health < 16 || s.food < 18
}

// ---- cover ----

/**
 * Whether the straight line from `a` to `b` passes through a solid block (a voxel walk, Amanatides
 * & Woo). The cells holding the two end points don't count.
 */
export function lineBlocked (a: V3, b: V3, solid: (x: number, y: number, z: number) => boolean): boolean {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const dz = b.z - a.z
  const len = Math.hypot(dx, dy, dz)
  if (len < 1e-6) return false
  let x = Math.floor(a.x)
  let y = Math.floor(a.y)
  let z = Math.floor(a.z)
  const ex = Math.floor(b.x)
  const ey = Math.floor(b.y)
  const ez = Math.floor(b.z)
  const sx = Math.sign(dx)
  const sy = Math.sign(dy)
  const sz = Math.sign(dz)
  const next = (p: number, d: number, s: number) => s > 0 ? (Math.floor(p) + 1 - p) / Math.abs(d) : s < 0 ? (p - Math.floor(p)) / Math.abs(d) : Infinity
  let tx = next(a.x, dx, sx)
  let ty = next(a.y, dy, sy)
  let tz = next(a.z, dz, sz)
  const ddx = sx ? 1 / Math.abs(dx) : Infinity
  const ddy = sy ? 1 / Math.abs(dy) : Infinity
  const ddz = sz ? 1 / Math.abs(dz) : Infinity
  for (let i = 0; i < 256; i++) {
    if (tx <= ty && tx <= tz) { if (tx > 1) break; x += sx; tx += ddx } else if (ty <= tz) { if (ty > 1) break; y += sy; ty += ddy } else { if (tz > 1) break; z += sz; tz += ddz }
    if (x === ex && y === ey && z === ez) return false
    if (solid(x, y, z)) return true
  }
  return false
}

export interface CoverQuery {
  /** The bot's feet. */
  bot: V3
  /** The shooters' eyes. */
  shooters: readonly V3[]
  /** A block that stops arrows (full collision box). */
  solid: (x: number, y: number, z: number) => boolean
  /** The bot can stand with its feet in this cell (feet and head free, solid ground, no liquid). */
  standable: (x: number, y: number, z: number) => boolean
  /** Search radius, blocks. Default 8. */
  radius?: number
  /** Height range searched above and below the bot's feet. Default 2. */
  maxDy?: number
}

/**
 * The nearest spot within `radius` where a solid block is between the bot's head and chest and
 * every shooter's eyes. Cost: distance walked, plus a penalty for walking towards the shooters
 * (and more for ending up closer than 4 blocks to one). Null when there is none.
 */
export function findCover (q: CoverQuery): (V3 & { cost: number }) | null {
  const r = q.radius ?? 8
  const maxDy = q.maxDy ?? 2
  const bx = Math.floor(q.bot.x)
  const by = Math.floor(q.bot.y)
  const bz = Math.floor(q.bot.z)
  if (!q.shooters.length) return null
  const cx = q.shooters.reduce((n, s) => n + s.x, 0) / q.shooters.length
  const cz = q.shooters.reduce((n, s) => n + s.z, 0) / q.shooters.length
  const toward = { x: cx - q.bot.x, z: cz - q.bot.z }
  const tl = Math.hypot(toward.x, toward.z) || 1
  const cands: (V3 & { cost: number })[] = []
  for (let dx = -r; dx <= r; dx++) {
    for (let dz = -r; dz <= r; dz++) {
      const flat = Math.hypot(dx, dz)
      if (flat > r) continue
      for (let dy = -maxDy; dy <= maxDy; dy++) {
        const p = { x: bx + dx + 0.5, y: by + dy, z: bz + dz + 0.5 }
        const along = (dx * toward.x + dz * toward.z) / tl // > 0: towards the shooters
        let cost = flat + Math.abs(dy) * 1.5 + Math.max(0, along) * 1.5
        const close = Math.min(...q.shooters.map(s => Math.hypot(s.x - p.x, s.z - p.z)))
        if (close < 4) cost += 10
        cands.push({ ...p, cost })
      }
    }
  }
  cands.sort((a, b) => a.cost - b.cost)
  for (const c of cands) {
    if (!q.standable(Math.floor(c.x), c.y, Math.floor(c.z))) continue
    const head = { x: c.x, y: c.y + 1.62, z: c.z }
    const chest = { x: c.x, y: c.y + 1.0, z: c.z }
    if (q.shooters.every(s => lineBlocked(head, s, q.solid) && lineBlocked(chest, s, q.solid))) return c
  }
  return null
}

/**
 * Where to back off to: `dist` blocks from the bot straight away from the shooters' centre.
 * The caller paths there (or as close as it gets).
 */
export function retreatPoint (bot: V3, shooters: readonly V3[], dist = 20): V3 {
  if (!shooters.length) return { ...bot }
  const cx = shooters.reduce((n, s) => n + s.x, 0) / shooters.length
  const cz = shooters.reduce((n, s) => n + s.z, 0) / shooters.length
  let ax = bot.x - cx
  let az = bot.z - cz
  const l = Math.hypot(ax, az)
  if (l < 0.5) { ax = 1; az = 0 } else { ax /= l; az /= l }
  return { x: bot.x + ax * dist, y: bot.y, z: bot.z + az * dist }
}

/** How far from where the trouble started the bot backs off at most (blocks). */
export const RETREAT_CAP = 24
/** The same under heavy fire: getting out of sight matters more than staying near the job. */
export const FLEE_CAP = 48

/**
 * Where to get away to under heavy fire: towards home (or another safe spot) when that lies
 * roughly away from the shooters (within 100 degrees of straight away) and isn't right here, else
 * straight away (retreatPoint). `dist` blocks at most.
 */
export function fleePoint (bot: V3, shooters: readonly V3[], dist = 24, safe?: V3 | null): V3 {
  const away = retreatPoint(bot, shooters, dist)
  if (!safe || !shooters.length) return away
  const sx = safe.x - bot.x
  const sz = safe.z - bot.z
  const sl = Math.hypot(sx, sz)
  if (sl < 6) return away
  const ax = away.x - bot.x
  const az = away.z - bot.z
  const al = Math.hypot(ax, az) || 1
  const cos = (sx * ax + sz * az) / (sl * al)
  if (cos < Math.cos(100 * Math.PI / 180)) return away
  const k = Math.min(dist, sl) / sl
  return { x: bot.x + sx * k, y: sl <= dist ? safe.y : bot.y, z: bot.z + sz * k }
}

/**
 * Where to back off to, capped: retreatPoint, pulled in so it stays within `cap` blocks
 * (horizontally) of `origin`, where the bot was when the shooting started. Null when that gains
 * less than 2 blocks or doesn't get further from the shooters: the bot is at the cap, and should
 * hide, build cover or stand its ground instead of running on. With `safe` (home) the way
 * goes there when that is roughly away from the shooters (fleePoint).
 */
export function cappedRetreat (origin: V3, bot: V3, shooters: readonly V3[], dist = 20, cap = RETREAT_CAP, safe?: V3 | null): V3 | null {
  if (!shooters.length) return null
  let p = safe ? fleePoint(bot, shooters, dist, safe) : retreatPoint(bot, shooters, dist)
  const vx = p.x - origin.x
  const vz = p.z - origin.z
  const l = Math.hypot(vx, vz)
  if (l > cap) p = { x: origin.x + vx / l * cap, y: p.y, z: origin.z + vz / l * cap }
  if (Math.hypot(p.x - bot.x, p.z - bot.z) < 2) return null
  const cx = shooters.reduce((n, s) => n + s.x, 0) / shooters.length
  const cz = shooters.reduce((n, s) => n + s.z, 0) / shooters.length
  if (Math.hypot(p.x - cx, p.z - cz) <= Math.hypot(bot.x - cx, bot.z - cz) + 1) return null
  return p
}

// ---- building cover ----

export interface WallQuery {
  /** The bot's feet (fractional: its body can overlap a neighbouring cell). */
  bot: V3
  /** The shooters' eyes. */
  shooters: readonly V3[]
  /** A block that stops arrows (full collision box). */
  solid: (x: number, y: number, z: number) => boolean
  /** A block may go in this cell: loaded, empty or replaceable, not lava, not in a protected area. */
  placeable: (x: number, y: number, z: number) => boolean
  /** Most blocks to place (wall and pillar). Default 6. */
  maxBlocks?: number
  /** Highest pillar to consider, 0-2. Default 2. */
  maxPillar?: number
}

export interface WallPlan {
  /** Cells to fill, in placing order (pillar blocks first, each block placed against one already there). */
  blocks: V3[]
  /** How many of `blocks` are the pillar under the bot (0: it builds where it stands). */
  pillar: number
  /** Where its feet end up. */
  stand: V3
  /** Blocks plus 2 per pillar block (jumping and placing under itself takes longer). */
  cost: number
}

const key = (x: number, y: number, z: number) => `${x},${y},${z}`
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const

/**
 * Where to put blocks so the bot is covered from every shooter where it stands (open ground, no
 * cover to walk to): a wall in the cells around it, 1 wide and usually 2 high (the head and chest
 * lines run through the layer above the feet, the block below holds it up), or the same on top of
 * a 1-2 block pillar when that is cheaper or the ground around it won't take blocks. Cells the
 * bot's body overlaps are never used (the next ring out is, then). A greedy cover of the sight lines (head and chest to each
 * shooter's eyes): each pick is the cell that blocks the most lines still open. Null when no plan
 * within maxBlocks covers every line.
 */
export function planWall (q: WallQuery): WallPlan | null {
  if (!q.shooters.length) return null
  const maxBlocks = q.maxBlocks ?? 6
  const maxPillar = Math.max(0, Math.min(2, q.maxPillar ?? 2))
  const bx = Math.floor(q.bot.x)
  const by = Math.floor(q.bot.y)
  const bz = Math.floor(q.bot.z)
  let best: WallPlan | null = null
  for (let h = 0; h <= maxPillar; h++) {
    const pillar: V3[] = []
    let ok = true
    for (let i = 0; i < h; i++) {
      if (!q.placeable(bx, by + i, bz)) { ok = false; break }
      pillar.push({ x: bx, y: by + i, z: bz })
    }
    // head room on top of the pillar (feet and head cells free)
    if (h > 0 && (q.solid(bx, by + h, bz) || q.solid(bx, by + h + 1, bz))) ok = false
    if (!ok) continue
    const wall = wallAt(q, { x: q.bot.x, y: by + h, z: q.bot.z }, pillar, maxBlocks - h)
    if (!wall) continue
    const plan: WallPlan = { blocks: [...pillar, ...wall], pillar: h, stand: { x: bx + 0.5, y: by + h, z: bz + 0.5 }, cost: wall.length + 2 * h }
    if (!best || plan.cost < best.cost) best = plan
  }
  return best
}

function wallAt (q: WallQuery, feet: V3, pillar: readonly V3[], budget: number): V3[] | null {
  const fx = Math.floor(feet.x)
  const fy = feet.y
  const fz = Math.floor(feet.z)
  const placed = new Set(pillar.map(p => key(p.x, p.y, p.z)))
  const solidNow = (x: number, y: number, z: number) => q.solid(x, y, z) || placed.has(key(x, y, z))
  const rays: { a: V3, b: V3 }[] = []
  for (const s of q.shooters) {
    for (const dy of [1.62, 1.0]) {
      const a = { x: feet.x, y: fy + dy, z: feet.z }
      if (!lineBlocked(a, s, solidNow)) rays.push({ a, b: s })
    }
  }
  if (!rays.length) return []
  // the bot's body: 0.6 wide, feet and head layers
  const overlapsBody = (x: number, y: number, z: number) => (y === fy || y === fy + 1) &&
    x < feet.x + 0.3 && x + 1 > feet.x - 0.3 && z < feet.z + 0.3 && z + 1 > feet.z - 0.3
  const cands: V3[] = []
  // the cells around it, and one ring further for when its body pokes into a neighbouring cell
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      for (let dy = -1; dy <= 2; dy++) {
        if (dx === 0 && dz === 0 && dy !== 2) continue // own column: only a roof over the head
        const c = { x: fx + dx, y: fy + dy, z: fz + dz }
        if (overlapsBody(c.x, c.y, c.z) || solidNow(c.x, c.y, c.z) || !q.placeable(c.x, c.y, c.z)) continue
        cands.push(c)
      }
    }
  }
  // which open lines each candidate blocks
  const blocks = cands.map(c => rays.map(r => lineBlocked(r.a, r.b, (x, y, z) => x === c.x && y === c.y && z === c.z)))
  const open = new Set(rays.map((_, i) => i))
  const chosen: V3[] = []
  const used = new Set<number>()
  while (open.size) {
    let bi = -1
    let bn = 0
    let bTie = Infinity
    for (let i = 0; i < cands.length; i++) {
      if (used.has(i)) continue
      let n = 0
      for (const r of open) if (blocks[i]![r]) n++
      const c = cands[i]!
      // ties: the nearest ring first, then the chest/head layer, then the side cells over the corners
      const ring = Math.max(Math.abs(c.x - fx), Math.abs(c.z - fz))
      const tie = ring * 2 + Math.abs(c.y - (fy + 0.5)) + (c.x !== fx && c.z !== fz ? 0.25 : 0)
      if (n > bn || (n === bn && n > 0 && tie < bTie)) { bi = i; bn = n; bTie = tie }
    }
    if (bi < 0) return null
    used.add(bi)
    chosen.push(cands[bi]!)
    for (const r of [...open]) if (blocks[bi]![r]) open.delete(r)
    if (chosen.length > budget) return null
  }
  // placing order: each block against something solid; a floating one gets the cell below it first
  const order: V3[] = []
  const has = (x: number, y: number, z: number) => solidNow(x, y, z) || order.some(o => o.x === x && o.y === y && o.z === z)
  const supported = (c: V3) => FACES.some(([dx, dy, dz]) => has(c.x + dx, c.y + dy, c.z + dz))
  const pending = [...chosen].sort((a, b) => a.y - b.y)
  for (let guard = 0; pending.length && guard < 16; guard++) {
    const i = pending.findIndex(supported)
    if (i >= 0) { order.push(pending.splice(i, 1)[0]!); continue }
    const c = pending[0]!
    const below = { x: c.x, y: c.y - 1, z: c.z }
    if (overlapsBody(below.x, below.y, below.z) || has(below.x, below.y, below.z) || !q.placeable(below.x, below.y, below.z) || !supported(below)) return null
    order.push(below)
  }
  if (pending.length || order.length > budget) return null
  return order
}
