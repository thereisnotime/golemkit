// Spend guardrails over the usage counters: a sliding one-hour window (in memory) and the
// calendar day (from the persisted daily bucket, so restarts don't reset it). Dollars only
// count real API spend; subscription turns are limited by turns and tokens.
// Tokens are weighted: cache reads count at `cachedWeight` (default 0.1, what they cost on the
// API and roughly how plans count them), so a turn that rereads a cached prompt doesn't eat the
// budget like a fresh one. `pressure()` tells the runtime how close it is to a limit, so it can
// shrink the context before it has to refuse.
import type { TurnUsage, UsageTotals } from './usage.ts'

export interface BudgetOptions {
  /** Max LLM turns per hour (0 = unlimited). Default 60. */
  turnsPerHour?: number
  /** Max weighted tokens per hour (uncached input + output + cache reads x cachedWeight; 0 = unlimited). Default 400k. */
  tokensPerHour?: number
  /** Max estimated API USD per hour (0 = unlimited). Default 1. */
  usdPerHour?: number
  /** Max input+output tokens per calendar day (0 = unlimited). Default 0. */
  tokensPerDay?: number
  /** Max estimated API USD per calendar day (0 = unlimited). Default 5. */
  usdPerDay?: number
  /** Weight of cache-read input tokens in the token budgets. Default 0.1. */
  cachedWeight?: number
  /** Weight of cache-write input tokens. Default 1. */
  cacheWriteWeight?: number
  /** From this share of any limit on, turns run lean (shorter context, fewer steps). Default 0.7; 1 = never. */
  degradeAt?: number
}

/** Token counts the budget weighs. */
export interface TokenCounts { inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number }

/** Budget tokens of a turn: uncached input and output at 1, cache reads and writes at their weights. Pure. */
export function weighTokens (u: TokenCounts, cachedWeight = 0.1, cacheWriteWeight = 1): number {
  const read = u.cacheReadTokens ?? 0
  const write = u.cacheWriteTokens ?? 0
  const fresh = Math.max(0, u.inputTokens - read - write)
  return Math.round(fresh + read * cachedWeight + write * cacheWriteWeight + u.outputTokens)
}

interface Entry { at: number, tokens: number, usd: number }

const HOUR = 3_600_000

export class Budget {
  turnsPerHour: number
  tokensPerHour: number
  usdPerHour: number
  tokensPerDay: number
  usdPerDay: number
  cachedWeight: number
  cacheWriteWeight: number
  degradeAt: number
  private entries: Entry[] = []
  private readonly now: () => number
  private readonly today: () => UsageTotals | undefined

  /** Updates limits live (keys left out keep their value). */
  configure (opts: BudgetOptions): void {
    if (opts.turnsPerHour !== undefined) this.turnsPerHour = opts.turnsPerHour
    if (opts.tokensPerHour !== undefined) this.tokensPerHour = opts.tokensPerHour
    if (opts.usdPerHour !== undefined) this.usdPerHour = opts.usdPerHour
    if (opts.tokensPerDay !== undefined) this.tokensPerDay = opts.tokensPerDay
    if (opts.usdPerDay !== undefined) this.usdPerDay = opts.usdPerDay
    if (opts.cachedWeight !== undefined) this.cachedWeight = opts.cachedWeight
    if (opts.cacheWriteWeight !== undefined) this.cacheWriteWeight = opts.cacheWriteWeight
    if (opts.degradeAt !== undefined) this.degradeAt = opts.degradeAt
  }

  constructor (opts: BudgetOptions = {}, deps: { now?: () => number, today?: () => UsageTotals | undefined } = {}) {
    this.turnsPerHour = opts.turnsPerHour ?? 60
    this.tokensPerHour = opts.tokensPerHour ?? 400_000
    this.usdPerHour = opts.usdPerHour ?? 1
    this.tokensPerDay = opts.tokensPerDay ?? 0
    this.usdPerDay = opts.usdPerDay ?? 5
    this.cachedWeight = opts.cachedWeight ?? 0.1
    this.cacheWriteWeight = opts.cacheWriteWeight ?? 1
    this.degradeAt = opts.degradeAt ?? 0.7
    this.now = deps.now ?? Date.now
    this.today = deps.today ?? (() => undefined)
  }

  private prune (): void {
    const cutoff = this.now() - HOUR
    while (this.entries.length && this.entries[0]!.at < cutoff) this.entries.shift()
  }

  /** Returns null if another turn is allowed, otherwise why not. */
  blocked (): string | null {
    const h = this.hour()
    if (this.turnsPerHour > 0 && h.turns >= this.turnsPerHour) return `turn budget used (${h.turns}/${this.turnsPerHour} this hour)`
    if (this.tokensPerHour > 0 && h.tokens >= this.tokensPerHour) return `token budget used (${h.tokens}/${this.tokensPerHour} this hour)`
    if (this.usdPerHour > 0 && h.usd >= this.usdPerHour) return `cost budget used ($${h.usd.toFixed(3)}/$${this.usdPerHour} this hour)`
    const d = this.today()
    if (d) {
      const tokens = this.weigh(d)
      if (this.tokensPerDay > 0 && tokens >= this.tokensPerDay) return `daily token budget used (${tokens}/${this.tokensPerDay})`
      if (this.usdPerDay > 0 && d.costUsd >= this.usdPerDay) return `daily cost budget used ($${d.costUsd.toFixed(3)}/$${this.usdPerDay})`
    }
    return null
  }

  /** Budget tokens of some usage (weighted, see weighTokens). */
  weigh (u: TokenCounts): number {
    return weighTokens(u, this.cachedWeight, this.cacheWriteWeight)
  }

  /** Records one finished (or failed) turn. */
  record (u?: Pick<TurnUsage, 'inputTokens' | 'outputTokens' | 'costUsd'> & Partial<Pick<TurnUsage, 'cacheReadTokens' | 'cacheWriteTokens'>>): void {
    this.entries.push({
      at: this.now(),
      tokens: u ? this.weigh(u) : 0,
      usd: u?.costUsd ?? 0
    })
  }

  /** The largest share of any limit used so far (0 = nothing, 1 = a limit is reached). */
  pressure (): number {
    const h = this.hour()
    const shares = [
      this.turnsPerHour > 0 ? h.turns / this.turnsPerHour : 0,
      this.tokensPerHour > 0 ? h.tokens / this.tokensPerHour : 0,
      this.usdPerHour > 0 ? h.usd / this.usdPerHour : 0
    ]
    const d = this.today()
    if (d) {
      if (this.tokensPerDay > 0) shares.push(this.weigh(d) / this.tokensPerDay)
      if (this.usdPerDay > 0) shares.push(d.costUsd / this.usdPerDay)
    }
    return Math.max(0, ...shares)
  }

  /** True when turns should run lean (pressure at or above degradeAt). */
  get lean (): boolean {
    return this.degradeAt < 1 && this.pressure() >= this.degradeAt
  }

  /** Usage in the last hour. */
  hour (): { turns: number, tokens: number, usd: number } {
    this.prune()
    return this.entries.reduce((a, e) => ({ turns: a.turns + 1, tokens: a.tokens + e.tokens, usd: a.usd + e.usd }), { turns: 0, tokens: 0, usd: 0 })
  }
}
