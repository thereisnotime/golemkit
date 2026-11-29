// Putting precious things away before they are lost (pure, unit tested in test/stash-plan.test.ts).
// Pax carried 223 items from its old base around a new home with nothing to eat, starved to 1
// health and lost them all to one zombie villager. Gems, ores and metal belong in a chest at home
// as soon as a start-over settles, and whenever the bot is weak (low health, starving, night, no
// armour) and carries more of them than the knob allows.
//
// Here: the settings (settings.stash, per-key fallback from the stash.* toggles), what counts as
// precious (preciousCarried), what makes the bot weak (weakReasons) and the decision (stashDecision).
// The stash_precious behaviour (adapter behaviors/storage.ts) reads the world into these and does
// the walking and storing.

import { toggleSettings } from '../core/toggles.ts'

/** settings.stash. The type, range and description of every key live in the stash.* toggles. */
export interface StashSettings {
  enabled: boolean
  /** Pack kinds (startOverPlan PackKind) that count as precious. */
  kinds: string[]
  /** Item names never stashed (prefix* and *suffix work). */
  keep: string[]
  /** Weak and carrying at least this many precious items: stash them. */
  carryAbove: number
  /** Health at or below this is weak. */
  weakHealth: number
  /** Food at or below this is weak. */
  weakFood: number
  /** Night counts as weak. */
  night: boolean
  /** Armour points below this count as weak (0: never). */
  minArmour: number
  /** Right after a start-over settles, everything precious goes into the new chest, whatever the count. */
  afterStartOver: boolean
  /** Only when home is this close, blocks. */
  maxDistance: number
  /** Behaviour score while it stashes. */
  score: number
}

export const STASH_DEFAULTS: StashSettings = {
  enabled: true,
  kinds: ['gem', 'treasure', 'metal', 'ore', 'dust'],
  keep: [],
  carryAbove: 8,
  weakHealth: 10,
  weakFood: 6,
  night: true,
  minArmour: 1,
  afterStartOver: true,
  maxDistance: 160,
  score: 44
}

/** settings.stash with per-key fallback. */
export function stashSettings (raw: unknown): StashSettings {
  return toggleSettings('stash', raw, STASH_DEFAULTS)
}

const matches = (pattern: string, name: string): boolean =>
  pattern.startsWith('*') ? name.endsWith(pattern.slice(1)) : pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name

/** The precious items carried (name -> count): of the kinds in `kinds` by `kindOf`, less the `keep` names. Pure. */
export function preciousCarried (inv: Record<string, number>, kindOf: (name: string) => string | null, s: Pick<StashSettings, 'kinds' | 'keep'>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [name, n] of Object.entries(inv)) {
    if (n <= 0 || s.keep.some(p => matches(p, name))) continue
    const k = kindOf(name)
    if (k && s.kinds.includes(k)) out[name] = n
  }
  return out
}

export interface BodyFacts {
  health: number
  food: number
  night: boolean
  /** Armour points worn. */
  armour: number
}

/** What makes the bot weak right now ("health 6", "night"), empty when nothing does. Pure. */
export function weakReasons (b: BodyFacts, s: Pick<StashSettings, 'weakHealth' | 'weakFood' | 'night' | 'minArmour'>): string[] {
  const out: string[] = []
  if (b.health <= s.weakHealth) out.push(`health ${Math.round(b.health)}`)
  if (b.food <= s.weakFood) out.push(`food ${Math.round(b.food)}`)
  if (s.night && b.night) out.push('night')
  if (s.minArmour > 0 && b.armour < s.minArmour) out.push('no armour')
  return out
}

export interface StashFacts extends BodyFacts {
  /** Precious items carried (preciousCarried). */
  precious: Record<string, number>
  /** Home is set (in this dimension). */
  hasHome: boolean
  /** Flat distance to home, null without one. */
  homeDistance: number | null
  /** A start-over is under way (no home to stash at yet). */
  startingOver: boolean
  /** A start-over settled and its precious things are not in the new chest yet. */
  afterStartOver: boolean
}

export type StashDecision =
  | { do: 'stash', items: Record<string, number>, why: string }
  | { do: 'none', why: string }

/**
 * Whether to put the precious things it carries into a chest at home now: never while a start-over
 * is under way, without a home or further than maxDistance from it; right after a start-over
 * settles (afterStartOver) whatever the count; otherwise when weak (weakReasons) and carrying at
 * least carryAbove precious items. Pure.
 */
export function stashDecision (f: StashFacts, s: StashSettings): StashDecision {
  if (!s.enabled) return { do: 'none', why: 'stashing is off' }
  const total = Object.values(f.precious).reduce((a, b) => a + b, 0)
  if (!total) return { do: 'none', why: 'nothing precious carried' }
  if (f.startingOver) return { do: 'none', why: 'starting over: no home yet' }
  if (!f.hasHome || f.homeDistance === null) return { do: 'none', why: 'no home' }
  if (f.homeDistance > s.maxDistance) return { do: 'none', why: `home is ${Math.round(f.homeDistance)} blocks away (over ${s.maxDistance})` }
  if (s.afterStartOver && f.afterStartOver) return { do: 'stash', items: f.precious, why: `settled after starting over: ${total} precious items go in the new chest` }
  const weak = weakReasons(f, s)
  if (!weak.length) return { do: 'none', why: `${total} precious items, not weak` }
  if (total < s.carryAbove) return { do: 'none', why: `${total} precious items, under ${s.carryAbove}` }
  return { do: 'stash', items: f.precious, why: `${total} precious items and weak (${weak.join(', ')})` }
}
