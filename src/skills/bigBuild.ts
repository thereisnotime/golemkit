// Big builds in creative: a blueprint of tens of thousands of blocks built section by section
// through construction's build (its ordering, placement planner, flying and quality check), with
// the progress kept in storage so a restart, a preemption or a disconnect resumes at the next
// section. Creative only: items come from the creative inventory (cleared and refilled per
// section), the bot flies, nothing is gathered. In survival it refuses and says how many blocks
// it would need. Every big build is a build job (buildJobPlan.ts, buildJobStore.ts): the job
// keeps the sections, which are done, timings, the owner's pause, skips and swaps, a changed
// design and the cells players built, and upkeep runs the final recheck again later. The pure
// parts are in bigBuildPlan.ts and buildJobPlan.ts.
import type { ActionContext, ActionResult } from '../core/index.ts'
import { ok, fail, checkAborted, fmtPos, travel } from '../core/index.ts'
import { vec } from './world.ts'
import { rotate, placeCells, bounds, solidCells, diffCells, resolveRoles, roleAccepts, isNaturalBlock, type Blueprint, type Facing, type Pos, type WorldCell } from './blueprint.ts'
import { buildStructure, ownBlocks } from './construction.ts'
import { isCreative, takeFromCreative, clearCreativeSlots, cruiseTo, flyNear, lastFlight } from './creative.ts'
import { planSections, creativeRestock } from './bigBuildPlan.ts'
import { clearCells, clearBands } from './groupBuildPlan.ts'
import { strayVehicles } from './siteEntitiesPlan.ts'
import { soakAround } from './placement.ts'
import {
  newJob, designPrint, upkeepStuck, sameTarget, archive, nextJobSection, sectionOf, designOf, swapsFor, swapBlueprint, jobProgress,
  type BuildJob, type JobSection, type KnobValues
} from './buildJobPlan.ts'
import { loadJobs, saveJobs, updateJob, jobById, resolveDesign } from './buildJobStore.ts'

type Ctx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player'>

export interface BigBuildOptions {
  /** Who resumes the job later (build_job resume): 'palace', 'library'. */
  kind: string
  /** The generated design it comes from and its knob values (build_job change re-makes it). */
  generator?: string
  knobs?: KnobValues
  /** Kind-specific facts kept with the job (the palace's site). */
  meta?: Record<string, unknown>
  maxBlocks?: number
  /** Called after each section with the percent done. */
  progress?: (pct: number, job: BuildJob) => void
  /** Attempts per section while it keeps making progress (default 4). */
  attempts?: number
  /** Items kept in the inventory when clearing slots. */
  keep?: RegExp
  /** 'upkeep': only the final recheck, on a finished job (jobId), repairing what is missing or wrong. */
  mode?: 'build' | 'upkeep'
  jobId?: string
}

/** The world cells of a blueprint at a spot, and its sections. */
export function bigBuildPlan (bp: Blueprint, origin: Pos, facing: Facing, maxBlocks?: number): { cells: WorldCell[], sections: JobSection[], turned: Blueprint } {
  const turned = rotate(bp, facing)
  const cells = placeCells(turned, origin)
  return { turned, cells, sections: planSections(cells, { maxBlocks }) }
}

export interface ClearPlan {
  /** Air cells, same size and facing as the design, no site prep. */
  bp: Blueprint
  cells: WorldCell[]
  /** "x,y,z" -> the design's role, where the design wants a block (natural ground there is dug, the build puts the block back). */
  was: Map<string, string>
  roles: ReturnType<typeof resolveRoles>
}

/**
 * The site clearing of a build (groupBuildPlan.clearCells): a blueprint of air cells (the design's
 * air and the natural ground over the design) and its world cells. Built with buildCells like any
 * section (clearJob): construction's clear pass digs them top-down.
 */
export function clearPlan (turned: Blueprint, origin: Pos): ClearPlan {
  const roles = resolveRoles(turned, {})
  // a role that takes natural ground as it is (a footing) is not dug out
  const keep = (c: { role: string }) => !!roles[c.role] && (roleAccepts(roles[c.role]!, 'dirt') || roleAccepts(roles[c.role]!, 'stone'))
  const local = clearCells(turned.cells, turned.height - 1, keep)
  const bp: Blueprint = { ...turned, site: 'here', cells: local.map(c => ({ x: c.x, y: c.y, z: c.z, role: 'air' })) }
  const cells = placeCells(bp, origin)
  const was = new Map<string, string>()
  local.forEach((c, i) => { if (c.was) was.set(key(cells[i]!), c.was) })
  return { bp, cells, was, roles }
}

/**
 * A clearing job for some of a clear plan's cells: only natural blocks are dug (never the bot's
 * own work, a player's, or a block of the design already right in its cell), so clearing over a
 * part already built takes nothing of it away.
 */
export function clearJob (ctx: Ctx, plan: ClearPlan, o: { label: string, origin: Pos, facing: Facing, cells: WorldCell[], marks: Set<string>, attempts?: number, keep?: RegExp, ownerOrdered?: boolean }): CellsJob {
  const leave = (p: Pos) => {
    if (o.marks.has(key(p))) return true
    const n = blockAt(ctx, p)
    if (!n) return true
    if (n === 'water' || n === 'lava') return false
    // an owner ordered the build here: what's on the site goes too (other players' blocks are marked)
    if (!isNaturalBlock(n) && !o.ownerOrdered) return true
    const role = plan.was.get(key(p))
    return !!role && !!plan.roles[role] && roleAccepts(plan.roles[role]!, n)
  }
  // owner-ordered: what isn't left counts as the job's, or the clear pass treats a non-natural
  // block (an old wall, sea lanterns) as someone else's and leaves it standing
  const owns = o.ownerOrdered ? (p: Pos) => !leave(p) : () => false
  return { label: o.label, bp: plan.bp, roles: plan.roles, origin: o.origin, facing: o.facing, cells: o.cells, marks: o.marks, owns, leave, attempts: o.attempts ?? 4, ...(o.keep ? { keep: o.keep } : {}) }
}

export const blockAt = (ctx: Ctx, p: Pos) => ctx.bot.blockAt(vec(ctx.bot, p.x, p.y, p.z))?.name
const key = (p: Pos) => `${p.x},${p.y},${p.z}`

/** Fills the inventory for what a section still needs (creative): clears other slots, takes the rest. */
async function restock (ctx: Ctx, todo: WorldCell[], roles: ReturnType<typeof resolveRoles>, keep?: RegExp): Promise<{ error: string, unknown: string[] }> {
  const { bot, signal } = ctx
  const need: Record<string, number> = {}
  for (const c of solidCells(todo)) { const item = roles[c.role]?.item; if (item) need[item] = (need[item] ?? 0) + 1 }
  const slots = bot.inventory.slots.map(s => (s ? { name: s.name, count: s.count } : null))
  const plan = creativeRestock(slots, need, { keep })
  if (plan.clear.length) await clearCreativeSlots(bot, signal, plan.clear)
  if (Object.keys(plan.take).length) {
    const r = await takeFromCreative(bot, signal, plan.take)
    if (r.error) return { error: r.error, unknown: [] }
    // an item the creative menu doesn't have (a design's water cells: "water" is no item): only its own cells wait
    return { error: '', unknown: r.unknown }
  }
  return { error: '', unknown: [] }
}

/** Cells to build with everything the section builder needs (a big build's section, a group unit). */
export interface CellsJob {
  /** "section 3/20", "unit 5/60": for the messages. */
  label: string
  /** The blueprint as built (swaps applied) and its roles (rotated). */
  bp: Blueprint
  roles: ReturnType<typeof resolveRoles>
  origin: Pos
  facing: Facing
  cells: WorldCell[]
  /** Cells a player was seen building: never dug. */
  marks: Set<string>
  /** Blocks in these cells that belong to the job (may be replaced). */
  owns: (p: Pos) => boolean
  /** Cells left as they are (default: the marks); a clearing job leaves everything but natural ground. */
  leave?: (p: Pos) => boolean
  attempts: number
  keep?: RegExp
}

/** What is left in a set of cells (only loaded ones with loadedOnly). */
export function cellsLeft (ctx: Ctx, j: CellsJob, loadedOnly = false) {
  const { bot, agent } = ctx
  const own = ownBlocks(agent)
  const cells = loadedOnly ? j.cells.filter(c => bot.blockAt(vec(bot, c.x, c.y, c.z)) !== null) : j.cells
  const leave = j.leave ?? ((p: Pos) => j.marks.has(key(p)))
  const d = diffCells(cells, p => blockAt(ctx, p), j.roles, agent.canDig, p => (!j.leave && own.has(p)) || j.owns(p), leave)
  // creative: water or lava where the design wants air is work too (construction fills and digs it)
  if (isCreative(bot) && agent.canDig) {
    const wet = d.done.filter(c => (c.role === 'air' || c.passive) && /^(water|lava)$/.test(blockAt(ctx, c) ?? '') && !leave(c))
    if (wet.length) { const w = new Set(wet); d.done = d.done.filter(c => !w.has(c)); for (const w of wet) d.clear.push(w) }
  }
  return d
}

/** Blocks to place or dig, and cells to clear (a changed design wants air where the job built before). */
export const todoCount = (d: ReturnType<typeof cellsLeft>) => solidCells([...d.place, ...d.dig]).length + d.clear.length

/** Breaks empty boats and minecarts standing in the job's cells (creative: one hit, no drop). */
export async function breakStrayVehicles (ctx: Ctx, j: CellsJob, keys: Set<string> = new Set(j.cells.map(key))): Promise<void> {
  const { bot, signal, log } = ctx
  if (!isCreative(bot) || !bot.entity) return
  const seen = Object.values(bot.entities ?? {}).filter(e => e && e !== bot.entity && (e as any).isValid !== false && e.position)
    .map(e => ({ id: e.id, name: e.name ?? '', x: e.position.x, y: e.position.y, z: e.position.z, riders: (e as any).passengers?.length ?? 0 }))
  const rails = new Set(j.cells.filter(c => /(^|_)rail$/.test(j.roles[c.role]?.item ?? '')).map(key))
  for (const s of strayVehicles(seen, p => keys.has(key(p)) && !j.marks.has(key(p)), p => rails.has(key(p)) || rails.has(key({ ...p, y: p.y - 1 })))) {
    checkAborted(signal)
    const e = bot.entities[s.id]
    if (!e) continue
    if (bot.entity.position.distanceTo(e.position) > 4) await flyNear(bot, e.position.offset(0, 1.5, 0), signal).catch(() => { checkAborted(signal) })
    if (!bot.entities[s.id] || bot.entity.position.distanceTo(e.position) > 4.5) { log.info('big build: could not reach a stray vehicle', { name: s.name, at: fmtPos(e.position) }); continue }
    await bot.lookAt(e.position, true)
    bot.attack(e)
    log.info('big build: broke a stray vehicle on the site', { name: s.name, at: fmtPos(e.position) })
  }
}

/** Sponge rounds one drain tries before it leaves the rest for the next pass. */
const DRAIN_ROUNDS = 12

/**
 * Water standing where the design wants air (melted ice running into a room): construction's
 * build takes water for air and calls the part complete, so it is soaked up here, nearest
 * first, a sponge at a time (creative). Returns the sponges placed.
 */
async function drainWater (ctx: Ctx, j: CellsJob, keys: Set<string>): Promise<number> {
  const { bot, signal, log, agent } = ctx
  const skip = new Set<string>()
  let total = 0
  for (let round = 0; round < DRAIN_ROUNDS; round++) {
    checkAborted(signal)
    const me = bot.entity.position
    const wet = cellsLeft(ctx, j).clear.filter(c => blockAt(ctx, c) === 'water' && !skip.has(key(c)))
      .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y, a.z - me.z) - Math.hypot(b.x - me.x, b.y - me.y, b.z - me.z))
    const t = wet[0]
    if (!t) break
    if (Math.hypot(t.x + 0.5 - me.x, t.y - me.y, t.z + 0.5 - me.z) > 3) await flyNear(bot, vec(bot, t.x + 0.5, t.y + 1, t.z + 0.5), signal).catch(() => { checkAborted(signal) })
    const n = await soakAround(bot, signal, p => keys.has(key(p)) && !j.marks.has(key(p)) && !agent.protectedAreas.isProtected(p), log)
    total += n
    if (!n) skip.add(key(t))
  }
  if (total) log.info('big build: drained standing water', { part: j.label, sponges: total })
  return total
}

/**
 * Builds a set of cells with construction's build, from a fresh creative stock each try, while
 * each try makes progress (at most j.attempts). Null when nothing is left, else why it stopped.
 */
export async function buildCells (ctx: Ctx, j: CellsJob): Promise<string | null> {
  const { signal, log } = ctx
  const keys = new Set(j.cells.map(key))
  let before = Infinity
  const cannot = new Set<string>()
  const note = () => (cannot.size ? ` (${[...cannot].join(', ')}: not in the creative menu, left)` : '')
  for (let a = 0; a < j.attempts; a++) {
    checkAborted(signal)
    // a boat left in the design's cells: the clearing reads blocks and never sees it
    await breakStrayVehicles(ctx, j, keys)
    let diff = cellsLeft(ctx, j)
    if (isCreative(ctx.bot) && diff.clear.some(c => blockAt(ctx, c) === 'water') && await drainWater(ctx, j, keys)) diff = cellsLeft(ctx, j)
    const left = todoCount(diff)
    if (!left && !diff.clear.length) return null
    if (left >= before) return `${j.label} stopped at ${left} blocks to go${note()}`
    before = left
    const stock = await restock(ctx, [...diff.place, ...diff.dig], j.roles, j.keep)
    if (stock.error) return `creative inventory: ${stock.error}`
    const fresh = stock.unknown.filter(i => !cannot.has(i))
    for (const i of fresh) cannot.add(i)
    if (fresh.length) log.info('big build: not in the creative menu, building the rest', { part: j.label, items: fresh.join(', ') })
    const placeable = (c: WorldCell) => keys.has(key(c)) && !(cannot.size && cannot.has(j.roles[c.role]?.item ?? ''))
    const r = await buildStructure(ctx, { template: j.bp.name, blueprint: j.bp, x: j.origin.x, y: j.origin.y, z: j.origin.z, facing: j.facing, gather: false, path: false, only: placeable, foreign: j.leave ?? (p => j.marks.has(key(p))), owned: j.owns, skipBlocked: true })
    log.info('big build: section', { name: j.bp.name, part: j.label, ok: r.ok, result: r.message.slice(0, 200) })
    if (r.ok) return null
    if (/protected area|too close to spawn|won't build|may not dig/.test(r.message)) return r.message
  }
  const left = solidCells([...cellsLeft(ctx, j).place]).length
  return left ? `${j.label}: ${left} blocks still missing after ${j.attempts} tries${note()}` : null
}

/** Gets near a build first when it is far: a flight, the pathfinder if that fails. */
export async function flyToBuild (ctx: Ctx, box: { min: Pos, max: Pos }, origin: Pos): Promise<void> {
  const { bot, signal, log } = ctx
  const centre = { x: Math.floor((box.min.x + box.max.x) / 2), y: box.max.y + 2, z: Math.floor((box.min.z + box.max.z) / 2) }
  if (Math.hypot(bot.entity.position.x - centre.x, bot.entity.position.z - centre.z) <= 48) return
  const high = Math.min(300, Math.max(origin.y, box.max.y) + 20)
  let flown = await cruiseTo(bot, vec(bot, centre.x + 0.5, high, centre.z + 0.5), signal).catch(() => { checkAborted(signal); return false })
  // creative never walks there (Gex sat 65 blocks out with the pathfinder stuck): straight up
  // into open air first, then the cruise again, then a plain flight
  if (!flown && isCreative(bot)) {
    log.info('big build: flight to the site failed, going up and trying again', { from: `${Math.floor(bot.entity.position.x)} ${Math.floor(bot.entity.position.y)} ${Math.floor(bot.entity.position.z)}`, flight: lastFlight })
    const me = bot.entity.position
    await flyNear(bot, vec(bot, me.x, Math.min(300, Math.max(me.y, high) + 4), me.z), signal).catch(() => { checkAborted(signal) })
    flown = await cruiseTo(bot, vec(bot, centre.x + 0.5, high, centre.z + 0.5), signal).catch(() => { checkAborted(signal); return false }) ||
      await flyNear(bot, vec(bot, centre.x + 0.5, high, centre.z + 0.5), signal).catch(() => { checkAborted(signal); return false })
    if (!flown) log.info('big build: still no flight to the site', { flight: lastFlight })
    return
  }
  if (!flown) await travel(bot, { x: centre.x, z: centre.z }, signal, { range: 8 }).catch(e => { checkAborted(signal); log.debug('big build: travel', { error: (e as Error).message }) })
}

/** The job for this build: the active one for the same target, else a new one (an active job for another target is stopped). */
function jobFor (ctx: Ctx, bp: Blueprint, origin: Pos, facing: Facing, o: BigBuildOptions): BuildJob {
  const { agent, log } = ctx
  let reg = loadJobs(agent)
  const now = Date.now()
  const target = { name: bp.name, origin, facing }
  const plan0 = () => bigBuildPlan(bp, origin, facing, o.maxBlocks).sections
  // the box (the watcher's area) and the section size (build_job change) go with the job
  const meta = { ...o.meta, box: bounds(rotate(bp, facing), origin), ...(o.maxBlocks ? { maxBlocks: o.maxBlocks } : {}) }
  let job = reg.active && sameTarget(reg.active, target) ? reg.active : undefined
  if (job) {
    let changed = false
    if (!job.plan) {
      // a migrated job: the boxes from the blueprint; the done list holds while the count matches
      const plan = plan0()
      if (job.sections && plan.length !== job.sections) {
        log.info('big build: section count changed, starting the plan over (built blocks still count)', { was: job.sections, now: plan.length })
        job = { ...job, done: [], skipped: [] }
      }
      job = { ...job, plan, sections: plan.length }
      changed = true
    }
    // a changed design keeps the box build_job change worked out
    const merged = { ...job.meta, ...meta, ...(job.meta?.box ? { box: job.meta.box } : {}) }
    if (JSON.stringify(merged) !== JSON.stringify(job.meta ?? {})) { job = { ...job, meta: merged }; changed = true }
    if (o.generator && !job.generator) { job = { ...job, generator: o.generator }; changed = true }
    if (o.knobs && !job.designs?.length) { job = { ...job, designs: [o.knobs] }; changed = true }
    if (job.kind !== o.kind) { job = { ...job, kind: o.kind }; changed = true }
    if (changed) { reg = { ...reg, active: job }; saveJobs(agent, reg) }
    return job
  }
  if (reg.active) {
    log.info('big build: another job was active, stopping it', { id: reg.active.id })
    reg = archive(reg, { ...reg.active, status: 'stopped', stoppedAt: now, current: undefined })
  }
  // a new job digs its site out first (top-down) before the sections; a job from before keeps its plan
  job = newJob({ name: bp.name, kind: o.kind, origin, facing, plan: plan0(), now, ...(o.generator ? { generator: o.generator } : {}), ...(o.knobs ? { knobs: o.knobs } : {}), meta: { ...meta, clearFirst: true } })
  saveJobs(agent, { ...reg, active: job })
  return job
}

/**
 * Builds a blueprint at a spot in sections (creative only), as a build job resumed from storage.
 * Each section is a normal build limited to the section's cells; a section that stops short is
 * tried again (with a fresh stock) while it keeps placing blocks. Between sections it re-reads
 * the job: a pause or stop ends the run, skips, swaps and a changed design take effect. After
 * the last one every section is checked against the world once more and sections with blocks
 * missing are built again. Cells a player was seen building are left alone throughout.
 */
export async function buildBig (ctx: Ctx, bp: Blueprint, origin: Pos, facing: Facing, o: BigBuildOptions): Promise<ActionResult> {
  const { bot, agent, signal, log } = ctx
  const upkeep = o.mode === 'upkeep'
  const blocksAll = solidCells(placeCells(rotate(bp, facing), origin)).length
  if (!isCreative(bot)) return fail(`I build the ${bp.name} only in creative: put me in creative, or I'd need ~${blocksAll} blocks`)
  const first = upkeep ? (o.jobId ? jobById(agent, o.jobId) : undefined) : jobFor(ctx, bp, origin, facing, o)
  if (!first) return fail('no such build job')
  if (!upkeep && first.status === 'paused') return fail(`the ${bp.name} is paused at ${first.done.length}/${first.sections} sections; build_job resume goes on`, { paused: true })
  const id = first.id
  const fresh = () => jobById(agent, id)

  // designs (a changed design keeps built sections on the old one), swaps per section, cells per section
  const designCache = new Map<number, Blueprint>()
  const designBp = (job: BuildJob, d: number): Blueprint => {
    let b = designCache.get(d)
    if (!b) {
      const knobs = job.designs?.[d]
      b = ((job.designs?.length ?? 0) > 1 && job.generator && knobs ? resolveDesign(agent, job.generator, knobs) : null) ?? bp
      designCache.set(d, b)
    }
    return b
  }
  const variantCache = new Map<string, { bp: Blueprint, roles: ReturnType<typeof resolveRoles> }>()
  const variant = (job: BuildJob, s: JobSection) => {
    const swaps = swapsFor(job, s.index)
    const k = `${designOf(s)}|${JSON.stringify(swaps)}`
    let v = variantCache.get(k)
    if (!v) {
      const vb = swapBlueprint(designBp(job, designOf(s)), swaps)
      v = { bp: vb, roles: resolveRoles(rotate(vb, facing), {}) }
      variantCache.set(k, v)
    }
    return v
  }
  let groupsKey = ''
  let groups = new Map<number, WorldCell[]>()
  const sectionCells = (job: BuildJob, s: JobSection): WorldCell[] => {
    const plan = job.plan ?? []
    const k = plan.map(x => `${x.y0},${x.y1},${x.x0},${x.x1},${designOf(x)}`).join('|')
    if (k !== groupsKey) {
      groupsKey = k
      groups = new Map()
      for (const d of new Set(plan.map(designOf))) {
        for (const c of placeCells(rotate(designBp(job, d), facing), origin)) {
          const i = sectionOf(plan, c)
          if (i < 0 || designOf(plan[i]!) !== d) continue
          let g = groups.get(i)
          if (!g) groups.set(i, g = [])
          g.push(c)
        }
      }
    }
    return groups.get(s.index) ?? []
  }
  // strict (an owner's word): nothing in the box is kept for players
  const marksOf = (job: BuildJob) => new Set(job.strict ? [] : job.playerMade ?? [])
  // the bot remembers only its last few thousand blocks; in the job's own cells a block of the
  // design's materials is the job's too unless the watcher saw a player put it there (so a changed
  // design, or upkeep long after, can take out what the job built where it is no longer wanted)
  const jobOwns = (job: BuildJob, s: JobSection) => {
    const roles = variant(job, s).roles
    const marks = marksOf(job)
    // strict: any block in the job's cells is the job's to replace or dig (protected ground aside)
    if (job.strict) return (p: Pos) => !ctx.agent.protectedAreas.isProtected(p)
    return (p: Pos) => {
      if (marks.has(key(p))) return false
      const n = blockAt(ctx, p)
      return !!n && Object.values(roles).some(r => roleAccepts(r, n))
    }
  }
  const cellsJob = (job: BuildJob, s: JobSection): CellsJob => {
    const v = variant(job, s)
    return { label: `section ${s.index + 1}/${job.plan?.length ?? job.sections}`, bp: v.bp, roles: v.roles, origin, facing, cells: sectionCells(job, s), marks: marksOf(job), owns: jobOwns(job, s), attempts, ...(o.keep ? { keep: o.keep } : {}) }
  }
  const remaining = (job: BuildJob, s: JobSection, loadedOnly = false) => cellsLeft(ctx, cellsJob(job, s), loadedOnly)

  // get there first (a flight; the pathfinder if that fails)
  await flyToBuild(ctx, bounds(rotate(bp, facing), origin), origin)

  const attempts = Math.max(1, o.attempts ?? 4)
  const runSection = (job: BuildJob, s: JobSection): Promise<string | null> => buildCells(ctx, cellsJob(job, s))

  if (!upkeep && first.meta?.clearFirst && !first.meta.cleared) {
    // the site first, top-down: the bot always digs at the open surface, never builds in a tunnel
    // under a hillside. The world says what is left, so a resumed run skips the bands already dug.
    const clear = clearPlan(rotate(bp, facing), origin)
    const marks = marksOf(first)
    const bands = clearBands(clear.cells)
    for (const [k, [y0, y1]] of bands.entries()) {
      checkAborted(signal)
      const cells = clear.cells.filter(c => c.y >= y0 && c.y <= y1)
      const err = await buildCells(ctx, clearJob(ctx, clear, { label: `clearing ${k + 1}/${bands.length}`, origin, facing, cells, marks, attempts: 2, ...(o.keep ? { keep: o.keep } : {}) }))
      if (err) log.info('big build: clearing left blocks', { band: k, error: err.slice(0, 160) })
    }
    updateJob(agent, id, j => ({ ...j, meta: { ...j.meta, cleared: true } }))
  }

  if (!upkeep) {
    for (;;) {
      checkAborted(signal)
      const job = fresh()
      if (!job) return fail(`the ${bp.name} job is gone`)
      if (job.status === 'paused') return fail(`the ${bp.name} is paused at ${job.done.length}/${job.plan?.length ?? job.sections} sections`, { paused: true })
      if (job.status === 'stopped') return fail(`the ${bp.name} was stopped at ${job.done.length}/${job.plan?.length ?? job.sections} sections`, { stopped: true })
      const i = nextJobSection(job)
      if (i < 0 || !job.plan?.[i]) break
      const s = job.plan[i]!
      updateJob(agent, id, j => ({ ...j, current: i }))
      const t0 = Date.now()
      const before = todoCount(remaining(job, s))
      let err = await runSection(job, s)
      const after = fresh() ?? job
      const left = todoCount(remaining(after, s))
      // a few blocks the server won't take (an entity in the cell, a refused spot) don't hold the
      // whole build: the section counts as done with those left as missing, and the final recheck
      // and upkeep try them again (Gex looped on section 6 for 4 refused snow blocks)
      if (err && !/protected area|too close to spawn|won't build|may not dig|creative inventory/.test(err) && left <= Math.max(16, Math.ceil(before * 0.02))) {
        log.info('big build: section left with a few blocks missing, moving on', { section: i, left, why: err.slice(0, 160) })
        err = null
      }
      const timing = { ms: Date.now() - t0, blocks: Math.max(0, before - left), at: Date.now() }
      const saved = updateJob(agent, id, j => ({
        ...j,
        current: undefined,
        timings: { ...j.timings, [i]: timing },
        missing: { ...j.missing, [i]: left },
        ...(err ? {} : { done: [...new Set([...j.done, i])].sort((a, b) => a - b) })
      }))
      if (err) {
        const p = saved ? jobProgress(saved, Date.now()) : null
        return fail(`built ${p?.pct ?? 0}% of the ${bp.name} at ${fmtPos(origin)} (${saved?.done.length ?? 0}/${saved?.plan?.length ?? 0} sections): ${err}. Calling it again resumes`, { sections: saved?.plan?.length, done: saved?.done.length })
      }
      if (saved) o.progress?.(jobProgress(saved, Date.now()).pct, saved)
    }
  }

  // a finished job with no section boxes yet (an adopted group build, a migrated job): worked out
  // from the blueprint now and kept, every section counted as built
  if (upkeep && first && !first.plan) {
    const plan = bigBuildPlan(bp, origin, facing, o.maxBlocks).sections
    updateJob(agent, id, j => (j.plan ? j : { ...j, plan, sections: plan.length, done: j.status === 'done' && (!j.done.length || j.sections !== plan.length) ? plan.map(s => s.index) : j.done, skipped: j.sections === plan.length ? j.skipped : [] }))
  }

  // the whole thing once more: a section a player or a creeper changed since gets built again
  // (upkeep: only what is loaded counts, so a far chunk is not taken for empty)
  const job = fresh()
  if (!job?.plan) return fail(`the ${bp.name} job is gone`)
  const plan = job.plan
  const skipped = new Set(job.skipped ?? [])
  let missingBefore = 0
  let checked = 0
  const redo: number[] = []
  for (const s of plan) {
    checkAborted(signal)
    if (skipped.has(s.index)) continue
    const d = remaining(job, s, upkeep)
    checked += solidCells([...d.done, ...d.place, ...d.dig, ...d.blocked]).length
    const n = todoCount(d)
    missingBefore += n
    if (n) redo.push(s.index)
    // what the recheck found, by kind, with a few cells: "x y z: have -> want"
    if (n && upkeep) {
      const show = (cs: readonly WorldCell[]) => cs.slice(0, 4).map(c => `${c.x} ${c.y} ${c.z}: ${blockAt(ctx, c) ?? '?'} -> ${c.role}`)
      log.info('big build: upkeep found', { section: s.index, place: solidCells(d.place).length, dig: solidCells(d.dig).length, clear: d.clear.length, blocked: d.blocked.length, place1: show(solidCells(d.place)), dig1: show(solidCells(d.dig)), clear1: show(d.clear) })
    }
  }
  // an upkeep cut short (a reload, a stop) goes on after the section it got through, then wraps round
  const cursor = upkeep ? job.upkeepCursor : undefined
  if (cursor !== undefined) redo.sort((a, b) => Number(a <= cursor) - Number(b <= cursor) || a - b)
  for (const i of redo) {
    const err = await runSection(fresh() ?? job, plan[i]!)
    if (err) log.info('big build: recheck left blocks missing', { section: i, error: err })
    if (upkeep) updateJob(agent, id, j => ({ ...j, upkeepCursor: i }))
  }
  const last = fresh() ?? job
  let missing = 0
  // counted like missingBefore (place, dig and clear), or what the pass couldn't dig or clear would count as repaired
  for (const s of plan) if (!skipped.has(s.index)) missing += todoCount(remaining(last, s, upkeep))
  const kept = last.strict ? 0 : last.playerMade?.length ?? 0
  if (upkeep) {
    const repaired = Math.max(0, missingBefore - missing)
    const design = designPrint(bp)
    updateJob(agent, id, j => ({ ...j, upkeepCursor: undefined, upkeep: { at: Date.now(), checked, missing: missingBefore, repaired, left: missing, kept, design, stuck: upkeepStuck(j.upkeep, missing, design) } }))
    return ok(`upkeep of the ${bp.name} at ${fmtPos(origin)}: checked ${checked} blocks, ${missingBefore} missing or wrong, repaired ${repaired}, ${missing} left${kept ? `, ${kept} player-made cells left alone` : ''}`, { checked, missing: missingBefore, repaired, left: missing, kept })
  }
  const finished = updateJob(agent, id, j => ({ ...j, status: 'done', finishedAt: Date.now(), current: undefined })) ?? last
  const hours = Math.round((((finished.finishedAt ?? Date.now()) - finished.startedAt) / 3_600_000) * 10) / 10
  const blocks = jobProgress(finished, Date.now()).total || blocksAll
  const note = missing ? `; ${missing} blocks could not be placed` : ''
  const keptNote = kept ? `; left ${kept} player-made cells alone` : ''
  return ok(`built the ${bp.name} at ${fmtPos(origin)} facing ${facing}: ${blocks - missing}/${blocks} blocks in ${plan.length} sections, ${hours} h${note}${keptNote}`, { blocks, missing, sections: plan.length })
}
