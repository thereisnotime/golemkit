// "Can't get from here to there": reads the window around the bot into the local planner
// (localPlan.ts) and runs the plan step by step with the controls, digging and placing as it goes,
// re-planning when the bot ends up somewhere else. One way out of every hole: climb_out (goal: open
// sky), get_down (ground), leave_hazard and the air reflex (dry ground), the stuck watchdog, and
// the pathfinder's fallback when it fails without moving (installLocalMove, through helpers.ts).
import type { Bot } from 'mineflayer'
import { Vec3 } from 'vec3'
import type { ActionContext, ActionResult, Agent, Scope as ScopeT } from '../core/index.ts'
import { ok, fail, fmtPos, sleep, checkAborted, Scope, oxygen, itemName, setPathFailHandler, type PathFailOutcome } from '../core/index.ts'
import { planLocal, windowAround, localMoveSettings, situation, boxedVerdict, wayOut, digOutOf, Grid, AIR_MAX, ESCAPE_DIG_CAP_MS, type DigOut, type LCell, type LocalGoal, type LocalPlan, type LocalOptions, type LStep, type V, type Situation, type LocalMoveSettings, type BoxedVerdict } from './localPlan.ts'
import { hazardOf } from './hazardPlan.ts'
import { FILLER, digSeconds } from './sealPlan.ts'
import { wearOf } from './hazard.ts'
import { digBlock, DigRefusedError, findItem } from './world.ts'
import { inSquare, type Square } from './descendPlan.ts'
import { spawnSquareOf } from './descend.ts'
import { keepWhenPathing } from '../adapters/minecraft-java/noBreak.ts'
import { drive, halt } from './steer.ts'

// localPlan plans its moves around hazards (never into or beside lava on a drop, out of fire): the step guard
// would stall a planned step (steer.ts)
const PLANNED = { unguarded: 'localPlan planned the moves' }

// ---------------------------------------------------------------- blocks to build with (FILLER: sealPlan.ts)

/** The most plentiful cheap filler block in the inventory, or null. */
export function fillerBlock (bot: Bot): string | null {
  const it = bot.inventory.items().filter(i => FILLER.test(itemName(i))).sort((a, b) => b.count - a.count)[0]
  return it ? itemName(it) : null
}

/** Whether an item is a cheap filler block (FILLER), for callers that rank their own pick. */
export function isFiller (name: string): boolean {
  return FILLER.test(name)
}

/** Filler blocks carried, all kinds together. */
function fillerCount (bot: Bot): number {
  return bot.inventory.items().filter(i => FILLER.test(itemName(i))).reduce((n, i) => n + i.count, 0)
}

/**
 * The cell its feet are in: floor(y), or the layer above when it stands on a block lower than a
 * full one (a path block, farmland, soul sand: floor(y) is that block itself).
 */
export function feetCell (bot: Bot): Vec3 {
  const p = bot.entity.position.floored()
  return bot.blockAt(p)?.boundingBox === 'block' ? p.offset(0, 1, 0) : p
}

/**
 * Jumps and places `block` underneath, `height` times (stops at a ceiling or when out of blocks).
 * Returns how many blocks it rose. The pillar action's body, also used to build cover and by the
 * local planner's pillar step. `log` hears why it stopped early.
 */
export async function pillarUp (bot: Bot, signal: AbortSignal, block: string, height: number, log?: (why: string) => void): Promise<number> {
  const up = new Vec3(0, 1, 0)
  if (inWaterNow(bot)) {
    let n = 0
    for (let i = 0; i < height; i++) { if (!await raiseFloor(bot, signal, block, log)) break; n++ }
    return n
  }
  let placed = 0
  const stop = (why: string) => { log?.(why); return placed }
  try {
    await bot.look(bot.entity.yaw, -Math.PI / 2, true)
    for (let i = 0; i < height; i++) {
      checkAborted(signal)
      const settle = Date.now() + (inWaterNow(bot) ? 1500 : 600)
      while (!bot.entity.onGround && Date.now() < settle) await sleep(50, signal)
      const feet = feetCell(bot)
      if (bot.blockAt(feet.offset(0, 2, 0))?.boundingBox !== 'empty') return stop('a block above the head')
      const it = findItem(bot, block)
      if (!it) return stop(`no ${block} left`)
      await bot.equip(it, 'hand')
      const ground = bot.blockAt(feet.offset(0, -1, 0))
      if (!ground || ground.boundingBox !== 'block') return stop(`nothing solid under the feet (${ground?.name ?? 'unloaded'})`)
      drive(bot, { jump: true }, PLANNED)
      // in water it swims up rather than jumps: slower
      const until = Date.now() + (inWaterNow(bot) ? 3000 : 1500)
      while (bot.entity.position.y < feet.y + 1.05 && Date.now() < until) await sleep(50, signal)
      try {
        await bot.placeBlock(ground, up)
        placed++
      } catch (e) {
        await sleep(200, signal)
        if (bot.blockAt(ground.position.offset(0, 1, 0))?.boundingBox === 'block') placed++
        else return stop(`could not place under itself: ${(e as Error).message}`)
      } finally {
        drive(bot, { jump: false }, PLANNED)
      }
      await sleep(250, signal)
    }
  } finally {
    drive(bot, { jump: false }, PLANNED)
  }
  return placed
}

/**
 * In water: swims up clear of the cell above the floor, places a block there (against the floor,
 * face up) and sinks onto it. Swimming up overshoots by a block or more, which a jump-and-place
 * on dry land doesn't, so the cell is the one above the floor, not the one under the feet. True
 * when the block is in.
 */
async function raiseFloor (bot: Bot, signal: AbortSignal, block: string, log?: (why: string) => void): Promise<boolean> {
  const feet = feetCell(bot)
  let floorY = feet.y - 1
  while (floorY > feet.y - 4 && bot.blockAt(new Vec3(feet.x, floorY, feet.z))?.boundingBox !== 'block') floorY--
  const ground = bot.blockAt(new Vec3(feet.x, floorY, feet.z))
  if (!ground || ground.boundingBox !== 'block') { log?.('nothing solid under the water to build on'); return false }
  const target = new Vec3(feet.x, floorY + 1, feet.z)
  if (bot.blockAt(target.offset(0, 2, 0))?.boundingBox === 'block' && bot.entity.position.y < target.y + 1) { log?.('no room above to swim up'); return false }
  const it = findItem(bot, block)
  if (!it) { log?.(`no ${block} left`); return false }
  await bot.equip(it, 'hand')
  try {
    drive(bot, { jump: true }, PLANNED)
    const until = Date.now() + 3000
    while (bot.entity.position.y < target.y + 1.05 && Date.now() < until) await sleep(50, signal)
    drive(bot, { jump: false }, PLANNED)
    try { await bot.placeBlock(ground, new Vec3(0, 1, 0)) } catch { await sleep(200, signal) }
    if (bot.blockAt(target)?.boundingBox !== 'block') { log?.('could not place under itself in the water'); return false }
    // sink onto it (sneaking in water goes down)
    drive(bot, { sneak: true }, PLANNED)
    const settle = Date.now() + 2000
    while (!(bot.entity.onGround && feetCell(bot).y === target.y + 1) && Date.now() < settle) await sleep(50, signal)
    return true
  } finally {
    drive(bot, { jump: false }, PLANNED)
    drive(bot, { sneak: false }, PLANNED)
  }
}

// ---------------------------------------------------------------- reading the world

const WATERY = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/
const CLIMBABLE = /^(ladder|vine|scaffolding|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|cave_vines|cave_vines_plant)$/

/** Cells the server refused to break, per bot (kept a while: a refusal stands). */
const refusedCells = new WeakMap<object, Set<string>>()
const refusedOf = (bot: object) => { let s = refusedCells.get(bot); if (!s) { s = new Set(); refusedCells.set(bot, s) } return s }
const key = (p: V) => `${p.x},${p.y},${p.z}`

export function settingsOf (agent: Agent): LocalMoveSettings {
  return localMoveSettings((agent.settings as { localMove?: unknown } | undefined)?.localMove)
}

/**
 * Whether the bot may not break or place at `pos`, as the movement planner reads it: inside a
 * recorded protected zone (unless the server let a break through right there) or inside the
 * inferred spawn-protection square (descendPlan.spawnSquare). One reading for every mover, so a
 * shelter never digs in where the planner would not dig out again. 'zone' and 'square' say which.
 */
export function protectionAt (agent: Agent, pos: { x: number, y: number, z: number }, square: Square | null): 'zone' | 'square' | null {
  const areas = agent.protectedAreas
  if (areas?.isProtected(pos) && !areas.allowedNear(pos, 1)) return 'zone'
  if (inSquare(pos, square)) return 'square'
  return null
}

/** protectionAt for this bot now (its inferred spawn square). */
export function protectedHere (bot: Bot, agent: Agent, pos: { x: number, y: number, z: number }): 'zone' | 'square' | null {
  const square = (() => { try { return spawnSquareOf(bot, agent) } catch { return null } })()
  return protectionAt(agent, pos, square)
}

export interface GridOptions {
  /** Read the inferred spawn square as unprotected (only to find the block to test it with). */
  liftSquare?: boolean
  /** Read dig times as if it also held this tool (an item name, e.g. stone_pickaxe): is crafting one worth it. */
  tool?: string
  /** Cells read as this full block instead of what is there (a lid not placed yet), by "x,y,z". */
  solid?: ReadonlyMap<string, string>
}

/** The window around the feet as a planner grid. */
export function gridHere (bot: Bot, agent: Agent, s: LocalMoveSettings, goal?: LocalGoal, go: GridOptions = {}): { grid: Grid, feet: V } {
  const f = feetCell(bot)
  const feet = { x: f.x, y: f.y, z: f.z }
  const win = windowAround(feet, s, goal)
  const cell = cellsHere(bot, agent, go)
  const pos = new Vec3(0, 0, 0)
  const sky = new Map<string, boolean>()
  const top = win.origin.y + win.size.y
  const skyAbove = (x: number, z: number): boolean => {
    const k = `${x},${z}`
    let v = sky.get(k)
    if (v === undefined) {
      v = true
      for (let y = top; y < top + 64 && y < 320; y++) {
        const b = bot.blockAt(pos.set(x, y, z))
        if (!b) break
        if (b.boundingBox === 'block' && !/leaves|glass/.test(b.name)) { v = false; break }
      }
      sky.set(k, v)
    }
    return v
  }
  return { grid: new Grid({ ...win, cell, skyAbove }), feet }
}

/**
 * The planner's reading of any cell for this bot now (kind, dig time with the best tool carried,
 * protection): the local window (gridHere) and the wide shore search (shore.ts) read the world
 * the same way.
 */
export function cellsHere (bot: Bot, agent: Agent, go: GridOptions = {}): (x: number, y: number, z: number) => LCell {
  const wear = wearOf(bot)
  const square = go.liftSquare ? null : (() => { try { return spawnSquareOf(bot, agent) } catch { return null } })()
  const refused = refusedOf(bot)
  const creative = bot.game?.gameMode === 'creative'
  const effects = (bot.entity as { effects?: unknown }).effects ?? {}
  const digCache = new Map<number, number | undefined>()
  const pos = new Vec3(0, 0, 0)
  const extraTool = go.tool ? (bot.registry.itemsByName as Record<string, { id: number } | undefined>)[go.tool]?.id : undefined
  const tools = go.solid?.size ? bot.inventory.items().map(itemName).filter(n => /_(pickaxe|shovel|axe)$/.test(n)) : []
  const digMsOf = (b: any): number | undefined => {
    const k = b.stateId ?? b.type
    if (digCache.has(k)) return digCache.get(k)
    let ms: number | undefined
    if (b.hardness !== null && b.hardness !== undefined && b.hardness >= 0) {
      try {
        const tool = (bot.pathfinder as { bestHarvestTool?: (b: unknown) => { type: number } | null } | undefined)?.bestHarvestTool?.(b)
        ms = b.digTime(tool ? tool.type : null, creative, false, false, [], effects)
        if (extraTool !== undefined && ms !== undefined) ms = Math.min(ms, b.digTime(extraTool, creative, false, false, [], effects))
      } catch { ms = undefined }
    }
    digCache.set(k, ms)
    return ms
  }
  const cell = (x: number, y: number, z: number): LCell => {
    pos.set(x, y, z)
    const as = go.solid?.get(`${x},${y},${z}`)
    if (as) {
      const isProt = protectionAt(agent, pos, square) !== null
      return { kind: 'solid', name: as, digMs: digSeconds({ name: as }, tools) * 1000, noBreak: isProt || keepWhenPathing(as), noPlace: isProt }
    }
    const b = bot.blockAt(pos)
    if (!b) return { kind: 'unknown' }
    const name = b.name
    const isProtected = protectionAt(agent, pos, square) !== null
    const noBreak = isProtected || refused.has(`${x},${y},${z}`) || keepWhenPathing(name)
    const base = { name, noBreak, noPlace: isProtected }
    if (name === 'lava') return { kind: 'lava', name }
    if (WATERY.test(name) || (b.getProperties?.() as { waterlogged?: unknown } | undefined)?.waterlogged === true) return { kind: 'water', ...base, digMs: b.boundingBox === 'block' ? digMsOf(b) : undefined }
    if (CLIMBABLE.test(name)) return { kind: 'climb', ...base, digMs: digMsOf(b) }
    if (name === 'powder_snow') return wear.leatherBoots ? { kind: 'solid', ...base, digMs: digMsOf(b) } : { kind: 'hazard', ...base, digMs: digMsOf(b) }
    if (b.boundingBox !== 'block' && hazardOf(name, wear)) return { kind: 'hazard', ...base, digMs: digMsOf(b) }
    if (b.boundingBox === 'block') return { kind: 'solid', ...base, digMs: digMsOf(b) }
    // air carries the rule too: pillaring and bridging place into air (protected air is no place to build)
    return isProtected ? { kind: 'air', name, noPlace: true } : { kind: 'air', name }
  }
  return cell
}

/** The planner's options for this bot now: what it may dig, the blocks it carries, air, health. */
export function optionsHere (bot: Bot, agent: Agent, s = settingsOf(agent)): LocalOptions {
  return {
    canDig: !!agent.canDig && bot.game?.gameMode !== 'adventure',
    blocks: agent.settings?.canPlace === false ? 0 : Math.min(64, fillerCount(bot)),
    air: Math.round(oxygen(bot) * AIR_MAX / 20),
    health: bot.health ?? 20,
    healthMargin: s.healthMargin,
    allowDamage: s.allowDamage,
    canSprint: (bot.food ?? 20) > 6,
    digCapMs: s.digCapMs,
    maxNodes: s.maxNodes,
    maxMs: s.maxMs,
    now: () => performance.now()
  }
}

/** Plans from where the bot stands. */
export function planHere (bot: Bot, agent: Agent, goal: LocalGoal, s = settingsOf(agent)): LocalPlan {
  const { grid, feet } = gridHere(bot, agent, s, goal)
  return planLocal(grid, feet, goal, optionsHere(bot, agent, s))
}

/** Settings for getting out of a box: no dig cap (anything breakable, by hand if need be) and a longer search. */
export function escapeSettings (s: LocalMoveSettings): LocalMoveSettings {
  return { ...s, digCapMs: ESCAPE_DIG_CAP_MS, maxMs: Math.max(s.maxMs, 250), maxNodes: Math.max(s.maxNodes, 100_000) }
}

/**
 * The way out of a box from here by digging anything breakable (no dig cap), as if it also held
 * `tool` when given: the goal and what it digs, or null with none. For boxed_in's "craft a
 * pickaxe first?" (unstickPlan.craftPickaxeFirst).
 */
export function digOutHere (bot: Bot, agent: Agent, tool?: string, s = settingsOf(agent)): DigOut | null {
  const e = escapeSettings(s)
  const o = optionsHere(bot, agent, e)
  const ground = gridHere(bot, agent, e, { kind: 'ground' }, { tool })
  const sky = gridHere(bot, agent, e, { kind: 'sky' }, { tool })
  const w = wayOut(ground.grid, ground.feet, o, sky.grid)
  return w ? digOutOf(w) : null
}

/**
 * The block to test a guessed protection with, when only the inferred spawn square stands in the
 * way of a plan to `goal`: the first dig only the square protects on a way out by digging, or, when
 * the way needs placing (pillaring out of an open shaft), any breakable block beside it in the
 * square. A break let through lifts the whole square (descendPlan.spawnSquare). Undefined when the
 * square is not what stands in the way.
 */
export function guessedDig (bot: Bot, agent: Agent, goal: LocalGoal, s = settingsOf(agent)): V | undefined {
  const square = (() => { try { return spawnSquareOf(bot, agent) } catch { return null } })()
  if (!square || !agent.canDig) return undefined
  const lifted = gridHere(bot, agent, s, goal, { liftSquare: true })
  const o = optionsHere(bot, agent, s)
  const guessed = (c: V) => protectionAt(agent, c, square) === 'square'
  const digging = planLocal(lifted.grid, lifted.feet, goal, { ...o, blocks: 0 })
  const dig = digging.ok ? digging.steps.flatMap(st => st.dig).find(guessed) : undefined
  if (dig || !planLocal(lifted.grid, lifted.feet, goal, o).ok) return dig
  const f = lifted.feet
  for (const dy of [1, 0]) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const c = { x: f.x + dx, y: f.y + dy, z: f.z + dz }
      const b = bot.blockAt(new Vec3(c.x, c.y, c.z)) as { boundingBox?: string, diggable?: boolean, hardness?: number | null, name: string } | null
      if (b && b.boundingBox === 'block' && b.diggable !== false && b.hardness !== null && b.hardness !== undefined && b.hardness >= 0 && b.hardness < 3 && !keepWhenPathing(b.name) && guessed(c)) return c
    }
  }
  return undefined
}

/**
 * Boxed in where it stands (localPlan.boxedVerdict): no way down to the ground or up to the sky
 * with what it may do here. `squareOnly`: the inferred spawn square is all that keeps it in (with
 * the square read as free there is a way out); localMove tests it with one break on its way out.
 */
export function boxedHere (bot: Bot, agent: Agent, s = settingsOf(agent)): BoxedVerdict & { squareOnly: boolean } {
  const o = optionsHere(bot, agent, s)
  const { grid, feet } = gridHere(bot, agent, s, { kind: 'ground' })
  // the sky in its own window (taller above the feet): under a hill the ground window's top is 7 up
  const sky = gridHere(bot, agent, s, { kind: 'sky' }).grid
  const v = boxedVerdict(grid, feet, o, sky)
  if (!v.boxed || !v.protected) return { ...v, squareOnly: false }
  const squareOnly = ([{ kind: 'ground' }, { kind: 'sky' }] as LocalGoal[]).some(goal => guessedDig(bot, agent, goal, s) !== undefined)
  return { ...v, squareOnly }
}

/**
 * Tries one break at `at` to test a guessed protection (the inferred spawn square): refused, the
 * spot is recorded as protected for sure; let through, as not protected, and the square is gone
 * for this bot (descendPlan.spawnSquare). Returns which.
 */
export async function testBreak (bot: Bot, agent: Agent, at: V, signal: AbortSignal): Promise<'refused' | 'allowed' | 'failed'> {
  const b = bot.blockAt(new Vec3(at.x, at.y, at.z))
  if (!b || b.boundingBox !== 'block') return 'failed'
  try {
    const tool = (bot.pathfinder as { bestHarvestTool?: (b: unknown) => unknown } | undefined)?.bestHarvestTool?.(b)
    if (tool) await bot.equip(tool as never, 'hand').catch(() => {})
    await digBlock(bot, b, signal, 900)
  } catch (e) {
    checkAborted(signal)
    if (e instanceof DigRefusedError) { refusedOf(bot).add(key(at)); agent.markProtected?.(new Vec3(at.x, at.y, at.z), { confirmed: true }); return 'refused' }
    return 'failed'
  }
  agent.markAllowed?.(new Vec3(at.x, at.y, at.z))
  return 'allowed'
}

/** Where the bot stands, for the stuck watchdog: free to walk around, in water, up a tree. */
export function situationHere (bot: Bot, agent: Agent): Situation | null {
  try {
    const s = settingsOf(agent)
    const { grid, feet } = gridHere(bot, agent, { ...s, radius: Math.min(s.radius, 6), height: 12 })
    return situation(grid, feet)
  } catch { return null }
}

// ---------------------------------------------------------------- running a plan

/** Bots running a plan up to the sky (climb_out): the reflexes keep climbing rather than stop to fight. */
const climbingBots = new WeakSet<object>()

/** Whether this bot is climbing out of a cave or pit right now. */
export function isClimbingOut (bot: object): boolean {
  return climbingBots.has(bot)
}

const center = (p: V) => new Vec3(p.x + 0.5, p.y, p.z + 0.5)
const same = (a: V, b: V) => a.x === b.x && a.y === b.y && a.z === b.z
const flat = (bot: Bot, t: Vec3) => Math.hypot(bot.entity.position.x - t.x, bot.entity.position.z - t.z)
const inWaterNow = (bot: Bot) => !!(bot.entity as { isInWater?: boolean }).isInWater
/** A full block right under the feet: in water it can stand on the bottom instead of floating (5 times faster digging). */
const standingOnBlock = (bot: Bot) => bot.blockAt(feetCell(bot).offset(0, -1, 0))?.boundingBox === 'block'

/** Holds the controls toward a cell centre until `done` or the time runs out. */
async function steer (bot: Bot, target: Vec3, signal: AbortSignal, ms: number, controls: { jump?: boolean, sprint?: boolean, sneak?: boolean, forward?: boolean }, done: () => boolean): Promise<boolean> {
  const until = Date.now() + ms
  try {
    drive(bot, { sprint: !!controls.sprint }, PLANNED)
    drive(bot, { sneak: !!controls.sneak }, PLANNED)
    while (Date.now() < until) {
      checkAborted(signal)
      if (done()) return true
      if (controls.forward !== false && flat(bot, target) > 0.15) {
        await bot.lookAt(target.offset(0, 1.6, 0), true)
        drive(bot, { forward: true }, PLANNED)
      } else drive(bot, { forward: false }, PLANNED)
      if (controls.jump) drive(bot, { jump: true }, PLANNED)
      await sleep(50, signal)
    }
    return done()
  } finally {
    halt(bot)
  }
}

/** Heard before each block a plan breaks: the block, where, the tool (null: by hand), the expected ms. */
export type DigNote = (name: string, at: V, tool: string | null, ms: number) => void

async function digCells (bot: Bot, cells: readonly V[], signal: AbortSignal, floating: boolean, onDig?: DigNote): Promise<void> {
  for (const c of cells) {
    checkAborted(signal)
    const b = bot.blockAt(new Vec3(c.x, c.y, c.z))
    if (!b || b.name === 'air' || b.name === 'cave_air' || WATERY.test(b.name) || b.name === 'lava') continue
    const tool = (bot.pathfinder as { bestHarvestTool?: (b: unknown) => unknown } | undefined)?.bestHarvestTool?.(b)
    if (tool) await bot.equip(tool as never, 'hand').catch(() => {})
    if (onDig) {
      let ms = 0
      try { ms = typeof bot.digTime === 'function' ? bot.digTime(b) : 0 } catch {}
      onDig(b.name, c, tool ? itemName(tool as never) : null, ms)
    }
    // afloat: keep swimming so it doesn't sink out of reach of the block
    if (floating) drive(bot, { jump: true }, PLANNED)
    try { await digBlock(bot, b, signal) } finally { drive(bot, { jump: false }, PLANNED) }
  }
}

/** Runs one step. Throws on a refused dig or an abort; returns false when it didn't get there. */
async function runStep (bot: Bot, st: LStep, signal: AbortSignal, onDig?: DigNote): Promise<boolean> {
  const to = center(st.to)
  // afloat with nothing to stand on: keep swimming up so it stays in reach; on the bottom: stand (the planner counted on it)
  const floating = inWaterNow(bot) && !standingOnBlock(bot) && (st.move === 'swimUp' || st.move === 'up' || st.move === 'breathe' || st.move === 'pillar')
  await digCells(bot, st.dig, signal, floating, onDig)
  const at = () => same(feetCell(bot), st.to)
  const near = () => flat(bot, to) < 0.3
  const landed = () => (bot.entity.onGround || inWaterNow(bot)) && bot.entity.position.y <= st.to.y + 0.6 && near()
  switch (st.move) {
    case 'walk':
    case 'swim':
      return await steer(bot, to, signal, 1500, { jump: st.move === 'swim' }, () => near() && Math.floor(bot.entity.position.y + 0.01) === st.to.y) || at()
    case 'bridge': {
      const block = fillerBlock(bot)
      const it = block ? findItem(bot, block) : null
      if (!it || !st.place) return false
      await bot.equip(it, 'hand')
      const ref = bot.blockAt(new Vec3(st.from.x, st.from.y - 1, st.from.z))
      if (!ref) return false
      const face = new Vec3(st.to.x - st.from.x, 0, st.to.z - st.from.z)
      try { await bot.placeBlock(ref, face) } catch { await sleep(200, signal) }
      if (bot.blockAt(new Vec3(st.place.x, st.place.y, st.place.z))?.boundingBox !== 'block') return false
      return await steer(bot, to, signal, 1500, { sneak: true }, near) || at()
    }
    case 'step': {
      // afloat at the surface: a block into the water cell beside it, against whatever solid face
      // that cell has (its floor or a side, not the bot's own cell), then up onto it
      const block = fillerBlock(bot)
      const it = block ? findItem(bot, block) : null
      if (!it || !st.place) return false
      await bot.equip(it, 'hand')
      const cell = new Vec3(st.place.x, st.place.y, st.place.z)
      const faces = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)]
      drive(bot, { jump: true }, PLANNED)
      try {
        for (const d of faces) {
          const refPos = cell.plus(d)
          if (refPos.x === st.from.x && refPos.y === st.from.y && refPos.z === st.from.z) continue
          const ref = bot.blockAt(refPos)
          if (!ref || ref.boundingBox !== 'block') continue
          try { await bot.placeBlock(ref, d.scaled(-1)) } catch { await sleep(200, signal) }
          if (bot.blockAt(cell)?.boundingBox === 'block') break
        }
      } finally {
        drive(bot, { jump: false }, PLANNED)
      }
      if (bot.blockAt(cell)?.boundingBox !== 'block') return false
      return await steer(bot, to, signal, 2500, { jump: true }, () => near() && bot.entity.position.y >= st.to.y - 0.05) || at()
    }
    case 'drop':
      return await steer(bot, to, signal, 1500 + 400 * Math.max(1, st.from.y - st.to.y), {}, landed) || at()
    case 'up':
      return await steer(bot, to, signal, 2000, { jump: true }, () => near() && bot.entity.position.y >= st.to.y - 0.05) || at()
    case 'gap': {
      const start = bot.entity.position.clone()
      const d = Math.hypot(to.x - start.x, to.z - start.z)
      let jumped = false
      return await steer(bot, to, signal, 1000 + 400 * d, { sprint: true }, () => {
        const gone = Math.hypot(bot.entity.position.x - start.x, bot.entity.position.z - start.z)
        if (!jumped && gone >= 0.5) { drive(bot, { jump: true }, PLANNED); jumped = true }
        else if (jumped && gone >= 1) drive(bot, { jump: false }, PLANNED)
        return jumped && bot.entity.onGround && near()
      }) || at()
    }
    case 'swimUp':
    case 'climbUp':
      return await steer(bot, to, signal, 2500, { jump: true, forward: false }, () => bot.entity.position.y >= st.to.y) || at()
    case 'swimDown':
    case 'climbDown':
      return await steer(bot, to, signal, 2500, { sneak: true, forward: false }, () => bot.entity.position.y < st.to.y + 0.5) || at()
    case 'pillar': {
      const block = fillerBlock(bot)
      if (!block) return false
      return await pillarUp(bot, signal, block, 1) === 1 || at()
    }
    case 'digDown': {
      await sleep(150, signal)
      return await steer(bot, to, signal, 3000, { forward: false }, landed) || at()
    }
    case 'breathe':
      await steer(bot, to, signal, 1000, { jump: inWaterNow(bot), forward: false }, () => false)
      return true
  }
}

export interface LocalMoveOptions {
  /** Plans per run (default the localMove.maxReplans setting). */
  maxReplans?: number
  /** Stop after rising this far (climb_out maxBlocks). */
  maxRise?: number
  /** Label for the log. */
  why?: string
  /**
   * Getting out of a box: no dig cap (anything breakable, by hand if need be: stone 7.5 s, obsidian
   * 250 s) and every block it breaks logged at info, so a slow dig-out shows its progress.
   */
  escape?: boolean
}

/** What a run ended with, for callers that need more than the message. */
export interface LocalMoveResult extends ActionResult {
  /** Reached the goal (not just closer). */
  reached: boolean
  /** Blocks it moved. */
  moved: number
}

type MoveCtx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log'>

/**
 * Gets to `goal` with the local planner: plan, run the steps, re-plan when the bot ends up off the
 * plan or a dig is refused (remembered, and recorded as protected), and after a partial plan (the
 * goal beyond the window). Honours the signal; the controls are released whatever happens.
 */
export async function localMove (ctx: MoveCtx, goal: LocalGoal, o: LocalMoveOptions = {}): Promise<LocalMoveResult> {
  const { bot, agent, signal, log } = ctx
  const s = o.escape ? escapeSettings(settingsOf(agent)) : settingsOf(agent)
  let broken = 0
  const onDig: DigNote | undefined = o.escape
    ? (name, at, tool, ms) => { broken++; log.info(`digging out: block ${broken}, ${name} at ${fmtPos(at)} ${tool ? `with ${tool}` : 'by hand'}${ms > 0 ? `, about ${Math.round(ms / 100) / 10} s` : ''}`) }
    : undefined
  const start = bot.entity.position.clone()
  const startY = Math.floor(start.y)
  const tries = o.maxReplans ?? s.maxReplans
  const refused = refusedOf(bot)
  const scope = new Scope('local-move', signal)
  scope.add(() => { try { halt(bot) } catch {} })
  if (goal.kind === 'sky') { climbingBots.add(bot); scope.add(() => climbingBots.delete(bot)) }
  try { bot.pathfinder?.setGoal(null) } catch {}
  const moved = () => Math.round(bot.entity.position.distanceTo(start))
  const done = (okay: boolean, reached: boolean, msg: string): LocalMoveResult => ({ ...(okay ? ok(msg) : fail(msg)), reached, moved: moved() })
  let lastEnd = ''
  let why = ''
  let tested = false
  try {
    for (let round = 0; round < tries; round++) {
      checkAborted(signal)
      if (o.maxRise !== undefined && Math.floor(bot.entity.position.y) - startY >= o.maxRise) return done(false, false, `rose ${o.maxRise} blocks and still not there, at ${fmtPos(bot.entity.position)}`)
      const plan = planHere(bot, agent, goal, s)
      const planLine = `local move (${o.why ?? goal.kind}) at ${fmtPos(feetCell(bot))}: ${plan.why}, ${plan.nodes} nodes${plan.steps.length ? `: ${plan.steps.map(x => x.move).join(' ')}` : ''}`
      if (o.escape) log.info(`${planLine}${plan.ok ? `, ${plan.steps.reduce((n, st) => n + st.dig.length, 0)} blocks to break` : ''}`)
      else log.debug(planLine)
      if (!plan.ok) {
        // spawn protection here may only be guessed (descendPlan.spawnSquare): when the guess is all
        // that stands in the way, one break settles it (let through: the square is gone, plan again)
        const test = tested ? undefined : guessedDig(bot, agent, goal, s)
        if (test) {
          tested = true
          const t = await testBreak(bot, agent, test, signal)
          log.info(`no way out but through the guessed spawn protection; test break at ${fmtPos(test)}: ${t === 'allowed' ? 'let through, not protected after all' : t}`)
          if (t === 'allowed') { round--; continue }
        }
        return done(false, false, `${plan.why} (${goalText(goal)}), at ${fmtPos(bot.entity.position)}`)
      }
      if (plan.complete && !plan.steps.length) return done(true, true, round ? `got there: ${fmtPos(bot.entity.position)} (${goalText(goal)})` : `already there (${goalText(goal)})`)
      const endKey = key(plan.steps[plan.steps.length - 1]!.to)
      if (!plan.complete && endKey === lastEnd) return done(false, false, `no further (${goalText(goal)}), at ${fmtPos(bot.entity.position)}`)
      lastEnd = plan.complete ? '' : endKey
      let all = true
      for (const st of plan.steps) {
        checkAborted(signal)
        let arrived = false
        try {
          arrived = await runStep(bot, st, signal, onDig)
        } catch (e) {
          checkAborted(signal)
          if (e instanceof DigRefusedError) {
            const c = st.dig.find(p => bot.blockAt(new Vec3(p.x, p.y, p.z))?.boundingBox === 'block')
            if (c) { refused.add(key(c)); agent.markProtected?.(new Vec3(c.x, c.y, c.z)) }
            why = (e as Error).message
          } else why = `${st.move} failed: ${(e as Error).message}`
        }
        if (!arrived || !same(feetCell(bot), st.to)) {
          all = false
          if (!why) why = `${st.move} ended at ${fmtPos(feetCell(bot))}, not ${fmtPos(st.to)}${st.dig.length ? ` (dug: ${st.dig.map(c => `${fmtPos(c)} ${bot.blockAt(new Vec3(c.x, c.y, c.z))?.name ?? '?'}`).join(', ')})` : ''}`
          log.debug(`local move: ${why}; planning again`)
          break
        }
      }
      if (all && plan.complete) return done(true, true, `${goalText(goal)}: at ${fmtPos(bot.entity.position)} after ${plan.steps.length} steps (${plan.steps.map(x => x.move).filter((m, i, a) => a.indexOf(m) === i).join(', ')})`)
      why = ''
    }
    return done(false, false, `still not there after ${tries} plans (${goalText(goal)}), at ${fmtPos(bot.entity.position)}`)
  } finally {
    scope.dispose()
  }
}

function goalText (g: LocalGoal): string {
  switch (g.kind) {
    case 'sky': return 'open sky'
    case 'dry': return 'dry ground'
    case 'ground': return 'down on the ground'
    case 'cell': return `to ${fmtPos(g.at)}`
    case 'cells': return `to one of ${g.cells.length} spots`
    case 'toward': return `toward ${fmtPos(g.at)}`
    case 'breath': return 'air'
  }
}

// ---------------------------------------------------------------- the pathfinder's fallback

/** A pathfinder goal's target and range, or null for goals it can't place (follow, composite). Pure. */
export function goalTarget (goal: unknown, here: V): { at: V, range: number } | null {
  const g = goal as { x?: unknown, y?: unknown, z?: unknown, rangeSq?: unknown, pos?: { x: number, y: number, z: number }, constructor?: { name?: string } }
  if (typeof g?.x === 'number' && typeof g.z === 'number') {
    const range = typeof g.rangeSq === 'number' ? Math.sqrt(g.rangeSq) : g.constructor?.name === 'GoalGetToBlock' ? 1 : 0
    return { at: { x: Math.floor(g.x), y: typeof g.y === 'number' ? Math.floor(g.y) : here.y, z: Math.floor(g.z) }, range: typeof g.y === 'number' ? range : Math.max(range, 2) }
  }
  if (g?.pos && typeof g.pos.x === 'number') return { at: { x: Math.floor(g.pos.x), y: Math.floor(g.pos.y), z: Math.floor(g.pos.z) }, range: 3 }
  return null
}

/** After a run that got nowhere, no fallback from the same spot (whatever the target: a chase changes it every second) for this long. */
const RETRY_MS = 60_000

/**
 * Per session: when the pathfinder fails or stalls without moving the bot, the local planner tries
 * to get it to the goal (or closer); goto then asks the pathfinder once more. A spot where that
 * got nowhere isn't tried again for RETRY_MS. Off with
 * localMove.enabled. Undone when the scope is disposed.
 */
export function installLocalMove (agent: Agent, bot: Bot, scope: ScopeT): void {
  const failedAt = new Map<string, number>()
  scope.add(setPathFailHandler(bot, async (goal, signal, err): Promise<PathFailOutcome> => {
    const s = settingsOf(agent)
    if (!s.enabled || !bot.entity) return 'no'
    const f = feetCell(bot)
    const t = goalTarget(goal, { x: f.x, y: f.y, z: f.z })
    if (!t) return 'no'
    const k = key(f)
    const last = failedAt.get(k)
    if (last !== undefined && Date.now() - last < RETRY_MS) return 'no'
    agent.log.info(`pathfinder stuck at ${fmtPos(f)} (${err.message}): local planner to ${fmtPos(t.at)}`)
    const r = await localMove({ bot, agent, signal, log: agent.log }, { kind: 'cell', at: t.at, range: t.range }, { why: 'pathfinder fallback' })
    agent.log.info(`local planner: ${r.message}`)
    if (r.reached) return 'reached'
    if (r.moved >= 2) return 'moved'
    failedAt.set(k, Date.now())
    if (failedAt.size > 64) failedAt.delete(failedAt.keys().next().value!)
    return 'no'
  }))
}
