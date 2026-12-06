// The one place movement keys are pressed outside the pathfinder: `drive(bot, keys)` and
// `halt(bot)`. Every executor that steers with control states (fight, pvp, dodge, creeper,
// escape, air, projects, woodcutting, movement, the fun and scene actions, humanize) goes through
// here, and `just check` fails on a direct bot.setControlState / clearControlStates elsewhere
// (src/core/lint.ts steerLintSource, scripts/steer-lint.ts).
//
// While any of forward/back/left/right/sprint/jump is held through drive(), the step guard
// (stepGuard.ts) runs every physics tick on the direction those keys move the bot (or, holding only
// jump or sprint, the direction it is already moving): a step into lava, fire, magma, powder
// snow, a cobweb, under a drop onto lava or past the health margin, or within a block of lava is
// turned into the closest safe direction within 90 degrees (`redirect`, default on) by pressing
// other keys, without turning the head, or stopped: the direction keys and jump are let go and the
// opposite key brakes while it still moves that way. The keys asked for come back as soon as the
// way is safe again. A key someone else changed (the pathfinder, holdStill) ends the guarded
// steer: it never presses keys it did not press last.
//
// Why: production Pax walked through a lava stream fighting a zombie during defend and burned
// (06 Dec 2026, 557 66 3). The executors steered with setControlState and looked at most at the
// cell straight ahead.
import type { Bot } from 'mineflayer'
import { clientScope } from '../core/index.ts'
import { stepGuard, saferDirection, keysDirection, directionKeys, type BlockRead, type V2 } from './stepGuard.ts'
import { wearOf } from './hazard.ts'

export type MoveKey = 'forward' | 'back' | 'left' | 'right' | 'sprint' | 'jump' | 'sneak'
export type Keys = Partial<Record<MoveKey, boolean>>

export interface DriveOptions {
  /** Turn to the closest safe direction (within 90 degrees) instead of stopping. Default true. */
  redirect?: boolean
  /** Longest fall allowed, blocks (default: what the health margin allows). */
  maxFall?: number
  /** No guard: the moves were planned around hazards already (localMove). Say why. */
  unguarded?: string
}

const KEYS: readonly MoveKey[] = ['forward', 'back', 'left', 'right', 'sprint', 'jump', 'sneak']
const DIRS = ['forward', 'back', 'left', 'right'] as const
const GUARDED: readonly MoveKey[] = ['forward', 'back', 'left', 'right', 'sprint', 'jump']

interface State {
  /** What the callers asked for. */
  want: Record<MoveKey, boolean>
  /** What drive() pressed last (to notice someone else changing a key). */
  applied: Record<MoveKey, boolean>
  opts: DriveOptions
  /** Why the last guarded tick changed the keys, null when it let them through. */
  denied: string | null
  installed: boolean
}

const states = new WeakMap<Bot, State>()
const none = (): Record<MoveKey, boolean> => ({ forward: false, back: false, left: false, right: false, sprint: false, jump: false, sneak: false })

function stateOf (bot: Bot): State {
  let s = states.get(bot)
  if (!s) { s = { want: none(), applied: none(), opts: {}, denied: null, installed: false }; states.set(bot, s) }
  return s
}

/** Reads blocks for the guard; one Vec3 reused. */
export function blockReader (bot: Bot): BlockRead {
  const p = bot.entity.position.clone()
  return (x, y, z) => {
    const b = bot.blockAt(p.set(x, y, z))
    return b ? { name: b.name, solid: b.boundingBox === 'block' } : null
  }
}

/** The keys to press for what was asked, after the guard. Pure apart from reading the world. */
function guarded (bot: Bot, s: State): Record<MoveKey, boolean> {
  const want = s.want
  s.denied = null
  if (s.opts.unguarded || !bot.entity || !GUARDED.some(k => want[k])) return { ...want }
  const yaw = bot.entity.yaw
  let dir: V2 = keysDirection(want, yaw)
  if (!dir.x && !dir.z) {
    const v = bot.entity.velocity
    if (Math.hypot(v.x, v.z) < 0.05) return { ...want }
    dir = { x: v.x, z: v.z }
  }
  const g = {
    pos: bot.entity.position,
    dir,
    read: blockReader(bot),
    health: bot.health ?? 20,
    wear: wearOf(bot),
    reach: want.sprint || want.jump ? 2 : 1,
    ...(s.opts.maxFall !== undefined ? { maxFall: s.opts.maxFall } : {})
  }
  const v = stepGuard(g)
  if (v.allow) return { ...want }
  const out = { ...want }
  const safer = s.opts.redirect === false ? null : saferDirection(g)
  if (safer) {
    const k = directionKeys(safer, yaw)
    for (const d of DIRS) out[d] = k[d]
    out.sprint = want.sprint && k.forward
    s.denied = `${v.why}: turned aside`
    return out
  }
  for (const d of DIRS) out[d] = false
  out.sprint = false
  out.jump = false
  // brake: the opposite key while it still moves towards the hazard
  const vel = bot.entity.velocity
  if (vel.x * dir.x + vel.z * dir.z > 0.08) {
    const k = directionKeys({ x: -dir.x, z: -dir.z }, yaw)
    if (stepGuard({ ...g, dir: { x: -dir.x, z: -dir.z }, reach: 1 }).allow) for (const d of DIRS) out[d] = k[d]
  }
  s.denied = `${v.why}: stopped`
  return out
}

function apply (bot: Bot, s: State, keys: Record<MoveKey, boolean>): void {
  for (const k of KEYS) {
    if (s.applied[k] === keys[k] && !!(bot as any).controlState?.[k] === keys[k]) continue
    bot.setControlState(k, keys[k]) // steer-ok: the choke point
    s.applied[k] = keys[k]
  }
}

function install (bot: Bot, s: State): void {
  if (s.installed) return
  s.installed = true
  const scope = clientScope(bot)
  scope.add(() => { s.installed = false })
  scope.on(bot, 'physicsTick', () => {
    try {
      if (!GUARDED.some(k => s.want[k])) return
      // someone else changed a key we pressed (the pathfinder took over, holdStill): forget ours
      const cs = (bot as any).controlState as Record<string, boolean> | undefined
      if (cs && KEYS.some(k => !!cs[k] !== s.applied[k])) { s.want = none(); s.applied = none(); s.denied = null; return }
      apply(bot, s, guarded(bot, s))
    } catch {}
  })
}

/**
 * Press or release movement keys (only the ones named change). Guarded every tick while a
 * movement key is held; the options hold until the next drive() call (none: guarded, redirecting).
 */
export function drive (bot: Bot, keys: Keys, opts?: DriveOptions): void {
  const s = stateOf(bot)
  s.opts = opts ?? {}
  // keys pressed by someone else since: start from what is really held
  const cs = (bot as any).controlState as Record<string, boolean> | undefined
  if (cs) for (const k of KEYS) if (!!cs[k] !== s.applied[k]) { s.want[k] = !!cs[k]; s.applied[k] = !!cs[k] }
  for (const k of KEYS) if (keys[k] !== undefined) s.want[k] = !!keys[k]
  if (GUARDED.some(k => s.want[k])) install(bot, s)
  apply(bot, s, guarded(bot, s))
}

/** Let go of every movement key (and sneak). */
export function halt (bot: Bot): void {
  const s = stateOf(bot)
  s.want = none()
  s.opts = {}
  s.denied = null
  for (const k of KEYS) { try { bot.setControlState(k, false) } catch {} ; s.applied[k] = false } // steer-ok: the choke point
}

/** What drive() was asked to hold for a key (before the guard). */
export function wants (bot: Bot, key: MoveKey): boolean {
  return states.get(bot)?.want[key] ?? false
}

/** Why the guard changed the keys on its last look, or null. */
export function guardDenied (bot: Bot): string | null {
  return states.get(bot)?.denied ?? null
}
