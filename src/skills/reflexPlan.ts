// Reflex arbitration (pure, unit-tested). Every reflex runs at the same priority, and an equal
// priority replaces the running action, so without a referee the reflexes took the body from each
// other every 0.2 to 2 s (seen live: underground with skeletons and a spider, ranged_defense ->
// climb_out -> defend -> ranged_defense ... and the bot died without finishing any of them). The
// reflexes brain asks `mayReplace` before starting one while another reflex holds the body:
//   - a reflex that just started keeps the body for HOLD_MS (1.5 s) unless health dropped sharply
//   - getting away (climb_out, retreat) is not interrupted by a fight unless a melee mob is
//     adjacent, and not by ranged_defense at all
//   - ranged_defense is not interrupted by defend for a mob more than 3 blocks away
//   - water_bucket (a lethal fall or fire) always goes first, even during the hold
//   - air (drowning) goes first too, and nothing but water_bucket takes the body from it until
//     it has its air back: Pax drowned while the eat reflex and prepare_trip took turns
//   - bunker and the PvP actions follow the same hold as the rest
//   - creeper (the creeper watch): an urgent one (a lit fuse in blast range, or a creeper inside
//     the 3 blocks that start its fuse) takes the body from anything but water_bucket, even during
//     the hold and from climb_out or retreat (so does defend when the watch starts it to hit a
//     creeper inside 3.5 blocks; Pax was blown up climbing out of a cave); while it
//     runs, only water_bucket and air take the body back
//   - leave_hazard (stuck in powder snow, fire, a cobweb for over a second) is urgent the same way:
//     Pax froze to death in powder snow while defend tried to pillar out of it
// Nothing here is about which reflex to pick; the brain still decides that.

/** Reflex actions the arbiter referees (others, e.g. a player's command, are not its business). */
export const REFEREED = new Set(['climb_out', 'retreat', 'ranged_defense', 'defend', 'bunker', 'eat', 'pvp_engage', 'defend_player', 'water_bucket', 'air', 'creeper', 'leave_hazard'])

/** A reflex keeps the body at least this long once started. */
export const HOLD_MS = 1500
/** ...unless health dropped by this much since it started. */
export const SHARP_DROP = 4

const ESCAPES = new Set(['climb_out', 'retreat'])

export interface ArbiterState {
  /** The running action (null: idle) and whether a reflex started it. */
  current: string | null
  currentIsReflex: boolean
  /** ms since that reflex started. */
  sinceStartMs: number
  /** Health lost since it started. */
  healthDrop: number
  /** The reflex that wants the body. */
  next: string
  /** Distance to the nearest melee hostile (Infinity: none). */
  meleeDist: number
  /** The creeper watch's urgent case (creeperPlan.creeperWatch). */
  urgent?: boolean
}

/** May `next` take the body from the running reflex? Null: yes; otherwise why not. */
export function mayReplace (s: ArbiterState): string | null {
  if (!s.current || !s.currentIsReflex || !REFEREED.has(s.current)) return null
  if (s.current === s.next) return 'already running'
  if (s.next === 'water_bucket' || s.next === 'air') return null // a lethal fall, fire or drowning: always
  if ((s.next === 'creeper' || s.next === 'defend' || s.next === 'leave_hazard') && s.urgent) return s.current === 'water_bucket' ? 'water_bucket first' : null
  if (s.current === 'air') return 'air: getting air first'
  if (s.current === 'creeper') return 'creeper: clear of the blast first'
  const sharp = s.healthDrop >= SHARP_DROP
  if (s.sinceStartMs < HOLD_MS && !sharp) return `${s.current} just started`
  if (ESCAPES.has(s.current)) {
    if (s.next === 'ranged_defense') return `${s.current} gets away from archers too`
    if ((s.next === 'defend' || s.next === 'pvp_engage') && s.meleeDist > 2) return `${s.current}: nothing adjacent`
  }
  if (s.current === 'ranged_defense' && s.next === 'defend' && s.meleeDist > 3) return 'ranged_defense: no melee mob within 3'
  return null
}

// ---- fight or get away is the safety planner's call (safetyPlan.ts) ----
// The combat reflexes (defend for a mob within reach, ranged_defense for a shooter taking aim)
// used to start whatever the planner picked. Live (2026-11-30, 7 deaths in 30 min): respawned at
// night with bare hands, the planner picked shelter or go_home, stay_safe walked off to dig in,
// then a skeleton took aim (ranged_defense, which never shelters or goes home) or a zombie came
// within 4 (defend), and the bot stood and fought what it had just chosen to get away from.

/** Planner options that get the bot away from the mobs (escape.ts and stay_safe run them). */
const AWAY_OPTIONS = new Set(['flee', 'shelter', 'go_home'])
/** Actions that are already getting the bot away or closed in: left to finish. */
const AWAY_ACTIONS = new Set(['retreat', 'shelter', 'go_home', 'flee', 'bunker', 'pillar', 'climb_out', 'sleep'])

export interface CombatReflexState {
  /** The combat reflex that wants to start. */
  next: 'defend' | 'ranged_defense'
  /** The safety planner's pick now. */
  plan: string
  /** The running action is the planner's own pick and the planner still picks it (with its stick). */
  planRunning: boolean
  /** The running action (null: idle). */
  current: string | null
}

/**
 * May a combat reflex start, given the safety planner's pick? `start`: yes. `leave`: no, the
 * running action already does what the planner wants. `follow`: no, start the planner's pick
 * instead (escape route or cover).
 */
export function combatReflexStep (s: CombatReflexState): { do: 'start' | 'leave' | 'follow', why: string } {
  if (s.planRunning) return { do: 'leave', why: `${s.current} is the safety planner's pick` }
  const away = AWAY_OPTIONS.has(s.plan)
  if (away || (s.plan === 'cover' && s.next === 'defend')) {
    if (s.current && (AWAY_ACTIONS.has(s.current) || (s.plan === 'cover' && s.current === 'ranged_defense'))) return { do: 'leave', why: `the planner says ${s.plan} and ${s.current} runs` }
    return { do: 'follow', why: `the planner says ${s.plan}, not ${s.next}` }
  }
  return { do: 'start', why: `the planner says ${s.plan}` }
}
