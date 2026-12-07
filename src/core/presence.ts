// Who is on the server for this agent (game-agnostic): when players left, lines held for players
// who are offline, and the short "while you were away" report on their return. The Agent feeds it
// the adapter's playerJoined / playerLeft events; decisions are in presencePlan.ts.
import type { Storage } from './storage.ts'
import { awayReport, holdLine, ownerFacts, resolveOnline, sameName, type HeldLine, type OwnerFact } from './presencePlan.ts'

export interface PresenceHost {
  readonly owners: string[]
  readonly storage: Storage
  readonly inSession: boolean
  readonly adapter: { players? (): string[] }
}

interface Left { name: string, at: number, approx?: boolean }
interface Saved { left: Record<string, Left>, held: HeldLine[] }

const KEY = 'presence'

/** Adds lines to a returning player's report (the goal it worked on, ...). Called at report time. */
export type AwayReporter = (player: string, awayMs: number | undefined) => string | null | undefined

export class Presence {
  private readonly host: PresenceHost
  private readonly now: () => number
  private readonly reporters = new Set<AwayReporter>()
  /** Last return per player: how long they were away (for reports and the LLM's join event). */
  private readonly back = new Map<string, { at: number, awayMs?: number }>()

  constructor (host: PresenceHost, now: () => number = Date.now) {
    this.host = host
    this.now = now
  }

  private load (): Saved {
    const s = this.host.storage.get<Partial<Saved> | null>(KEY, null)
    return { left: s?.left ?? {}, held: s?.held ?? [] }
  }

  private save (s: Saved): void { this.host.storage.set(KEY, s) }

  /** Everyone online (bot included), or null when not in a session or the game can't tell. */
  players (): string[] | null {
    if (!this.host.inSession) return null
    return this.host.adapter.players?.() ?? null
  }

  /** True / false when known; null when it can't tell (treat as online). */
  isOnline (name: string): boolean | null {
    const r = resolveOnline(this.players(), name)
    return r === undefined ? null : r !== null
  }

  /** When `name` left (or was noticed gone), if they are offline. */
  leftAt (name: string): Left | undefined {
    return this.load().left[name.toLowerCase()]
  }

  /** How long `name` had been away when they came back last (within the last 10 minutes). */
  lastAway (name: string): number | undefined {
    const b = this.back.get(name.toLowerCase())
    return b && this.now() - b.at < 600_000 ? b.awayMs : undefined
  }

  /** The adapter said `name` left. */
  left (name: string): void {
    const s = this.load()
    s.left[name.toLowerCase()] = { name, at: this.now() }
    this.save(s)
  }

  /** The adapter said `name` joined (also the player list replayed on spawn). */
  joined (name: string): void {
    const s = this.load()
    const l = s.left[name.toLowerCase()]
    this.back.set(name.toLowerCase(), { at: this.now(), ...(l ? { awayMs: this.now() - l.at } : {}) })
    if (l) { delete s.left[name.toLowerCase()]; this.save(s) }
  }

  /**
   * After a spawn, once the player list is in: owners the bot thought online but who aren't are
   * marked gone from now (they left while the bot was away), and returned owners are cleared.
   */
  reconcile (): void {
    const players = this.players()
    if (!players) return
    const s = this.load()
    let changed = false
    for (const o of this.host.owners) {
      const on = resolveOnline(players, o)
      const k = o.toLowerCase()
      if (on && s.left[k]) { delete s.left[k]; changed = true }
      if (!on && !s.left[k]) { s.left[k] = { name: o, at: this.now(), approx: true }; changed = true }
    }
    if (changed) this.save(s)
  }

  /** Keeps a line for an offline player, for their return. */
  hold (to: string, text: string): void {
    const s = this.load()
    s.held = holdLine(s.held, { to, text: text.slice(0, 200), at: this.now() })
    this.save(s)
  }

  /** Lines held for `name`. */
  heldFor (name: string): HeldLine[] {
    return this.load().held.filter(h => sameName(h.to, name))
  }

  /** Registers a reporter; returns the unregister function. */
  addReporter (fn: AwayReporter): () => void {
    this.reporters.add(fn)
    return () => { this.reporters.delete(fn) }
  }

  /** The report for a player who is back, and forgets what was held for them. Null when nothing to tell. */
  takeReport (name: string): string | null {
    const s = this.load()
    const mine = s.held.filter(h => sameName(h.to, name) && this.now() - h.at < 86_400_000)
    const away = this.lastAway(name)
    const extra: string[] = []
    for (const r of this.reporters) {
      try { const t = r(name, away); if (t) extra.push(t) } catch {}
    }
    // reporters first: the held lines are newer and show first
    const text = awayReport([...extra, ...mine.map(h => h.text)], away)
    const rest = s.held.filter(h => !sameName(h.to, name))
    if (rest.length !== s.held.length) { s.held = rest; this.save(s) }
    // only what the reporters say (no held lines): worth a line after a real absence
    return mine.length || (extra.length && (away ?? 0) >= 5 * 60_000) ? text : null
  }

  /** Owners online or not, for observe(). */
  ownerFacts (): OwnerFact[] {
    return ownerFacts(this.host.owners, this.players(), n => this.leftAt(n), this.now())
  }
}
