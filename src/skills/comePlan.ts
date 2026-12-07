// Walking to a player who asked ("come", goto_player): what to do when a walk ends early, and what
// to tell the player when it gives up (pure, test/come-plan.test.ts).
//
// Seen live: Pax was told "come here" right as a reflex finished, the stop of the old path landed on
// the new one, and Pax replied with mineflayer's "Path was stopped before it could be completed!".
// A path stopped or a goal changed while `come` still holds the body is someone else's doing (a
// reflex's cleanup, the lock handover): walk again from wherever the bot is. A real failure (no
// path, stuck, too slow) gets another go only when the last one got it closer. The player always
// hears why in plain words, never the pathfinder's text.

/** What ended a walk. */
export type PathEnd = 'interrupted' | 'no_path' | 'stuck' | 'timeout' | 'sheltered' | 'other'

/** Reads a goto error: the pathfinder's names (GoalChanged, PathStopped, NoPath, Timeout) and goto's own. Pure. */
export function pathEndOf (e: unknown): PathEnd {
  const name = (e as Error)?.name ?? ''
  const msg = (e as Error)?.message ?? String(e ?? '')
  if (name === 'GoalChanged' || name === 'PathStopped' || /stopped before it could be completed|goal was changed/i.test(msg)) return 'interrupted'
  if (/sheltered in a sealed pit/i.test(msg)) return 'sheltered'
  if (name === 'NoPath' || /no path/i.test(msg)) return 'no_path'
  if (name === 'NoProgress' || /no closer to the goal|stuck|ended short/i.test(msg)) return 'stuck'
  if (name === 'Timeout' || name === 'GotoTimeoutError' || /too long/i.test(msg)) return 'timeout'
  return 'other'
}

export interface ComeLimits {
  /** Walks cut short by someone else before it gives up (something keeps steering the pathfinder). */
  maxInterruptions: number
  /** Real failures (no path, stuck, too slow) it tries again after, each only when the last walk got it closer. */
  maxRetries: number
  /** Blocks closer the last walk must have got it for a retry after a real failure. */
  closer: number
  /** Pause before walking again, ms. */
  pauseMs: number
}

export const COME_LIMITS: ComeLimits = { maxInterruptions: 8, maxRetries: 2, closer: 2, pauseMs: 300 }

export interface ComeState {
  end: PathEnd
  /** Interrupted walks so far, this one included. */
  interruptions: number
  /** Real failures so far, this one included. */
  failures: number
  /** Distance to the player when this walk started and now. */
  distBefore: number
  distNow: number
}

/** Walk again or give up after a walk that ended early. Pure. */
export function comeStep (s: ComeState, o: ComeLimits = COME_LIMITS): 'retry' | 'give_up' {
  if (s.end === 'interrupted') return s.interruptions <= o.maxInterruptions ? 'retry' : 'give_up'
  if (s.end === 'sheltered' || s.end === 'other') return 'give_up'
  return s.failures <= o.maxRetries && s.distBefore - s.distNow >= o.closer ? 'retry' : 'give_up'
}

export interface CantReach {
  end: PathEnd
  /** "you" or the player's name. */
  who: string
  /** The player's height above the bot, blocks (negative: below). */
  dy: number
  /** Distance to the player, blocks. */
  dist: number
  /** Solid on every side at feet and head with a block overhead. */
  walledIn?: boolean
  /** Feet or head in water. */
  inWater?: boolean
  /** It may dig (to get out of a cell). */
  canDig?: boolean
}

/** Why it can't get to the player, in plain words (starts with "can't" so the chat shows it as is). Pure. */
export function cantReachText (s: CantReach): string {
  const lead = `can't reach ${s.who}`
  const off = `, about ${Math.max(1, Math.round(s.dist))} blocks off`
  const youre = s.who === 'you' ? "you're" : `${s.who} is`
  if (s.end === 'sheltered') return `${lead}: I'm sealed in for the night, I'll come in the morning`
  if (s.end === 'interrupted') return `${lead}: something keeps pulling me off the path (a fight or getting air)${off}`
  if (s.walledIn) return s.canDig === false ? `${lead}: I'm walled in and not allowed to dig out` : `${lead}: I'm walled in and couldn't dig my way out`
  if (s.inWater && (s.end === 'no_path' || s.end === 'stuck')) return `${lead}: I can't get out of the water towards ${s.who === 'you' ? 'you' : 'them'}${off}`
  if (s.end === 'no_path' || s.end === 'stuck') {
    if (s.dy >= 3) return `${lead}: ${youre} up on a ledge I can't climb${off}`
    if (s.dy <= -3) return `${lead}: ${youre} down where I can't get without a bad fall${off}`
    return s.end === 'stuck' ? `${lead}: I got stuck on the way${off}` : `${lead}: I can't find a way from here${off}`
  }
  if (s.end === 'timeout') return `${lead}: it's taking too long to find a way${off}`
  return `${lead} right now${off}`
}
