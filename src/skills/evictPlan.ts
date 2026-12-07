// Evicting hostile mobs from a build site: creative builders with operator rights teleport
// hostile mobs near their active build (solo job or group unit) far away with a server command,
// so they stop standing in build cells (the server refuses placements there) and stop attacking.
// It never attacks anything and never touches players, villagers, golems, animals, pets, named
// or leashed mobs. The timer that runs it is in evict.ts; settings build.evictHostiles.*.
//
// Pure: plain data in, plain data out, the clock passed in. Unit tests: test/evict-plan.test.ts.
// Docs: docs/guide/build-jobs.md#evicting-hostile-mobs.
import { toggleSettings } from '../core/toggles.ts'

export interface XYZ { x: number, y: number, z: number }
export interface Box { min: XYZ, max: XYZ }

export interface EvictSettings {
  /** On by default; it only runs in creative with an active build site (or withoutSite). */
  enabled: boolean
  /** Blocks around the site box (or the bot) that count as near. */
  radius: number
  /** Seconds between runs. */
  every: number
  /** How far from the site the mobs are sent, blocks. */
  distance: number
  /** Only these mob names (empty: every hostile mob, and every friendly one when `friendly`). */
  types: string[]
  /** Animals and neutral mobs too (cows, sheep, untamed wolves...): anything in the cells stops a placement. Tamed, named and leashed ones stay. */
  friendly: boolean
  /** Most teleport commands per run. */
  perRun: number
  /** Also run around the bot when it has no active build site. */
  withoutSite: boolean
  /** After a refused command (no operator rights), minutes before trying again. */
  backoffMinutes: number
}

/**
 * Only the mobs that damage a build: creepers blow it up, endermen take blocks, ghasts' fireballs.
 * The builders are in creative, so the rest can't hurt them, and every /spreadplayers is announced
 * to every operator: evicting every hostile spammed the owner's chat at night (2026-12-07).
 */
export const BUILD_GRIEFERS = ['creeper', 'enderman', 'ghast']
export const EVICT_SETTINGS: EvictSettings = { enabled: true, radius: 8, every: 60, distance: 200, types: BUILD_GRIEFERS, friendly: false, perRun: 6, withoutSite: false, backoffMinutes: 60 }

/** settings.build.evictHostiles with per-key fallback to the defaults. Pure. */
export function evictSettings (build: unknown): EvictSettings {
  const raw = build && typeof build === 'object' ? (build as Record<string, unknown>).evictHostiles : undefined
  return toggleSettings('build.evictHostiles', raw, EVICT_SETTINGS)
}

/** What the planner needs to know about an entity (the skill reads it from mineflayer). */
export interface EvictCandidate {
  uuid?: string
  name: string
  /** minecraft-data type: hostile, mob, animal, player, ... */
  type?: string
  pos: XYZ
  /** Has a custom name (name tag). */
  named?: boolean
  /** Has an owner or the tamed flag. */
  owned?: boolean
  /** Leashed, or riding something. */
  attached?: boolean
  /** A player's name (players are never touched). */
  username?: string
}

/** minecraft-data types these as plain "mob" although they attack on sight. */
const ALSO_HOSTILE = new Set(['phantom', 'ghast', 'slime', 'magma_cube', 'hoglin', 'zoglin'])
/** Neutral until provoked: left alone unless listed in types. */
const NEUTRAL = new Set(['enderman', 'piglin', 'zombified_piglin', 'piglin_brute'])
/** Never sent away by this: bosses and structure mobs (teleporting them breaks fights and structures). */
const NEVER_HOSTILE = new Set(['ender_dragon', 'wither', 'elder_guardian', 'shulker', 'warden'])
/** Never touched, even when listed in types: people, a village's own, decorations. */
const PROTECTED = new Set(['player', 'villager', 'wandering_trader', 'iron_golem', 'snow_golem', 'allay', 'armor_stand'])
/** Pet kinds: only moved with `friendly` on, and never once tamed (the owned check). */
const PETS = new Set(['wolf', 'cat', 'parrot', 'horse', 'donkey', 'mule', 'llama', 'trader_llama', 'camel', 'fox', 'ocelot', 'axolotl'])
const FRIENDLY_TYPES = new Set(['animal', 'passive', 'water_creature', 'ambient'])

/**
 * Why a mob must not be evicted, or null when it may be. Hostile mobs only (or the names in
 * `types`); never players, villagers, golems, animals, pets, named or leashed mobs. Pure.
 */
export function evictRefusal (e: EvictCandidate, types: readonly string[] = [], friendly = false): string | null {
  if (e.type === 'player' || e.username) return 'player'
  if (PROTECTED.has(e.name)) return 'protected'
  if (NEVER_HOSTILE.has(e.name)) return 'boss'
  const isFriendly = PETS.has(e.name) || FRIENDLY_TYPES.has(e.type ?? '') || NEUTRAL.has(e.name)
  if (types.length) {
    if (!types.includes(e.name)) return 'not listed'
    if (!friendly && (PETS.has(e.name) || FRIENDLY_TYPES.has(e.type ?? ''))) return 'not hostile'
    if (!isFriendly && e.type !== 'hostile' && e.type !== 'mob') return 'not a mob'
  } else if (friendly && isFriendly) {
    // fine: any animal or neutral mob on the site goes (tamed, named and leashed checked below)
  } else {
    if (PETS.has(e.name) || FRIENDLY_TYPES.has(e.type ?? '')) return 'not hostile'
    if (NEUTRAL.has(e.name)) return 'neutral'
    if (e.type !== 'hostile' && !ALSO_HOSTILE.has(e.name)) return 'not hostile'
  }
  if (e.owned) return 'tamed'
  if (e.named) return 'named'
  if (e.attached) return 'leashed'
  if (!e.uuid) return 'no uuid'
  return null
}

/** A point is within `pad` blocks of a box (every axis). Pure. */
export function nearBox (box: Box, p: XYZ, pad: number): boolean {
  return p.x >= box.min.x - pad && p.x <= box.max.x + 1 + pad && p.y >= box.min.y - pad && p.y <= box.max.y + 1 + pad && p.z >= box.min.z - pad && p.z <= box.max.z + 1 + pad
}

export const boxCenter = (box: Box): XYZ => ({ x: (box.min.x + box.max.x + 1) / 2, y: (box.min.y + box.max.y + 1) / 2, z: (box.min.z + box.max.z + 1) / 2 })

/** Spots `distance` out from the center that are tried, one per direction. */
const DIRECTIONS = 16

/**
 * Where to send the mobs: `distance` blocks from the site center, in the direction that keeps
 * them furthest from every player (and the other places to avoid); with nobody about, away from
 * where most of the mobs are. Whole block x and z; the server finds the surface height. Pure.
 */
export function evictDestination (center: XYZ, distance: number, avoid: readonly XYZ[], mobs: readonly XYZ[] = []): { x: number, z: number } {
  let best = { x: Math.round(center.x + distance), z: Math.round(center.z) }
  let bestScore = -Infinity
  // the way the mobs already are from the center: a small tie-break when no one is about
  const mx = mobs.reduce((s, m) => s + (m.x - center.x), 0)
  const mz = mobs.reduce((s, m) => s + (m.z - center.z), 0)
  const ml = Math.hypot(mx, mz)
  for (let i = 0; i < DIRECTIONS; i++) {
    const a = (i / DIRECTIONS) * 2 * Math.PI
    const x = center.x + Math.cos(a) * distance
    const z = center.z + Math.sin(a) * distance
    const nearest = avoid.length ? Math.min(...avoid.map(p => Math.hypot(p.x - x, p.z - z))) : 0
    const lean = ml > 0 ? (Math.cos(a) * mx + Math.sin(a) * mz) / ml : 0
    const score = nearest + lean
    if (score > bestScore + 1e-9) { bestScore = score; best = { x: Math.round(x), z: Math.round(z) } }
  }
  return best
}

export interface EvictPick { uuid: string, name: string }

export interface EvictPlan {
  /** The mobs to send this run, nearest to the site first, at most perRun. */
  picks: EvictPick[]
  /** Hostiles near that were left for a later run (over perRun). */
  later: number
  to: { x: number, z: number }
  /** The /spreadplayers command per pick (the server puts them on safe ground). */
  commands: string[]
}

export interface EvictInput {
  /** The build site's box; null: around the bot. */
  box: Box | null
  bot: XYZ
  entities: readonly EvictCandidate[]
  /** Other players (their positions); the bot itself not included. */
  players: readonly XYZ[]
  settings: Pick<EvictSettings, 'radius' | 'distance' | 'types' | 'perRun'> & { friendly?: boolean }
  /** uuid -> when it was last sent away (not again within recentMs, the entity list may lag). */
  recent?: ReadonlyMap<string, number>
  now: number
  recentMs?: number
}

/** Spread around the destination, blocks, so they don't land in one stack. */
export const SPREAD_RANGE = 16

/** Which hostile mobs near the site to send away this run, where, and the commands. Pure. */
export function planEviction (o: EvictInput): EvictPlan {
  const at = { x: Math.floor(o.bot.x), y: Math.floor(o.bot.y), z: Math.floor(o.bot.z) }
  const box: Box = o.box ?? { min: at, max: at }
  const center = boxCenter(box)
  const recentMs = o.recentMs ?? 60_000
  const seen = new Set<string>()
  const near = o.entities
    .filter(e => evictRefusal(e, o.settings.types, o.settings.friendly) === null && nearBox(box, e.pos, o.settings.radius))
    .filter(e => {
      const last = o.recent?.get(e.uuid!)
      if (last !== undefined && o.now - last < recentMs) return false
      if (seen.has(e.uuid!)) return false
      seen.add(e.uuid!)
      return true
    })
    .sort((a, b) => Math.hypot(a.pos.x - center.x, a.pos.z - center.z) - Math.hypot(b.pos.x - center.x, b.pos.z - center.z))
  const take = near.slice(0, Math.max(0, o.settings.perRun))
  const to = evictDestination(center, o.settings.distance, o.players, take.map(e => e.pos))
  const picks = take.map(e => ({ uuid: e.uuid!, name: e.name }))
  return { picks, later: near.length - take.length, to, commands: picks.map(p => spreadCommand(to, p.uuid)) }
}

/** /spreadplayers puts the entity on the highest safe block (not in water or lava) near x z. */
export const spreadCommand = (to: { x: number, z: number }, uuid: string) => `/spreadplayers ${to.x} ${to.z} 0 ${SPREAD_RANGE} false ${uuid}`

/** "zombie x2, skeleton" for the log line. Pure. */
export function evictSummary (picks: readonly EvictPick[]): string {
  const n = new Map<string, number>()
  for (const p of picks) n.set(p.name, (n.get(p.name) ?? 0) + 1)
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, v]) => (v > 1 ? `${k} x${v}` : k)).join(', ')
}

/**
 * The one bot of a group that evicts for the group's site: the first name (sorted) among the
 * members seen within `freshMs`, the bot itself always counting. Pure.
 */
export function groupEvictor (members: Record<string, { seen: number }>, me: string, now: number, freshMs = 120_000): string {
  const live = Object.entries(members).filter(([n, m]) => n === me || now - (m?.seen ?? 0) <= freshMs).map(([n]) => n)
  if (!live.includes(me)) live.push(me)
  return live.sort()[0]!
}
