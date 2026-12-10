// The pathfinder's health-based drop limit and fall cost, and the inferred spawn-protection
// square (descendPlan.ts). Getting down from a perch itself is the local planner's (localMove.ts,
// get_down in survival.ts).
import type { Bot } from 'mineflayer'
import type { Agent, Scope } from '../core/index.ts'
import { descendSettings, dropPolicy, fallDamage, spawnSquare, inSquare, SAFE_FALL, FALL_DAMAGE_COST, type Square } from './descendPlan.ts'
import { SPAWN_PROTECTION } from './stationPlan.ts'

/** settings.world.spawnProtection, default 16 (as crafting.spawnProtectionOf; not imported, crafting pulls in navigation and survival). */
function spawnProtectionOf (agent: Agent | undefined): number {
  const v = Number((agent?.settings as { world?: { spawnProtection?: unknown } } | undefined)?.world?.spawnProtection)
  return Number.isFinite(v) && v >= 0 ? v : SPAWN_PROTECTION
}

const WATERY = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/

/** The inferred spawn-protection square (descendPlan.spawnSquare), from the recorded zones, world spawn and world.spawnProtection. */
export function spawnSquareOf (bot: Bot, agent: Agent): Square | null {
  const spawn = (bot as { spawnPoint?: { x: number, z: number } }).spawnPoint
  return spawnSquare(agent.protectedAreas?.zones ?? [], spawn, spawnProtectionOf(agent), 4, agent.protectedAreas?.allowed ?? [])
}


/**
 * Per session: the pathfinder's maxDropDown follows health (descendPlan.dynamicMaxDropDown, the
 * descend.* settings), drops that hurt cost FALL_DAMAGE_COST per point, and the inferred spawn
 * square (descendPlan.spawnSquare) is no-break for pathing. Undone when the scope is disposed.
 */
export function installDescend (agent: Agent, bot: Bot, scope: Scope): void {
  let square: Square | null = null
  // per point of fall damage, so a hurting drop is a last resort and not a shortcut (dropPolicy)
  let damageCost = FALL_DAMAGE_COST
  const noBreakSquare = (block: { position?: { x: number, z: number } }) => block?.position && inSquare(block.position, square) ? Infinity : 0
  let on: any = null
  let wrapped: { down?: unknown, drop?: unknown } = {}
  const addFallCost = (node: { y: number }, neighbors: { x: number, y: number, z: number, cost: number }[], from: number) => {
    for (let i = from; i < neighbors.length; i++) {
      const n = neighbors[i]!
      const fall = node.y - n.y
      if (fall <= SAFE_FALL) continue
      const landed = bot.entity ? bot.blockAt(bot.entity.position.floored().set(n.x, n.y, n.z)) : null
      if (landed && WATERY.test(landed.name)) continue
      n.cost += fallDamage(fall) * damageCost
    }
  }
  const apply = () => {
    try { square = spawnSquareOf(bot, agent) } catch { square = null }
    const m = (bot.pathfinder as unknown as { movements?: any } | undefined)?.movements
    if (!m) return
    if (on !== m) {
      on = m
      if (Array.isArray(m.exclusionAreasBreak)) m.exclusionAreasBreak.push(noBreakSquare)
      const proto = Object.getPrototypeOf(m)
      const drop = function (this: any, node: any, dir: any, neighbors: any[]) { const k = neighbors.length; proto.getMoveDropDown.call(this, node, dir, neighbors); addFallCost(node, neighbors, k) }
      const down = function (this: any, node: any, neighbors: any[]) { const k = neighbors.length; proto.getMoveDown.call(this, node, neighbors); addFallCost(node, neighbors, k) }
      if (typeof proto.getMoveDropDown === 'function') m.getMoveDropDown = drop
      if (typeof proto.getMoveDown === 'function') m.getMoveDown = down
      wrapped = { drop, down }
    }
    const s = descendSettings((agent.settings as { descend?: unknown } | undefined)?.descend)
    const was = m.maxDropDown
    const p = dropPolicy(bot.health ?? 20, bot.food ?? 20, s)
    m.maxDropDown = p.maxDropDown
    damageCost = p.damageCost
    // a path is planned with the drops allowed when it started: after a hurting fall (or hunger)
    // lowers the limit, plan the rest again so the drops still ahead keep to it
    if (typeof was === 'number' && p.maxDropDown < was && bot.entity?.onGround && bot.pathfinder?.isMoving?.()) {
      try { bot.pathfinder.setMovements(m) } catch {}
    }
  }
  apply()
  scope.on(bot, 'health', apply)
  scope.on(bot, 'spawn', apply)
  scope.on(agent, 'settingsChanged', apply)
  scope.on(agent, 'protectedArea', apply)
  scope.on(agent, 'allowedArea', apply)
  scope.add(() => {
    const m = on
    if (!m) return
    if (Array.isArray(m.exclusionAreasBreak)) m.exclusionAreasBreak = m.exclusionAreasBreak.filter((f: unknown) => f !== noBreakSquare)
    if (m.getMoveDropDown === wrapped.drop) delete m.getMoveDropDown
    if (m.getMoveDown === wrapped.down) delete m.getMoveDown
    m.maxDropDown = SAFE_FALL + 1
  })
}
