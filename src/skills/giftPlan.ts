// Items an owner tosses to the bot (pure, unit tested in test/gift-plan.test.ts). Needs category:
// "missing something it needs" includes food the owner hands over. Pax sat sealed in a bunker at
// night with 7 health and no food while pe4ka threw items at it several times: they landed on the
// lid three blocks above its head, out of pickup reach, collect_drops (score 22) never beat the
// running shelter, and nobody said why. The glue (tracking tosses, opening the lid or a wall,
// thanks, eating) is in gifts.ts.
//
// Minecraft sends no thrower for an item entity, so a toss is recognised by where the item
// spawns: a player's toss starts at their eyes minus 0.3 (1.32 above the feet standing, 0.97
// sneaking), straight above where they stand. Block and mob drops never spawn there (the
// player's own head cell can't be a block, a mob can't stand inside them).

export interface V { x: number, y: number, z: number }

/** A player the bot can see when an item spawns. */
export interface SeenPlayer { name: string, pos: V, owner: boolean }

/** How far from a player's feet a tossed item spawns: horizontally (movement lag), and the height band above the feet. */
export const TOSS = { maxHorizontal: 1.0, minDy: 0.8, maxDy: 1.9 } as const

/** The owner who tossed an item that spawned at `spawn`, or null (not tossed, or tossed by someone else). */
export function tosserOf (spawn: V, players: readonly SeenPlayer[]): string | null {
  let best: { p: SeenPlayer, d: number } | null = null
  for (const p of players) {
    const dy = spawn.y - p.pos.y
    const d = Math.hypot(spawn.x - p.pos.x, spawn.z - p.pos.z)
    if (dy < TOSS.minDy || dy > TOSS.maxDy || d > TOSS.maxHorizontal) continue
    if (!best || d < best.d) best = { p, d }
  }
  // the nearest player it could have come from tossed it; someone else's toss is not a gift
  return best && best.p.owner ? best.p.name : null
}

/**
 * Is an item lying at `item` inside the player's pickup box at `feet`? The server picks items up
 * that touch the player's box grown by 1 sideways and 0.5 up and down (player 0.6 wide, 1.8
 * tall; item 0.25).
 */
export function inPickupReach (feet: V, item: V): boolean {
  const side = 0.3 + 1 + 0.125
  return Math.abs(item.x - feet.x) < side && Math.abs(item.z - feet.z) < side &&
    item.y + 0.25 > feet.y - 0.5 && item.y < feet.y + 1.8 + 0.5
}

export type ShelterKind = 'none' | 'pit' | 'walls' | 'pillar'

export interface GiftDrop {
  id: number
  item: string | null
  count: number
  pos: V
  /** Since it spawned (or was first seen). */
  ageMs: number
  /** The owner who tossed it, or null for any other drop. */
  gift: string | null
}

export interface NearMob { name: string, dist: number }

export interface GiftSituation {
  /** Feet position (entity position, not floored). */
  me: V
  shelter: ShelterKind
  drops: GiftDrop[]
  /** Hostile mobs around and how far they are. */
  threats: NearMob[]
  health: number
  inventoryFull: boolean
}

export type Side = { dx: number, dz: number }

export type GiftStep =
  | { kind: 'none' }
  /** In reach or still in the air: the server hands them over by itself. */
  | { kind: 'wait', ids: number[], why: string }
  /** Not sheltered: walk over to them. */
  | { kind: 'walk', ids: number[] }
  /** Sealed in a pit and they lie on the lid: dig the lid so they fall in, then put it back. */
  | { kind: 'open_lid', ids: number[] }
  /** Walled in: open the wall on this side (both blocks), step into the gap, step back, close it. */
  | { kind: 'open_wall', side: Side, ids: number[] }
  /** Can't take them now, in plain words. */
  | { kind: 'later', ids: number[], why: string }

/** Thrown items fly for about a second; and the server won't hand one over in its first 2 s (40 ticks). */
export const LANDING_MS = 1500
export const PICKUP_DELAY_MS = 2000
/** In reach this long and still not picked up: something else is wrong. */
export const STUCK_IN_REACH_MS = 8000

export const SIDES: readonly Side[] = [{ dx: 1, dz: 0 }, { dx: -1, dz: 0 }, { dx: 0, dz: 1 }, { dx: 0, dz: -1 }]

const flat = (a: V, b: V) => Math.hypot(a.x - b.x, a.z - b.z)
const cell = (v: V) => ({ x: Math.floor(v.x), y: Math.floor(v.y), z: Math.floor(v.z) })
const blocks = (n: number) => `${Math.round(n)} block${Math.round(n) === 1 ? '' : 's'}`

/** Lying on top of the lid of a pit dug at `feet`: the lid is the block two above the feet. */
export function onLid (feet: V, item: V): boolean {
  const f = cell(feet)
  const top = f.y + 3 // the lid's top face
  return Math.floor(item.x) === f.x && Math.floor(item.z) === f.z && item.y >= top - 0.1 && item.y <= top + 1.5
}

/** The wall to open so the item is in reach from the gap (standing in the opened cell), or null. */
export function wallSideFor (feet: V, item: V): Side | null {
  const f = cell(feet)
  let best: { side: Side, d: number } | null = null
  for (const s of SIDES) {
    const gap = { x: f.x + s.dx + 0.5, y: f.y, z: f.z + s.dz + 0.5 }
    if (!inPickupReach(gap, item)) continue
    const d = flat(gap, item)
    if (!best || d < best.d) best = { side: s, d }
  }
  return best?.side ?? null
}

export interface OpenSafety {
  /** Any hostile this close says no. */
  mobRadius: number
  /** A creeper this close says no. */
  creeperRadius: number
  /** At or below this health, any hostile within 16 says no. */
  lowHealth: number
}
export const OPEN_SAFETY: OpenSafety = { mobRadius: 8, creeperRadius: 12, lowHealth: 4 }

/** Why opening the shelter isn't safe right now, or null when it is. */
export function openRefusal (threats: readonly NearMob[], health: number, s: OpenSafety = OPEN_SAFETY): string | null {
  const near = [...threats].sort((a, b) => a.dist - b.dist)
  const creeper = near.find(t => t.name === 'creeper' && t.dist <= s.creeperRadius)
  if (creeper) return `a creeper is ${blocks(creeper.dist)} away`
  const mob = near.find(t => t.dist <= s.mobRadius)
  if (mob) return `a ${mob.name.replace(/_/g, ' ')} is ${blocks(mob.dist)} away`
  const any = near.find(t => t.dist <= 16)
  if (health <= s.lowHealth && any) return `I'm down to ${Math.ceil(health)} health with a ${any.name.replace(/_/g, ' ')} ${blocks(any.dist)} away`
  return null
}

/** What to do about the drops around (`drops` already limited to the ones worth having). */
export function giftStep (s: GiftSituation, safety: OpenSafety = OPEN_SAFETY): GiftStep {
  const drops = s.drops
  if (!drops.length) return { kind: 'none' }
  const ids = (l: GiftDrop[]) => l.map(d => d.id)
  if (s.inventoryFull) return { kind: 'later', ids: ids(drops), why: 'my inventory is full' }
  const flying = drops.filter(d => d.ageMs < LANDING_MS)
  if (flying.length) return { kind: 'wait', ids: ids(flying), why: 'still landing' }
  const reach = drops.filter(d => inPickupReach(s.me, d.pos))
  const waiting = reach.filter(d => d.ageMs < STUCK_IN_REACH_MS)
  if (waiting.length) return { kind: 'wait', ids: ids(waiting), why: 'in reach, the game hands it over in a moment' }
  const rest = drops.filter(d => !reach.includes(d))
  if (!rest.length) return { kind: 'later', ids: ids(reach), why: "it's right next to me but the game won't let me pick it up" }
  if (s.shelter === 'none') return { kind: 'walk', ids: ids(rest) }
  const nearest = rest.reduce((a, b) => flat(a.pos, s.me) <= flat(b.pos, s.me) ? a : b)
  const off = flat(nearest.pos, s.me)
  if (s.shelter === 'pillar') return { kind: 'later', ids: ids(rest), why: `I'm up on a pillar out of the mobs' reach and it fell ${blocks(Math.max(1, s.me.y - nearest.pos.y))} below me; I'll pick it up when I come down` }
  if (s.shelter === 'pit') {
    const lid = rest.filter(d => onLid(s.me, d.pos))
    if (!lid.length) return { kind: 'later', ids: ids(rest), why: `I'm sealed in a hole and it landed on the ground ${blocks(Math.max(1, off))} from it, out of my reach; drop it right on top of the hole and I'll open it` }
    const no = openRefusal(s.threats, s.health, safety)
    return no ? { kind: 'later', ids: ids(lid), why: `it's on the lid of my hole but ${no}; I'll open it once that's gone` } : { kind: 'open_lid', ids: ids(lid) }
  }
  // walls
  for (const d of [...rest].sort((a, b) => flat(a.pos, s.me) - flat(b.pos, s.me))) {
    const side = wallSideFor(s.me, d.pos)
    if (!side) continue
    const no = openRefusal(s.threats, s.health, safety)
    if (no) return { kind: 'later', ids: ids(rest), why: `it's just outside my wall but ${no}; I'll open up once that's gone` }
    const f = cell(s.me)
    const same = rest.filter(x => inPickupReach({ x: f.x + side.dx + 0.5, y: f.y, z: f.z + side.dz + 0.5 }, x.pos))
    return { kind: 'open_wall', side, ids: ids(same) }
  }
  return { kind: 'later', ids: ids(rest), why: `I'm walled in and it landed ${blocks(Math.max(1, off))} away, too far to reach through one opened wall; drop it right against my wall` }
}

/** "5 bread and 2 torches" style list of what drops or counts hold (unknown items as "items"). */
export function itemsText (counts: Record<string, number>): string {
  const parts = Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k.replace(/_/g, ' ')}`)
  if (!parts.length) return 'it'
  if (parts.length > 4) return `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more kinds`
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

export function countsOf (drops: readonly Pick<GiftDrop, 'item' | 'count'>[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const d of drops) { const k = d.item ?? 'item'; out[k] = (out[k] ?? 0) + Math.max(1, d.count) }
  return out
}

/** The thank-you line: "got 5 bread, thanks". */
export function thanksText (counts: Record<string, number>): string {
  return `got ${itemsText(counts)}, thanks`
}

/** Eat what it was given right now: hungry, or hurt with a bar too low to heal on its own (18). */
export function eatGiftNow (i: { food: number, health: number, hasFood: boolean }): boolean {
  return i.hasFood && (i.food <= 14 || (i.health < 16 && i.food < 18))
}

// ---- the book: which drops are gifts, what came in, what was said ----

export interface GiftBook {
  /** Drop entity id -> who tossed it and when. */
  gifts: Map<number, { owner: string, at: number }>
  /** Picked up from each owner since the last thanks. */
  got: Map<string, { counts: Record<string, number>, lastAt: number }>
  /** When each explanation was last said. */
  said: Map<string, number>
}

export const newGiftBook = (): GiftBook => ({ gifts: new Map(), got: new Map(), said: new Map() })

/** Items despawn after 5 minutes; a gift is forgotten a bit after that. */
export const GIFT_TTL_MS = 6 * 60_000

export function noteToss (b: GiftBook, id: number, owner: string, now: number): void {
  b.gifts.set(id, { owner, at: now })
}

export function giftOwner (b: GiftBook, id: number): string | null {
  return b.gifts.get(id)?.owner ?? null
}

/** The bot picked drop `id` up; true when it was a gift (counted for the thanks). */
export function noteCollected (b: GiftBook, id: number, item: string | null, count: number, now: number): boolean {
  const g = b.gifts.get(id)
  if (!g) return false
  b.gifts.delete(id)
  const e = b.got.get(g.owner) ?? { counts: {}, lastAt: now }
  const k = item ?? 'item'
  e.counts[k] = (e.counts[k] ?? 0) + Math.max(1, count)
  e.lastAt = now
  b.got.set(g.owner, e)
  return true
}

/** Thanks due once nothing more came in for `quietMs` (a few tosses in a row get one line). */
export function dueThanks (b: GiftBook, now: number, quietMs = 1500): Array<{ owner: string, counts: Record<string, number>, text: string }> {
  const out: Array<{ owner: string, counts: Record<string, number>, text: string }> = []
  for (const [owner, e] of b.got) {
    if (now - e.lastAt < quietMs) continue
    out.push({ owner, counts: e.counts, text: thanksText(e.counts) })
    b.got.delete(owner)
  }
  return out
}

/** Say this explanation now? At most once per `everyMs` for the same words. */
export function shouldSay (b: GiftBook, key: string, now: number, everyMs = 60_000): boolean {
  const last = b.said.get(key)
  if (last !== undefined && now - last < everyMs) return false
  b.said.set(key, now)
  return true
}

export function pruneGifts (b: GiftBook, now: number): void {
  for (const [id, g] of b.gifts) if (now - g.at > GIFT_TTL_MS) b.gifts.delete(id)
  for (const [k, at] of b.said) if (now - at > GIFT_TTL_MS) b.said.delete(k)
}
