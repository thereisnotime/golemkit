// Learns where the server refuses block breaking (spawn protection, claims) and keeps the
// pathfinder from planning digs there.
//
// A refused break looks like this: we finish digging, mineflayer marks the block as air,
// then the server sends a block update restoring the old block. Without help the
// pathfinder re-plans through the same block forever ("can't break dirt").
//
// Zones are kept per server in data/protected-<host>-<port>.json, with the breaks the server let
// through near them (`allowed`): a break that went through is proof the spot is not protected,
// which the inferred spawn-protection square (descendPlan.spawnSquare) and the local movement
// planner use, so a guess never boxes the bot in where it may dig (Pax, 543 84 67, 6 Dec 2026:
// 130 minutes in a bunker it had dug itself, sure it was in spawn protection).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export interface Zone { x: number, y: number, z: number, at: string }

const ZONE_RADIUS = 20

/** A second refusal confirms a zone only this close to the first, */
export const CONFIRM_RADIUS = 8
/** within this long of it, */
export const CONFIRM_WINDOW_MS = 5 * 60_000
/** and at least this long after it: one lag rollback reverts several blocks at once and counts once. */
export const CONFIRM_GAP_MS = 5_000

export interface Refusal { x: number, y: number, z: number, t: number }

/** A break the server let through. */
export interface Allowed { x: number, y: number, z: number, at: string }

/** Allowed breaks are kept only this close to a zone (where a guess about protection can be wrong), */
export const ALLOWED_NEAR_ZONE = 64
/** one per this many blocks, */
export const ALLOWED_SPACING = 3
/** and at most this many (the oldest go first). */
export const ALLOWED_MAX = 128

export interface RefusalOptions {
  /** Confirmed some other way (inside vanilla spawn protection, a retry refused again): record at once. */
  confirmed?: boolean
  /** A crop, farmland or plant break (harvest, tilling, grass for seeds): rollbacks there are lag, never a zone. */
  crop?: boolean
  now?: number
}

/**
 * What one refused break means (pure): 'zone' when it confirms a protected area, 'suspect' when
 * it is only noted (a first refusal, or one in the same lag burst as an earlier one), 'ignore'
 * for crop and plant breaks. A zone needs a second refusal within CONFIRM_RADIUS blocks of an
 * earlier one, CONFIRM_GAP_MS to CONFIRM_WINDOW_MS after it, or `confirmed`.
 */
export function refusalVerdict (suspects: readonly Refusal[], p: { x: number, y: number, z: number }, opts: RefusalOptions = {}): 'zone' | 'suspect' | 'ignore' {
  if (opts.crop) return 'ignore'
  if (opts.confirmed) return 'zone'
  const now = opts.now ?? Date.now()
  const earlier = suspects.some(s => now - s.t >= CONFIRM_GAP_MS && now - s.t < CONFIRM_WINDOW_MS &&
    Math.abs(s.x - p.x) <= CONFIRM_RADIUS && Math.abs(s.y - p.y) <= CONFIRM_RADIUS && Math.abs(s.z - p.z) <= CONFIRM_RADIUS)
  return earlier ? 'zone' : 'suspect'
}

export class ProtectedAreas {
  readonly file: string
  zones: Zone[] = []
  /** Breaks the server let through near a zone (see allow). */
  allowed: Allowed[] = []
  /** Single refusals waiting for a second one nearby; lag rollbacks look like refusals too. */
  private suspects: Refusal[] = []

  constructor (file: string) {
    this.file = file
    try {
      const j = JSON.parse(readFileSync(file, 'utf8'))
      this.zones = j.zones ?? []
      this.allowed = Array.isArray(j.allowed) ? j.allowed : []
    } catch {}
  }

  isProtected (p: { x: number, y: number, z: number }, radius = ZONE_RADIUS): boolean {
    return !!this.zoneAt(p, radius)
  }

  /** The zone covering `p`, if any. */
  zoneAt (p: { x: number, y: number, z: number }, radius = ZONE_RADIUS): Zone | undefined {
    return this.zones.find(z => Math.abs(z.x - p.x) <= radius && Math.abs(z.z - p.z) <= radius && Math.abs(z.y - p.y) <= radius * 2)
  }

  /**
   * Records a refused break (see refusalVerdict): a zone only after a second refusal within 8
   * blocks, 5 seconds to 5 minutes after the first (one rollback can be lag, and a lag burst
   * reverts several blocks at once), or right away with `confirmed`; never for `crop` breaks.
   * Returns true if this created a new zone.
   */
  add (p: { x: number, y: number, z: number }, opts: RefusalOptions = {}): boolean {
    if (this.isProtected(p, ZONE_RADIUS / 2)) return false
    const now = opts.now ?? Date.now()
    const verdict = refusalVerdict(this.suspects, p, { ...opts, now })
    if (verdict === 'ignore') return false
    if (verdict === 'suspect') {
      this.suspects = [...this.suspects.filter(s => now - s.t < CONFIRM_WINDOW_MS), { x: p.x, y: p.y, z: p.z, t: now }].slice(-32)
      return false
    }
    this.zones.push({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: new Date(now).toISOString() })
    // a refusal here outweighs a break let through here before (a claim made since)
    this.allowed = this.allowed.filter(a => Math.abs(a.x - Math.floor(p.x)) > 1 || Math.abs(a.y - Math.floor(p.y)) > 1 || Math.abs(a.z - Math.floor(p.z)) > 1)
    this.save()
    return true
  }

  /**
   * Records a break the server let through, when it is within ALLOWED_NEAR_ZONE of a zone and
   * not within ALLOWED_SPACING of one already kept (far from every zone nothing is guessed, so
   * there is nothing to correct). Returns true if it was kept.
   */
  allow (p: { x: number, y: number, z: number }, now = Date.now()): boolean {
    const q = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) }
    if (!this.zones.some(z => Math.abs(z.x - q.x) <= ALLOWED_NEAR_ZONE && Math.abs(z.z - q.z) <= ALLOWED_NEAR_ZONE)) return false
    if (this.allowed.some(a => Math.abs(a.x - q.x) <= ALLOWED_SPACING && Math.abs(a.y - q.y) <= ALLOWED_SPACING && Math.abs(a.z - q.z) <= ALLOWED_SPACING)) return false
    this.allowed = [...this.allowed, { ...q, at: new Date(now).toISOString() }].slice(-ALLOWED_MAX)
    this.save()
    return true
  }

  /** A break was let through within `radius` blocks of `p` (each axis). */
  allowedNear (p: { x: number, y: number, z: number }, radius = 1): boolean {
    const x = Math.floor(p.x); const y = Math.floor(p.y); const z = Math.floor(p.z)
    return this.allowed.some(a => Math.abs(a.x - x) <= radius && Math.abs(a.y - y) <= radius && Math.abs(a.z - z) <= radius)
  }

  /** Keeps only the zones `keep` accepts; returns how many went. */
  prune (keep: (z: Zone) => boolean): number {
    const before = this.zones.length
    this.zones = this.zones.filter(keep)
    if (this.zones.length !== before) this.save()
    return before - this.zones.length
  }

  clear (): void {
    this.zones = []
    this.allowed = []
    this.suspects = []
    this.save()
  }

  private save (): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify({ zones: this.zones, ...(this.allowed.length ? { allowed: this.allowed } : {}) }, null, 2) + '\n')
    } catch {}
  }

  /** Pathfinder exclusion: digging inside a zone costs Infinity (never planned). */
  breakCost = (block: { position: { x: number, y: number, z: number } }): number =>
    this.isProtected(block.position) ? Infinity : 0
}
