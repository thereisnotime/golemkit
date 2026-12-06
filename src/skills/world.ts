// Small world helpers shared by the extended skills: positions, finding items in the
// inventory by name, placing blocks against a neighbour, and walking within reach.
import type { Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import type { Item } from 'prismarine-item'
import type { Vec3 } from 'vec3'
import { goals, goto, itemName, isModdedBlock, sleep, checkAborted, Scope } from '../core/index.ts'

/** Survival reach for digging/using blocks, a little under the server limit. */
export const REACH = 4.3

/** Blocks a placed block may replace (the server lets you place into them). */
const REPLACEABLE = new Set([
  'air', 'cave_air', 'void_air', 'water', 'lava', 'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern',
  'snow', 'dead_bush', 'vine', 'seagrass', 'tall_seagrass', 'fire'
])

/** Blocks that open a GUI or toggle when right-clicked, so we must not use them as a placement face. */
const INTERACTIVE = /(chest|barrel|shulker_box|crafting_table|furnace|smoker|anvil|door|gate|button|lever|bed|table|loom|stonecutter|grindstone|hopper|dispenser|dropper|beacon|brewing_stand|enchanting|lectern|note_block|repeater|comparator|sign|cake|composter|bell|jukebox|trapdoor|campfire|cauldron|respawn_anchor)/

const DIRS: [number, number, number][] = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]

/** A Vec3 at x/y/z, built from the bot's own position so we don't import vec3 directly. */
export function vec (bot: Bot, x: number, y: number, z: number): Vec3 {
  return bot.entity.position.clone().set(Math.floor(x), Math.floor(y), Math.floor(z))
}

export function isReplaceable (name: string | undefined): boolean {
  return !name || REPLACEABLE.has(name)
}

export function isInteractive (name: string): boolean {
  return INTERACTIVE.test(name)
}

/** A full solid cube we can safely click on to place against. */
export function isPlaceFace (block: Block | null): block is Block {
  return !!block && block.boundingBox === 'block' && !isModdedBlock(block) && !isInteractive(block.name)
}

export function findItem (bot: Bot, name: string): Item | undefined {
  return bot.inventory.items().find(i => itemName(i) === name)
}

export function countItem (bot: Bot, name: string): number {
  return bot.inventory.items().filter(i => itemName(i) === name).reduce((n, i) => n + i.count, 0)
}

export function within (bot: Bot, pos: Vec3, reach = REACH): boolean {
  return bot.entity.position.offset(0, bot.entity.height * 0.9, 0).distanceTo(pos.offset(0.5, 0.5, 0.5)) <= reach
}

/** gotoWithin ran out of time (the message stays "took too long to get there"). */
export class GotoTimeoutError extends Error {
  constructor () {
    super('took too long to get there')
    this.name = 'GotoTimeoutError'
  }
}

/** The pathfinder's error when a path is cut short, e.g. by the previous action's stop landing late. */
export function isPathStopped (e: unknown): boolean {
  return /stopped before it could be completed/i.test((e as Error)?.message ?? '')
}

/**
 * goto with a time limit: pathfinder can wander for minutes towards a goal it can't reach.
 * Throws GotoTimeoutError on timeout, ActionAbortedError if the action itself was stopped.
 * A path stopped within the first moments is started once more; a second stop is reported as
 * "kept being stopped" instead of the pathfinder's generic text.
 */
export async function gotoWithin (bot: Bot, goal: any, signal: AbortSignal, ms = 30_000): Promise<void> {
  const ctl = new AbortController()
  const onAbort = () => ctl.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  const budgetScope = new Scope('goto-within', signal)
  budgetScope.timeout(() => ctl.abort(), ms)
  const started = Date.now()
  try {
    try {
      await goto(bot, goal, ctl.signal)
    } catch (e) {
      // Right after another action hands over, the old path is still being stopped and that stop can
      // land on our brand-new path ("Path was stopped before it could be completed"). Start again once.
      if (signal.aborted || ctl.signal.aborted || Date.now() - started > 1500 || !isPathStopped(e)) throw e
      await new Promise(r => setTimeout(r, 250))
      checkAborted(signal)
      try {
        await goto(bot, goal, ctl.signal)
      } catch (e2) {
        if (!ctl.signal.aborted && isPathStopped(e2)) throw new Error('the path kept being stopped (something else is steering the pathfinder)')
        throw e2
      }
    }
  } catch (e) {
    checkAborted(signal)
    if (ctl.signal.aborted) throw new GotoTimeoutError()
    throw e
  } finally {
    budgetScope.dispose()
    signal.removeEventListener('abort', onAbort)
  }
}

/** Walks until the block is within reach (does nothing if it already is). */
export async function reachBlock (bot: Bot, pos: Vec3, signal: AbortSignal, range = 2, ms = 30_000): Promise<void> {
  if (within(bot, pos)) return
  const block = bot.blockAt(pos)
  if (block && block.boundingBox === 'block') {
    try {
      await gotoWithin(bot, new goals.GoalLookAtBlock(pos, bot.world, { reach: REACH }), signal, ms)
      return
    } catch (e) {
      checkAborted(signal)
    }
  }
  await gotoWithin(bot, new goals.GoalNear(pos.x, pos.y, pos.z, range), signal, ms)
}

/** Finds a neighbour of pos we can click to place a block there. */
export function findPlaceFace (bot: Bot, pos: Vec3): { ref: Block, face: Vec3 } | null {
  for (const [dx, dy, dz] of DIRS) {
    const ref = bot.blockAt(pos.offset(dx, dy, dz))
    if (isPlaceFace(ref)) return { ref, face: vec(bot, -dx, -dy, -dz) }
  }
  return null
}

/**
 * Places an inventory item at pos: walks close (never into the spot itself), equips it and
 * clicks the first solid neighbour. Throws with a short message on failure.
 */
export async function placeAt (bot: Bot, item: string, pos: Vec3, signal: AbortSignal): Promise<void> {
  const target = bot.blockAt(pos)
  if (!target) throw new Error('that spot is not loaded')
  if (!isReplaceable(target.name)) throw new Error(`${target.name} is already there`)
  const where = findPlaceFace(bot, pos)
  if (!where) throw new Error('nothing solid next to that spot to place against')
  const it = findItem(bot, item)
  if (!it) throw new Error(`no ${item} in inventory`)
  if (!within(bot, pos) || occupies(bot, pos)) {
    await gotoWithin(bot, new goals.GoalPlaceBlock(pos, bot.world, { range: REACH, LOS: false } as any), signal)
  }
  await bot.equip(it, 'hand')
  checkAborted(signal)
  try {
    await bot.placeBlock(where.ref, where.face)
  } catch (e) {
    // placeBlock waits for a block update and sometimes times out although it worked
    await sleep(250, signal)
    if (isReplaceable(bot.blockAt(pos)?.name)) throw new Error(`could not place ${item}: ${(e as Error).message}`)
  }
}

/** True if the bot's body overlaps the block at pos. */
export function occupies (bot: Bot, pos: Vec3): boolean {
  const p = bot.entity.position
  return Math.floor(p.x) === pos.x && Math.floor(p.z) === pos.z && (Math.floor(p.y) === pos.y || Math.floor(p.y) + 1 === pos.y)
}

/** A free spot next to the bot where a block can stand on solid ground (for tables/furnaces); `skip` rules spots out (spawn protection, refused spots). */
export function findFreeSpot (bot: Bot, skip?: (p: Vec3) => boolean): Vec3 | null {
  const base = bot.entity.position.floored()
  for (let r = 1; r <= 3; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
        for (const dy of [0, -1, 1]) {
          const p = base.offset(dx, dy, dz)
          if (!isReplaceable(bot.blockAt(p)?.name) || bot.blockAt(p)?.name === 'water' || bot.blockAt(p)?.name === 'lava') continue
          if (!isPlaceFace(bot.blockAt(p.offset(0, -1, 0)))) continue
          if (occupies(bot, p)) continue
          if (skip?.(p)) continue
          return p
        }
      }
    }
  }
  return null
}

export class DigRefusedError extends Error {
  constructor (block: string) {
    super(`the server won't let me break ${block} here (protected area?)`)
    this.name = 'DigRefusedError'
  }
}

/**
 * bot.dig that notices when the server refuses the break. A refused dig (spawn protection,
 * claims) is answered with a block update carrying the old state; mineflayer ignores that and
 * marks the block as air locally anyway. We watch for it, put the real state back into our
 * world and throw DigRefusedError. `settleMs` is how long to wait for that answer (shorter in
 * tunnels, where many blocks are dug in a row and the agent-wide refusal watcher still runs).
 */
/** Items a creative player can't break blocks with: the server puts the block straight back. */
export const CREATIVE_NO_BREAK = /_sword$|^trident$|^mace$|^debug_stick$/

/** A promise that rejects after `ms` (the server never answering must not freeze an action). */
export async function answeredWithin<T> (p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([p, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no answer from the server in ${Math.round(ms / 1000)} s`)), ms) })])
  } finally {
    clearTimeout(timer)
  }
}

export async function digBlock (bot: Bot, block: Block, signal: AbortSignal, settleMs = 250, face?: Vec3): Promise<void> {
  const pos = block.position
  // creative: a sword in hand doesn't break anything (seen live: every dig "refused", the build
  // then stopped as if in a protected area); put it away first
  if (bot.game?.gameMode === 'creative' && bot.heldItem && CREATIVE_NO_BREAK.test(bot.heldItem.name)) {
    const other = bot.inventory.items().find(i => !CREATIVE_NO_BREAK.test(i.name) && !/_(helmet|chestplate|leggings|boots)$/.test(i.name))
    await Promise.race([(other ? bot.equip(other, 'hand') : bot.unequip('hand')).catch(() => {}), sleep(3000, signal)])
  }
  let refused: number | null = null
  const onChange = (d: any) => {
    const l = d.location
    if (!l || l.x !== pos.x || l.y !== pos.y || l.z !== pos.z) return
    const n = bot.registry.blocksByStateId[d.type]?.name
    refused = d.type === 0 || n === 'air' || n === 'cave_air' ? null : d.type
  }
  // Vanilla refuses at the start of the dig (spawn protection): the block is sent back then and
  // nothing after, while mineflayer has already set the cell to air; an accepted dig is followed
  // by air. So the original block as the last word, with no air after it, is a refusal too.
  const original = (block as { stateId?: number }).stateId
  const echoOnly = () => refused !== null && original !== undefined && refused === original && isReplaceable(bot.blockAt(pos)?.name ?? 'air')
  const actScope = new Scope('dig', signal)
  actScope.on(bot._client, 'block_change', onChange)
  try {
    checkAborted(signal)
    const onAbort = () => bot.stopDigging()
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      // a face given: dig through it even when the block is covered (the server checks reach, not sight)
      // the server may never confirm (a ghost block, a protected spot it ignores): give up after the
      // dig time and a margin instead of waiting for ever (seen live: builders frozen for 30+ min)
      const limit = (bot.game?.gameMode === 'creative' ? 0 : (typeof bot.digTime === 'function' ? bot.digTime(block) : 0)) + 5000
      let timer: NodeJS.Timeout | undefined
      try {
        await Promise.race([
          face ? bot.dig(block, true, face) : bot.dig(block, true),
          new Promise((_resolve, reject) => { timer = setTimeout(() => { try { bot.stopDigging() } catch {} reject(new Error(`the server didn't confirm breaking ${block.name}`)) }, limit) })
        ])
      } finally {
        clearTimeout(timer)
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    checkAborted(signal)
    await sleep(settleMs, signal)
    // the original block sent back and nothing since: give a late air update a moment more
    if (echoOnly()) await sleep(500, signal)
  } finally {
    actScope.dispose()
  }
  // A refusal is the old block coming back and staying. Some servers (NeoForge) echo the block
  // when digging starts and then send air, so only the last update counts (onChange resets on air).
  if (echoOnly() || (refused !== null && !isReplaceable(bot.blockAt(pos)?.name ?? 'air'))) {
    try { (bot.world as any).setBlockStateId(pos, refused) } catch {}
    throw new DigRefusedError(block.name)
  }
}
