// Who is on the server, as far as the bot's work goes (pure, game-agnostic). pe4ka on 2026-12-07:
// "he needs to be aware of when his target or master leaves the server". Pax kept pathing to
// where a player had logged off, whispered reports into the void and counted its "on my own"
// time from the owner's last word, not from when they left. The Presence tracker (presence.ts)
// keeps the state; this file decides: which player an action is about, whether a line to a
// player goes out, waits for their return or is dropped, and the short "while you were away"
// line on their return.

/** Same player name, case ignored. */
export function sameName (a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase()
}

/**
 * The online player a name means: exact match (case ignored), else the only one it is a prefix
 * of. Null when nobody online matches; undefined when the list is unknown.
 */
export function resolveOnline (players: readonly string[] | null | undefined, name: string): string | null | undefined {
  if (!players) return undefined
  const n = name.toLowerCase()
  const exact = players.find(p => p.toLowerCase() === n)
  if (exact) return exact
  const pre = players.filter(p => p.toLowerCase().startsWith(n))
  return pre.length === 1 ? pre[0]! : null
}

/** True / false when the player list is known, null when it isn't (treat as online). */
export function onlineIn (players: readonly string[] | null | undefined, name: string): boolean | null {
  const r = resolveOnline(players, name)
  return r === undefined ? null : r !== null
}

/**
 * The player an action is about (come, follow, guard, give to...): `params.player`, else the
 * player it runs for. Only for actions that declare `targetsPlayer`.
 */
export function actionTarget (targetsPlayer: boolean | undefined, params: unknown, forPlayer?: string): string | undefined {
  if (!targetsPlayer) return undefined
  const p = (params as { player?: unknown } | null | undefined)?.player
  return typeof p === 'string' && p.trim() ? p.trim() : forPlayer
}

/**
 * Does `left` leaving end an action about `target`? The same name, or a short form of it that
 * no player still online answers to.
 */
export function endsWithLeave (target: string | undefined, left: string, stillOnline: readonly string[] | null | undefined): boolean {
  if (!target) return false
  if (sameName(target, left)) return true
  return left.toLowerCase().startsWith(target.toLowerCase()) && !resolveOnline(stillOnline ?? [], target)
}

export type ChatRoute = 'send' | 'hold' | 'drop'

/**
 * What to do with a whisper or reply to a player: send it when they're online (or nobody knows),
 * otherwise hold it for their return when it matters (`hold`, default: lines to owners) or drop it.
 */
export function chatRoute (o: { online: boolean | null, owner: boolean, hold?: boolean }): ChatRoute {
  if (o.online !== false) return 'send'
  if (o.hold === false) return 'drop'
  return o.hold || o.owner ? 'hold' : 'drop'
}

export interface HeldLine { to: string, text: string, at: number }

export interface HoldOptions {
  /** Lines kept per player, newest kept. Default 6. */
  perPlayer?: number
  /** Lines older than this are forgotten. Default 24 h. */
  maxAgeMs?: number
}

/** Adds a line for an offline player: same text again only moves it to the end; old and surplus lines go. */
export function holdLine (held: readonly HeldLine[], line: HeldLine, o: HoldOptions = {}): HeldLine[] {
  const per = o.perPlayer ?? 6
  const maxAge = o.maxAgeMs ?? 86_400_000
  const rest = held.filter(h => line.at - h.at < maxAge && !(sameName(h.to, line.to) && h.text === line.text))
  const out = [...rest, line]
  const mine = out.filter(h => sameName(h.to, line.to))
  const drop = new Set(mine.slice(0, Math.max(0, mine.length - per)))
  return out.filter(h => !drop.has(h))
}

/** "40 min", "3 h", "2 h 15 min". */
export function fmtAway (ms: number): string {
  const m = Math.max(1, Math.round(ms / 60_000))
  if (m < 90) return `${m} min`
  const h = Math.floor(m / 60)
  const r = m % 60
  return r >= 10 && h < 6 ? `${h} h ${r} min` : `${Math.round(m / 60)} h`
}

export interface AwayReportOptions {
  /** Items shown; the rest are counted. Default 3. */
  maxItems?: number
  /** Characters per item. Default 90. */
  itemLen?: number
}

/**
 * The one line for a player who is back: what the bot held for them and what its reporters
 * (the goal, ...) say, newest first, kept short. Null when there is nothing to tell.
 */
export function awayReport (lines: readonly string[], awayMs: number | undefined, o: AwayReportOptions = {}): string | null {
  const max = o.maxItems ?? 3
  const len = o.itemLen ?? 90
  const items = [...new Set(lines.map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean))]
  if (!items.length) return null
  const shown = items.slice(-max).reverse().map(t => t.length > len ? `${t.slice(0, len - 3).trimEnd()}...` : t)
  const more = items.length - shown.length
  const head = awayMs !== undefined && awayMs >= 60_000 ? `while you were away (${fmtAway(awayMs)})` : 'while you were away'
  return `${head}: ${shown.join(' | ')}${more > 0 ? ` (+${more} more)` : ''}`
}

export interface OwnerFact {
  name: string
  online: boolean
  /** Minutes since they left, when the bot saw it (or noticed they were gone). */
  leftMinutesAgo?: number
}

/** Owners online or not, for observe() and the LLM: who the bot works for and since when they're gone. */
export function ownerFacts (owners: readonly string[], players: readonly string[] | null | undefined, leftAt: (name: string) => { name: string, at: number } | undefined, now: number): OwnerFact[] {
  return owners.map(o => {
    const on = resolveOnline(players, o)
    if (on || on === undefined) return { name: on ?? o, online: true }
    const l = leftAt(o)
    return { name: l?.name ?? o, online: false, ...(l ? { leftMinutesAgo: Math.max(0, Math.round((now - l.at) / 60_000)) } : {}) }
  })
}
