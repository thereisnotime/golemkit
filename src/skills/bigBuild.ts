// Big builds in creative: a blueprint of tens of thousands of blocks built section by section
// through construction's build (its ordering, placement planner, flying and quality check), with
// the progress kept in storage so a restart, a preemption or a disconnect resumes at the next
// section. Creative only: items come from the creative inventory (cleared and refilled per
// section), the bot flies, nothing is gathered. In survival it refuses and says how many blocks
// it would need. The pure parts are in bigBuildPlan.ts.
import type { ActionContext, ActionResult } from '../core/index.ts'
import { ok, fail, checkAborted, fmtPos, travel } from '../core/index.ts'
import { vec } from './world.ts'
import { rotate, placeCells, bounds, solidCells, diffCells, resolveRoles, type Blueprint, type Facing, type Pos, type WorldCell } from './blueprint.ts'
import { buildStructure, ownBlocks } from './construction.ts'
import { isCreative, takeFromCreative, clearCreativeSlots, cruiseTo } from './creative.ts'
import { planSections, inSection, creativeRestock, nextSection, percentDone, type BigBuildState, type Section } from './bigBuildPlan.ts'

type Ctx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player'>

export interface BigBuildOptions {
  /** Storage key for the progress (one big build per key). */
  key: string
  maxBlocks?: number
  /** Called after each section with the percent done; return text to whisper, or nothing. */
  progress?: (pct: number, st: BigBuildState) => void
  /** Attempts per section while it keeps making progress (default 4). */
  attempts?: number
  /** Items kept in the inventory when clearing slots. */
  keep?: RegExp
}

/** The progress of a big build (storage). */
export function bigBuildState (agent: Ctx['agent'], key: string): BigBuildState | undefined {
  return agent.storage.get<BigBuildState | undefined>(key)
}

/** The world cells of a blueprint at a spot, and its sections. */
export function bigBuildPlan (bp: Blueprint, origin: Pos, facing: Facing, maxBlocks?: number): { cells: WorldCell[], sections: Section[], turned: Blueprint } {
  const turned = rotate(bp, facing)
  const cells = placeCells(turned, origin)
  return { turned, cells, sections: planSections(cells, { maxBlocks }) }
}

const blockAt = (ctx: Ctx, p: Pos) => ctx.bot.blockAt(vec(ctx.bot, p.x, p.y, p.z))?.name

/** Fills the inventory for what a section still needs (creative): clears other slots, takes the rest. */
async function restock (ctx: Ctx, todo: WorldCell[], roles: ReturnType<typeof resolveRoles>, keep?: RegExp): Promise<string> {
  const { bot, signal } = ctx
  const need: Record<string, number> = {}
  for (const c of solidCells(todo)) { const item = roles[c.role]?.item; if (item) need[item] = (need[item] ?? 0) + 1 }
  const slots = bot.inventory.slots.map(s => (s ? { name: s.name, count: s.count } : null))
  const plan = creativeRestock(slots, need, { keep })
  if (plan.clear.length) await clearCreativeSlots(bot, signal, plan.clear)
  if (Object.keys(plan.take).length) {
    const r = await takeFromCreative(bot, signal, plan.take)
    if (r.error) return r.error
    if (r.unknown.length) return `unknown items: ${r.unknown.join(', ')}`
  }
  return ''
}

/**
 * Builds a blueprint at a spot in sections (creative only), resuming from storage. Each section
 * is a normal build limited to the section's cells; a section that stops short is tried again
 * (with a fresh stock) while it keeps placing blocks. After the last one every section is checked
 * against the world once more and sections with blocks missing are built again.
 */
export async function buildBig (ctx: Ctx, bp: Blueprint, origin: Pos, facing: Facing, o: BigBuildOptions): Promise<ActionResult> {
  const { bot, agent, signal, log } = ctx
  const { cells, sections, turned } = bigBuildPlan(bp, origin, facing, o.maxBlocks)
  const blocks = solidCells(cells).length
  if (!isCreative(bot)) return fail(`I build the ${bp.name} only in creative: put me in creative, or I'd need ~${blocks} blocks`)
  let st = bigBuildState(agent, o.key)
  const same = st && st.name === bp.name && st.origin.x === origin.x && st.origin.y === origin.y && st.origin.z === origin.z && st.facing === facing && st.sections === sections.length
  if (!st || !same) {
    st = { name: bp.name, origin, facing, sections: sections.length, done: [], startedAt: Date.now() }
    agent.storage.set(o.key, st)
  }
  const state = st
  const save = () => agent.storage.set(o.key, state)
  const roles = resolveRoles(turned, {})
  const box = bounds(turned, origin)
  const own = ownBlocks(agent)
  const remaining = (s: Section) => diffCells(cells.filter(c => inSection(s, c)), p => blockAt(ctx, p), roles, agent.canDig, p => own.has(p))

  // get there first (a flight; the pathfinder if that fails)
  const centre = { x: Math.floor((box.min.x + box.max.x) / 2), y: box.max.y + 2, z: Math.floor((box.min.z + box.max.z) / 2) }
  if (Math.hypot(bot.entity.position.x - centre.x, bot.entity.position.z - centre.z) > 48) {
    const flown = await cruiseTo(bot, vec(bot, centre.x + 0.5, Math.min(300, origin.y + 20), centre.z + 0.5), signal).catch(e => { checkAborted(signal); return false })
    if (!flown) await travel(bot, { x: centre.x, z: centre.z }, signal, { range: 8 }).catch(e => { checkAborted(signal); log.debug('big build: travel', { error: (e as Error).message }) })
  }

  const attempts = Math.max(1, o.attempts ?? 4)
  const runSection = async (s: Section): Promise<string | null> => {
    let before = Infinity
    for (let a = 0; a < attempts; a++) {
      checkAborted(signal)
      const diff = remaining(s)
      const left = solidCells([...diff.place, ...diff.dig]).length
      if (!left && !diff.clear.length) return null
      if (left >= before) return `section ${s.index + 1}/${sections.length} stopped at ${left} blocks to go`
      before = left
      const stockErr = await restock(ctx, [...diff.place, ...diff.dig], roles, o.keep)
      if (stockErr) return `creative inventory: ${stockErr}`
      const r = await buildStructure(ctx, { template: bp.name, blueprint: bp, x: origin.x, y: origin.y, z: origin.z, facing, gather: false, path: false, only: c => inSection(s, c) })
      log.info('big build: section', { name: bp.name, section: s.index, of: sections.length, ok: r.ok, result: r.message.slice(0, 200) })
      if (r.ok) return null
      if (/protected area|too close to spawn|won't build|may not dig/.test(r.message)) return r.message
    }
    const left = solidCells([...remaining(s).place]).length
    return left ? `section ${s.index + 1}/${sections.length}: ${left} blocks still missing after ${attempts} tries` : null
  }

  const report = () => {
    const pct = percentDone(sections, state.done)
    o.progress?.(pct, state)
    return pct
  }
  for (let i = nextSection(state); i >= 0; i = nextSection(state)) {
    checkAborted(signal)
    const s = sections[i]!
    const err = await runSection(s)
    if (err) {
      save()
      return fail(`built ${percentDone(sections, state.done)}% of the ${bp.name} at ${fmtPos(origin)} (${state.done.length}/${sections.length} sections): ${err}. Calling it again resumes`, { sections: sections.length, done: state.done.length })
    }
    state.done.push(i)
    save()
    report()
  }
  // the whole thing once more: a section a player or a creeper changed since gets built again
  const redo: number[] = []
  for (const s of sections) {
    checkAborted(signal)
    const d = remaining(s)
    if (solidCells([...d.place, ...d.dig]).length) redo.push(s.index)
  }
  for (const i of redo) {
    const err = await runSection(sections[i]!)
    if (err) log.info('big build: recheck left blocks missing', { section: i, error: err })
  }
  let missing = 0
  for (const s of sections) missing += solidCells([...remaining(s).place]).length
  state.finishedAt = Date.now()
  save()
  const hours = Math.round(((state.finishedAt - state.startedAt) / 3_600_000) * 10) / 10
  const note = missing ? `; ${missing} blocks could not be placed` : ''
  return ok(`built the ${bp.name} at ${fmtPos(origin)} facing ${facing}: ${blocks - missing}/${blocks} blocks in ${sections.length} sections, ${hours} h${note}`, { blocks, missing, sections: sections.length })
}
