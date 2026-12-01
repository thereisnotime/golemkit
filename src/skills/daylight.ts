// Night and a stopped clock, for the Minecraft gates that wait for the day. On a server with the
// daylight cycle off (gamerule doDaylightCycle false) the night never ends, so a gate that waits
// for the morning waits forever: those gates ask nightThatEnds instead of the bare time of day.
// The danger of the dark is the safety planner's (safetyPlan, which scores the light where it
// stands at a frozen night), not theirs.
import type { Bot } from 'mineflayer'
import { timeFrozen, type ClockAgent } from '../core/index.ts'

/** Night by the time of day (beds work), thunder aside. */
export function nightByClock (bot: Bot): boolean {
  const t = bot.time?.timeOfDay ?? 0
  return t >= 12_542 && t <= 23_459
}

/** The day/night cycle is stopped: Minecraft says so (doDaylightCycle false), or the agent's sampled clock stands still (core/clock.ts). */
export function clockStopped (bot: Bot, agent?: ClockAgent | null): boolean {
  if ((bot.time as { doDaylightCycle?: boolean | null } | undefined)?.doDaylightCycle === false) return true
  return agent ? timeFrozen(agent) : false
}

/** Night, and one that ends: false at a night with the clock stopped, where waiting for the day waits forever. */
export function nightThatEnds (bot: Bot, agent?: ClockAgent | null): boolean {
  return nightByClock(bot) && !clockStopped(bot, agent)
}
