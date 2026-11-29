// A brain decides what the bot does: chat commands (player assistant), an NPC loop, an
// LLM loop, reflexes. Several brains run at once; they compete for the body through
// action priorities (see PRIORITY in action.ts).
import type { GameClient } from './adapter.ts'
import type { Agent } from './agent.ts'
import type { BotDefinition } from './definition.ts'
import type { Scope } from './reload/scope.ts'

export interface BrainDef {
  name: string
  /**
   * Called once when the agent starts, and again on the new code after a code reload. Attach
   * listeners (agent.on(...)) and timers through `scope` (scope.on(agent, 'chat', fn)): a reload
   * disposes it after stop().
   */
  start? (agent: Agent, scope: Scope): void | Promise<void>
  /**
   * Called on every new session after spawn (and after a code reload while in the world). Attach
   * listeners and timers through `scope`, disposed when the session ends or the code is reloaded.
   * A returned cleanup function still works.
   */
  session? (agent: Agent, bot: GameClient, scope: Scope): void | (() => void)
  /** Called when the agent stops, and on the old code before a code reload. */
  stop? (agent: Agent): void | Promise<void>
  /** Extra fields for agent.observe() (like a skill's observe), e.g. the LLM brain's usage. */
  observe? (agent: Agent, bot: GameClient): Record<string, unknown>
  /**
   * Checks the brain's configuration in `settings` (the definition's settings with the profile's
   * on top) without starting it, and throws on a bad one. `run`, `actions` and `cli.ts check` call
   * it, so a stale profile fails the check instead of the bot's startup.
   */
  validate? (def: BotDefinition, settings: Record<string, unknown>): void
}

export function defineBrain (def: BrainDef): BrainDef {
  return def
}

/** Runs every brain's validate() over the settings; the first bad one throws, prefixed with `where`. */
export function validateBrains (def: BotDefinition, settings: Record<string, unknown>, where: string): void {
  for (const b of def.brains) {
    try { b.validate?.(def, settings) } catch (e) { throw new Error(`${where}: ${(e as Error).message}`, { cause: e }) }
  }
}
