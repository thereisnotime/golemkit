// Getting down from a height like a player (descendPlan.ts decides): the get_down action, the
// pathfinder's health-based drop limit and fall cost, the inferred spawn-protection square, and
// travelOrGetDown, which goto, go_home and recover_drops walk with.
import type { Bot } from 'mineflayer'
import type { Vec3 } from 'vec3'
import type { ActionContext, ActionResult, Agent, Scope } from '../core/index.ts'
import type { TravelOptions } from '../adapters/minecraft-java/helpers.ts'
import { defineAction, noParams, ok, fail, fmtPos, sleep, checkAborted, travel, TravelUndergroundError, TripTurnBackError } from '../core/index.ts'
import { planDescent, elevated, descendSettings, dynamicMaxDropDown, fallDamage, spawnSquare, inSquare, SAFE_FALL, type DCell, type DescendView, type Square } from './descendPlan.ts'
import { hazardOf } from './hazardPlan.ts'
import { wearOf } from './hazard.ts'
import { digBlock, DigRefusedError } from './world.ts'
import { inSpawnProtection, SPAWN_PROTECTION } from './stationPlan.ts'

/** settings.world.spawnProtection, default 16 (as crafting.spawnProtectionOf; not imported, crafting pulls in navigation and survival). */
function spawnProtectionOf (agent: Agent | undefined): number {
  const v = Number((agent?.settings as { world?: { spawnProtection?: unknown } } | undefined)?.world?.spawnProtection)
  return Number.isFinite(v) && v >= 0 ? v : SPAWN_PROTECTION
}

const WATERY = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/

/** What a block is for the descent plan. */
function cellOf (bot: Bot, p: Vec3, wear: ReturnType<typeof wearOf>): DCell {
  const b = bot.blockAt(p)
  if (!b) return { kind: 'unknown' }
  const name = b.name
  if (name === 'lava') return { kind: 'lava', name }
  if (WATERY.test(name) || (b.getProperties?.() as { waterlogged?: unknown } | undefined)?.waterlogged === true) return { kind: 'water', name }
  if (hazardOf(name, wear) || name === 'pointed_dripstone') return { kind: 'hazard', name }
  if (name.endsWith('_leaves')) return { kind: 'leaves', name }
  if (b.boundingBox === 'block' && /(_log|_wood|_stem|_hyphae)$/.test(name)) return { kind: 'log', name }
  return b.boundingBox === 'block' ? { kind: 'solid', name } : { kind: 'air', name }
}

/** The inferred spawn-protection square (descendPlan.spawnSquare), from the recorded zones, world spawn and world.spawnProtection. */
export function spawnSquareOf (bot: Bot, agent: Agent): Square | null {
  const spawn = (bot as { spawnPoint?: { x: number, z: number } }).spawnPoint
  return spawnSquare(agent.protectedAreas?.zones ?? [], spawn, spawnProtectionOf(agent))
}

/** The descent view around the bot's feet. `refused` holds positions whose dig the server refused this run. */
export function descendView (bot: Bot, agent: Agent, refused: ReadonlySet<string> = new Set()): DescendView {
  const feet = bot.entity.position.floored()
  const wear = wearOf(bot)
  const s = descendSettings((agent.settings as { descend?: unknown } | undefined)?.descend)
  const square = spawnSquareOf(bot, agent)
  const cache = new Map<string, DCell>()
  return {
    at: (dx, dy, dz) => {
      const k = `${dx},${dy},${dz}`
      let c = cache.get(k)
      if (!c) { c = cellOf(bot, feet.offset(dx, dy, dz), wear); cache.set(k, c) }
      return c
    },
    health: bot.health ?? 20,
    margin: s.healthMargin,
    canDig: !!agent.canDig,
    noBreak: (dx, dy, dz) => {
      const p = feet.offset(dx, dy, dz)
      return refused.has(`${p.x},${p.y},${p.z}`) || inSquare(p, square) || !!agent.protectedAreas?.isProtected(p)
    },
    radius: s.radius
  }
}

/** Up a tree or on a perch it can't simply walk down from (descendPlan.elevated); false without a world. */
export function isElevated (bot: Bot, agent: Agent): boolean {
  try { return !!bot.entity && elevated(descendView(bot, agent)) } catch { return false }
}

const center = (bot: Bot, feet: Vec3, r: { dx: number, dy: number, dz: number }): Vec3 => feet.offset(r.dx + 0.5, r.dy, r.dz + 0.5)

/** Walks straight at a cell centre with the controls (a step up jumps). True when it got there. */
async function stepTo (bot: Bot, target: Vec3, signal: AbortSignal, jump: boolean, ms = 1500): Promise<boolean> {
  await bot.lookAt(target.offset(0, 1.6, 0), true)
  bot.setControlState('sprint', false)
  bot.setControlState('forward', true)
  if (jump) bot.setControlState('jump', true)
  const until = Date.now() + ms
  try {
    while (Date.now() < until) {
      checkAborted(signal)
      const p = bot.entity.position
      if (Math.hypot(p.x - target.x, p.z - target.z) < 0.3 && p.y >= target.y - 0.5) return true
      await bot.lookAt(target.offset(0, 1.6, 0), true)
      await sleep(50, signal)
    }
    return false
  } finally {
    bot.setControlState('forward', false)
    bot.setControlState('jump', false)
  }
}

/** Walks off the edge into the cell `edge` and waits to land. True when it came down. */
async function stepOff (bot: Bot, edge: Vec3, signal: AbortSignal): Promise<boolean> {
  const startY = bot.entity.position.y
  await bot.lookAt(edge.offset(0, 1.6, 0), true)
  bot.setControlState('sprint', false)
  bot.setControlState('forward', true)
  try {
    const until = Date.now() + 2000
    while (Date.now() < until) {
      checkAborted(signal)
      const p = bot.entity.position
      // on to the middle of the edge cell: the body is 0.6 wide and still stands on the last block until then
      if (Math.hypot(p.x - edge.x, p.z - edge.z) < 0.25 || p.y < startY - 0.6) break
      await sleep(50, signal)
    }
  } finally {
    bot.setControlState('forward', false)
  }
  const until = Date.now() + 5000
  await sleep(150, signal)
  while (Date.now() < until && !bot.entity.onGround && !(bot.entity as { isInWater?: boolean }).isInWater) await sleep(50, signal)
  return bot.entity.position.y < startY - 0.6
}

/**
 * Gets down from a tree top or a perch (descendPlan.planDescent), a round at a time: walk to the
 * edge with the controls and drop off, or dig the leaf or log underfoot and fall. A refused dig
 * is remembered (and recorded as protected, at once inside spawn protection) and the next round
 * plans round it.
 */
/** What getDown needs of an action context. */
export type DescendCtx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log'>

export async function getDown (ctx: DescendCtx, rounds = 10): Promise<ActionResult> {
  const { bot, agent, signal, log } = ctx
  const start = bot.entity.position.clone()
  const refused = new Set<string>()
  let fails = 0
  try { bot.pathfinder?.setGoal(null) } catch {}
  for (let round = 0; round < rounds; round++) {
    checkAborted(signal)
    const feet = bot.entity.position.floored()
    const step = planDescent(descendView(bot, agent, refused))
    const fell = Math.round(start.y - bot.entity.position.y)
    if (step.act === 'done') return round === 0 ? ok(`already on the ground at ${fmtPos(feet)}`) : ok(`got down ${fell} blocks to ${fmtPos(bot.entity.position)}`)
    if (step.act === 'none') return fail(`${step.why}, at ${fmtPos(feet)}${round ? ` (got down ${fell} blocks)` : ''}`)
    if (step.act === 'dig') {
      const b = bot.blockAt(feet.offset(step.at.dx, step.at.dy, step.at.dz))
      if (!b) { if (++fails > 3) return fail(`can't see the block under me at ${fmtPos(feet)}`); continue }
      log.info(`get_down: digging the ${b.name} under me at ${fmtPos(b.position)}, then a ${step.fall} block fall`)
      const tool = (bot.pathfinder as { bestHarvestTool?: (b: unknown) => unknown } | undefined)?.bestHarvestTool?.(b)
      if (tool) await bot.equip(tool as never, 'hand').catch(() => {})
      try {
        await digBlock(bot, b, signal)
      } catch (e) {
        checkAborted(signal)
        refused.add(`${b.position.x},${b.position.y},${b.position.z}`)
        if (e instanceof DigRefusedError) {
          const spawn = (bot as { spawnPoint?: { x: number, z: number } }).spawnPoint
          agent.markProtected(b.position, { confirmed: inSpawnProtection(b.position, spawn, spawnProtectionOf(agent)) })
        }
        if (++fails > 4) return fail(`couldn't dig down at ${fmtPos(b.position)}: ${(e as Error).message}`)
        continue
      }
      await sleep(250, signal)
      const until = Date.now() + 3000
      while (Date.now() < until && !bot.entity.onGround) await sleep(50, signal)
      continue
    }
    log.info(`get_down: ${step.path.length} steps to the edge, then a ${step.fall} block fall${step.water ? ' into water' : ''} (${step.damage} damage) to ${fmtPos(feet.offset(step.landing.dx, step.landing.dy, step.landing.dz))}`)
    let walked = true
    for (const n of step.path) {
      const prevY = Math.floor(bot.entity.position.y)
      if (!await stepTo(bot, center(bot, feet, n), signal, feet.y + n.dy > prevY)) { walked = false; break }
    }
    if (!walked || !await stepOff(bot, center(bot, feet, step.edge), signal)) {
      if (++fails > 3) return fail(`couldn't walk off the edge at ${fmtPos(bot.entity.position)}`)
    }
  }
  return isElevated(bot, agent)
    ? fail(`still up at ${fmtPos(bot.entity.position)} after ${rounds} tries`)
    : ok(`got down ${Math.round(start.y - bot.entity.position.y)} blocks to ${fmtPos(bot.entity.position)}`)
}

export const getDownAction = defineAction({
  name: 'get_down',
  capabilities: ['move'],
  description: 'Get down from a tree top, a pillar or another perch like a player: walk to the edge and drop onto ground or into water ' +
    '(only falls that leave descend.healthMargin health, never onto lava, powder snow or cactus), or break the leaves or log underfoot ' +
    '(not in protected areas or spawn protection). goto, go_home and the stuck watchdog use it on their own.',
  params: noParams,
  async run (ctx) {
    return await getDown(ctx)
  }
})

/** A travel failure worth getting down for: not an abort, a turn-back or the underground case (those have their own handling). */
function stuckFailure (e: unknown): boolean {
  return !(e instanceof TripTurnBackError) && !(e instanceof TravelUndergroundError)
}

/**
 * travel, and when it fails ("stuck at ...", "couldn't reach the exact spot") while the bot is up
 * a tree or on a perch: get down (getDown), then travel once more. Errors otherwise as travel does.
 */
export async function travelOrGetDown (ctx: DescendCtx, target: { x: number, y?: number, z: number }, signal: AbortSignal, opts: TravelOptions = {}): Promise<void> {
  const { bot, agent, log } = ctx
  try {
    await travel(bot, target, signal, opts)
  } catch (e) {
    checkAborted(ctx.signal)
    if (signal.aborted || !stuckFailure(e)) throw e
    const s = descendSettings((agent.settings as { descend?: unknown } | undefined)?.descend)
    if (!s.enabled || !isElevated(bot, agent)) throw e
    log.info(`travel failed up high (${(e as Error).message}): getting down first`)
    const r = await getDown({ ...ctx, signal })
    if (!r.ok) throw new Error(`${(e as Error).message}; and couldn't get down: ${r.message}`)
    log.info(`get_down: ${r.message}`)
    await travel(bot, target, signal, opts)
  }
}

/** Pathfinder cost per point of fall damage, so a hurting drop is a last resort and not a shortcut. */
const FALL_DAMAGE_COST = 4

/**
 * Per session: the pathfinder's maxDropDown follows health (descendPlan.dynamicMaxDropDown, the
 * descend.* settings), drops that hurt cost FALL_DAMAGE_COST per point, and the inferred spawn
 * square (descendPlan.spawnSquare) is no-break for pathing. Undone when the scope is disposed.
 */
export function installDescend (agent: Agent, bot: Bot, scope: Scope): void {
  let square: Square | null = null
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
      n.cost += fallDamage(fall) * FALL_DAMAGE_COST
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
    m.maxDropDown = s.enabled ? dynamicMaxDropDown(bot.health ?? 20, s.healthMargin, s.maxDrop) : SAFE_FALL + 1
  }
  apply()
  scope.on(bot, 'health', apply)
  scope.on(bot, 'spawn', apply)
  scope.on(agent, 'settingsChanged', apply)
  scope.on(agent, 'protectedArea', apply)
  scope.add(() => {
    const m = on
    if (!m) return
    if (Array.isArray(m.exclusionAreasBreak)) m.exclusionAreasBreak = m.exclusionAreasBreak.filter((f: unknown) => f !== noBreakSquare)
    if (m.getMoveDropDown === wrapped.drop) delete m.getMoveDropDown
    if (m.getMoveDown === wrapped.down) delete m.getMoveDown
    m.maxDropDown = SAFE_FALL + 1
  })
}
