// Mineflayer glue for hazard blocks (hazardPlan.ts): what the bot wears, the blocks around a
// position, the pathfinder step cost (adapter.ts adds it to every Movements), and the
// `leave_hazard` action the reflexes run when the bot is stuck in powder snow or another hazard.
import type { Bot } from 'mineflayer'
import { defineAction, noParams, ok, fail, goals, gotoTimed, checkAborted } from '../core/index.ts'
import { hazardStepCost, hazardExit, inHazard, pillarRefusal, type Wear } from './hazardPlan.ts'

export function wearOf (bot: Bot): Wear {
  const effects = (bot.entity as any)?.effects as Record<string, { id?: number }> | undefined
  const fireRes = (bot.registry as any)?.effectsByName?.FireResistance?.id ?? (bot.registry as any)?.effectsByName?.fire_resistance?.id
  return {
    leatherBoots: bot.inventory?.slots?.[8]?.name === 'leather_boots',
    fireResistance: fireRes !== undefined && !!effects && Object.values(effects).some(e => e?.id === fireRes)
  }
}

const name = (bot: Bot, p: any): string | null => bot.blockAt(p)?.name ?? null

/** Block names at the feet, the head and under the feet of the bot (or of `pos`). */
export function cellsAt (bot: Bot, pos?: { floored: () => any }): { feet: string | null, head: string | null, below: string | null } {
  const p = (pos ?? bot.entity.position).floored()
  return { feet: name(bot, p), head: name(bot, p.offset(0, 1, 0)), below: name(bot, p.offset(0, -1, 0)) }
}

/** Pathfinder exclusionAreasStep: HAZARD_STEP_COST for a node in, under or over a hazard. */
export function hazardStepExclusion (bot: Bot): (block: { name?: string, position: any }) => number {
  return (block) => {
    if (!block?.position) return 0
    try {
      const p = block.position
      const below = bot.blockAt(p.offset(0, -1, 0))?.name ?? null
      const head = bot.blockAt(p.offset(0, 1, 0))?.name ?? null
      return hazardStepCost({ feet: block.name ?? null, head, below }, wearOf(bot))
    } catch { return 0 }
  }
}

/** Why the bot must not pillar or dig in where it stands, or null. */
export function pillarRefusalHere (bot: Bot): string | null {
  return pillarRefusal(cellsAt(bot), wearOf(bot))
}

/** The hazard the bot is stuck in (feet or head), or null. */
export function stuckIn (bot: Bot): string | null {
  return inHazard(cellsAt(bot), wearOf(bot))
}

export const leaveHazard = defineAction({
  name: 'leave_hazard',
  capabilities: ['move'],
  description: 'Get out of powder snow, fire, a cobweb or another hazard block the bot is standing in, to the nearest safe spot (used by reflexes).',
  params: noParams,
  internal: true,
  async run ({ bot, signal }) {
    const what = stuckIn(bot)
    if (!what) return ok('not in a hazard')
    const me = bot.entity.position.floored()
    const exit = hazardExit((dx, dy, dz) => {
      const b = bot.blockAt(me.offset(dx, dy, dz))
      return b ? { name: b.name, solid: b.boundingBox === 'block' } : null
    }, wearOf(bot))
    if (!exit) return fail(`stuck in ${what}: no safe spot within 4 blocks`)
    try {
      await gotoTimed(bot, new goals.GoalBlock(me.x + exit.dx, me.y + exit.dy, me.z + exit.dz), signal, 6000)
    } catch (e) { checkAborted(signal); return fail(`stuck in ${what}: ${(e as Error).message}`) }
    const still = stuckIn(bot)
    return still ? fail(`still in ${still}`) : ok(`got out of ${what}`)
  }
})

