// Items an owner tosses to the bot: noticed, picked up, thanked for, eaten when needed. The
// decisions are in giftPlan.ts (pure); this is the Mineflayer glue.
//
// - watchGifts (pickup skill setup): an item that spawns where an owner's toss starts is a gift;
//   when the bot picks gifts up it says "got 5 bread, thanks" once the tosses stop.
// - takeDrops: from inside a shelter (the bunker and enclose waits, pickup_items while sealed in at
//   night) it digs the lid or opens a wall when that is safe, lets the items come in, closes up
//   again, eats a given meal when hungry, and otherwise says in plain words why not.
import type { Bot } from 'mineflayer'
import type { Entity } from 'prismarine-entity'
import type { Agent, Logger, Scope } from '../core/index.ts'
import { goals, sleep, checkAborted, isHostile, fmtPos } from '../core/index.ts'
import {
  tosserOf, giftStep, noteToss, noteCollected, dueThanks, shouldSay, pruneGifts, giftOwner, newGiftBook,
  countsOf, itemsText, eatGiftNow, SIDES, type GiftBook, type GiftDrop, type GiftStep, type ShelterKind, type NearMob
} from './giftPlan.ts'
import { droppedItemName, unreachableDrop } from './pickup.ts'
import { digBlock, placeAt, gotoWithin } from './world.ts'
import { fillerBlock } from './localMove.ts'
import { eatNow, fightFood } from './fight.ts'

const books = new WeakMap<object, GiftBook>()
const firstSeen = new WeakMap<object, Map<number, number>>()

/** The gift book of this agent (kept across reconnects; entity ids start over, so gifts are dropped then). */
export function giftBookOf (agent: object): GiftBook {
  let b = books.get(agent)
  if (!b) { b = newGiftBook(); books.set(agent, b) }
  return b
}

function droppedCount (e: Entity): number {
  try { return e.getDroppedItem()?.count ?? 1 } catch { return 1 }
}

/** Watches for owner tosses and thanks for what came in. Called from the pickup skill's setup. */
export function watchGifts (agent: Agent, bot: Bot, scope: Scope, log: Logger): void {
  const book = giftBookOf(agent)
  book.gifts.clear()
  const seen = new Map<number, number>()
  firstSeen.set(bot, seen)
  scope.on(bot, 'entitySpawn', (e: Entity) => {
    if (e.name !== 'item' || !e.position || !bot.entity) return
    const now = Date.now()
    seen.set(e.id, now)
    const players = Object.values(bot.players ?? {})
      .filter(p => p.entity && p.username !== bot.username)
      .map(p => ({ name: p.username, pos: p.entity.position, owner: agent.isOwner(p.username) }))
    const who = tosserOf(e.position, players)
    if (!who) return
    noteToss(book, e.id, who, now)
    log.debug(`${who} tossed an item at ${fmtPos(e.position)}`)
  })
  scope.on(bot, 'playerCollect', (collector: Entity, collected: Entity) => {
    if (!bot.entity || collector?.id !== bot.entity.id || !collected) return
    noteCollected(book, collected.id, droppedItemName(collected), droppedCount(collected), Date.now())
  })
  scope.on(bot, 'entityGone', (e: Entity) => {
    seen.delete(e.id)
    // collected ones are already out of the book; a gift that despawned or someone else took is just gone
    if (giftOwner(book, e.id)) scope.timeout(() => { book.gifts.delete(e.id) }, 500)
  })
  scope.interval(() => {
    const now = Date.now()
    pruneGifts(book, now)
    for (const t of dueThanks(book, now)) {
      log.info(`${t.text} (from ${t.owner})`)
      agent.say(t.text)
    }
  }, 1000)
}

/** Drop entities within `radius` the bot would take, as the planner sees them (given-up ones left out). */
export function dropsAround (bot: Bot, agent: object, radius: number, onlyGifts = false): GiftDrop[] {
  if (!bot.entity) return []
  const book = giftBookOf(agent)
  const seen = firstSeen.get(bot)
  const now = Date.now()
  const out: GiftDrop[] = []
  for (const e of Object.values(bot.entities ?? {})) {
    if (e.name !== 'item' || !e.position || e.position.distanceTo(bot.entity.position) > radius) continue
    if (unreachableDrop(bot, e, now)) continue
    const gift = giftOwner(book, e.id)
    if (onlyGifts && !gift) continue
    out.push({ id: e.id, item: droppedItemName(e), count: droppedCount(e), pos: e.position, ageMs: now - (seen?.get(e.id) ?? 0), gift })
  }
  return out
}

const solid = (bot: Bot, p: any) => bot.blockAt(p)?.boundingBox === 'block'

/** How the bot is closed in where it stands: sealed in a pit (lid flush with the ground), walled in, or not. */
export function shelterKindHere (bot: Bot): ShelterKind {
  try {
    const f = bot.entity.position.floored()
    const sidesAt = (dy: number) => SIDES.every(s => solid(bot, f.offset(s.dx, dy, s.dz)))
    if (!sidesAt(0) || !sidesAt(1) || !solid(bot, f.offset(0, 2, 0))) return 'none'
    return sidesAt(2) ? 'pit' : 'walls'
  } catch { return 'none' }
}

function threatsNear (bot: Bot, r = 24): NearMob[] {
  const me = bot.entity.position
  const out: NearMob[] = []
  for (const e of Object.values(bot.entities ?? {})) {
    if (e === bot.entity || !e.position || !isHostile(e)) continue
    const d = e.position.distanceTo(me)
    if (d <= r) out.push({ name: e.name ?? 'mob', dist: d })
  }
  return out
}

export interface TakeCtx { bot: Bot, agent: Agent, signal: AbortSignal, log: Logger }
export interface TakeResult { step: GiftStep, got: number, said?: string }

const invTotal = (bot: Bot) => bot.inventory.items().reduce((n, i) => n + i.count, 0)
const stillThere = (bot: Bot, ids: number[]) => ids.filter(id => !!bot.entities[id])

/** Waits until the drops are gone (picked up) or `ms` passes. */
async function waitGone (bot: Bot, ids: number[], ms: number, signal: AbortSignal): Promise<void> {
  const until = Date.now() + ms
  while (Date.now() < until && stillThere(bot, ids).length) await sleep(200, signal)
}

/** Puts a block back at `pos` (a lid or a wall cell); true when it is solid again. */
async function closeUp (ctx: TakeCtx, pos: any): Promise<boolean> {
  const { bot, signal, log } = ctx
  if (solid(bot, pos)) return true
  for (let i = 0; i < 3 && !solid(bot, pos); i++) {
    const filler = fillerBlock(bot)
    if (!filler) break
    try { await placeAt(bot, filler, pos, signal) } catch (e) { checkAborted(signal); log.debug('closing up failed', { at: fmtPos(pos), error: (e as Error).message }); await sleep(300, signal) }
  }
  return solid(bot, pos)
}

async function openCell (ctx: TakeCtx, pos: any): Promise<boolean> {
  const { bot, signal } = ctx
  const b = bot.blockAt(pos)
  if (!b || b.boundingBox !== 'block') return true
  try {
    const tool = (bot.pathfinder as any)?.bestHarvestTool?.(b)
    if (tool) await bot.equip(tool, 'hand').catch(() => {})
    await digBlock(bot, b, signal)
  } catch (e) { checkAborted(signal); return false }
  return !solid(bot, pos)
}

/**
 * Takes the drops around if it can (`onlyGifts`: only owner tosses). `shelter` overrides what it
 * reads from the blocks (the pillar action knows it is on a pillar). Says once a minute, per reason,
 * why an owner's gift can't be taken. Never walks off when sheltered.
 */
export async function takeDrops (ctx: TakeCtx, opts: { radius?: number, onlyGifts?: boolean, shelter?: ShelterKind, explain?: boolean, walk?: (ids: number[]) => Promise<number> } = {}): Promise<TakeResult> {
  const { bot, agent, signal, log } = ctx
  const drops = dropsAround(bot, agent, opts.radius ?? 8, opts.onlyGifts ?? false)
  const shelter = opts.shelter ?? shelterKindHere(bot)
  const step = giftStep({
    me: bot.entity.position, shelter, drops, threats: threatsNear(bot), health: bot.health ?? 20,
    inventoryFull: bot.inventory.emptySlotCount() === 0
  })
  const before = invTotal(bot)
  const f = bot.entity.position.floored()
  let said: string | undefined
  switch (step.kind) {
    case 'none': return { step, got: 0 }
    case 'wait': await waitGone(bot, step.ids, 2500, signal); break
    case 'walk': if (opts.walk) await opts.walk(step.ids); break
    case 'open_lid': {
      const lid = f.offset(0, 2, 0)
      if (!await openCell(ctx, lid)) { said = 'I tried to open the lid of my hole to get it but couldn\'t break it'; break }
      log.info(`opened the lid at ${fmtPos(lid)} for ${itemsText(countsOf(drops.filter(d => step.ids.includes(d.id))))}`)
      await waitGone(bot, step.ids, 3500, signal)
      if (!await closeUp(ctx, lid)) log.warn(`couldn't put the lid back at ${fmtPos(lid)}`)
      break
    }
    case 'open_wall': {
      const low = f.offset(step.side.dx, 0, step.side.dz)
      const high = low.offset(0, 1, 0)
      try {
        if (!await openCell(ctx, high) || !await openCell(ctx, low)) { said = 'I tried to open my wall to get it but couldn\'t break it'; break }
        log.info(`opened the wall at ${fmtPos(low)} for ${itemsText(countsOf(drops.filter(d => step.ids.includes(d.id))))}`)
        await gotoWithin(bot, new goals.GoalBlock(low.x, low.y, low.z), signal, 4000).catch(() => { checkAborted(signal) })
        await waitGone(bot, step.ids, 2500, signal)
        await gotoWithin(bot, new goals.GoalBlock(f.x, f.y, f.z), signal, 4000).catch(() => { checkAborted(signal) })
      } finally {
        if (!signal.aborted && bot.entity.position.floored().equals(f)) {
          const closed = await closeUp(ctx, low) && await closeUp(ctx, high)
          if (!closed) log.warn(`couldn't close the wall at ${fmtPos(low)} again`)
        }
      }
      break
    }
    case 'later': said = step.why; break
  }
  const got = Math.max(0, invTotal(bot) - before)
  // a gift that can't be had: say why, in plain words (once a minute for the same words)
  const gifts = drops.filter(d => d.gift && ('ids' in step) && step.ids.includes(d.id))
  if (said && gifts.length && opts.explain !== false && shouldSay(giftBookOf(agent), said, Date.now())) {
    const line = `can't take your ${itemsText(countsOf(gifts))} yet: ${said}`
    log.info(line)
    agent.say(line)
  }
  if (got) await eatIfNeeded(ctx)
  return { step, got, ...(said ? { said } : {}) }
}

/** Eats now when hungry or hurt with a low bar (giftPlan.eatGiftNow). */
export async function eatIfNeeded (ctx: TakeCtx): Promise<boolean> {
  const { bot, signal } = ctx
  if (!eatGiftNow({ food: bot.food ?? 20, health: bot.health ?? 20, hasFood: !!fightFood(bot) })) return false
  return eatNow(bot, signal)
}

/** Owner gifts lying within `radius`, for scores and the observation. */
export function giftsNear (bot: Bot, agent: object, radius = 16): GiftDrop[] {
  return dropsAround(bot, agent, radius, true)
}
