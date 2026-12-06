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
import { rotate, placeCells, bounds, solidCells, diffCells, resolveRoles, roleAccepts, type Blueprint, type Facing, type Pos, type WorldCell } from './blueprint.ts'
import { buildStructure, ownBlocks } from './construction.ts'
import { isCreative, takeFromCreative, clearCreativeSlots, cruiseTo } from './creative.ts'
import { planSections, creativeRestock } from './bigBuildPlan.ts'
import {
  newJob, sameTarget, archive, nextJobSection, sectionOf, designOf, swapsFor, swapBlueprint, jobProgress,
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

const blockAt = (ctx: Ctx, p: Pos) => ctx.bot.blockAt(vec(ctx.bot, p.x, p.y, p.z))?.name
const key = (p: Pos) => `${p.x},${p.y},${p.z}`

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
  job = newJob({ name: bp.name, kind: o.kind, origin, facing, plan: plan0(), now, ...(o.generator ? { generator: o.generator } : {}), ...(o.knobs ? { knobs: o.knobs } : {}), meta })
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
  const marksOf = (job: BuildJob) => new Set(job.playerMade ?? [])
  // the bot remembers only its last few thousand blocks; in the job's own cells a block of the
  // design's materials is the job's too unless the watcher saw a player put it there (so a changed
  // design, or upkeep long after, can take out what the job built where it is no longer wanted)
  const jobOwns = (job: BuildJob, s: JobSection) => {
    const roles = variant(job, s).roles
    const marks = marksOf(job)
    return (p: Pos) => {
      if (marks.has(key(p))) return false
      const n = blockAt(ctx, p)
      return !!n && Object.values(roles).some(r => roleAccepts(r, n))
    }
  }
  const remaining = (job: BuildJob, s: JobSection, loadedOnly = false) => {
    const own = ownBlocks(agent)
    const marks = marksOf(job)
    const cells = loadedOnly ? sectionCells(job, s).filter(c => bot.blockAt(vec(bot, c.x, c.y, c.z)) !== null) : sectionCells(job, s)
    const roles = variant(job, s).roles
    const owns = jobOwns(job, s)
    return diffCells(cells, p => blockAt(ctx, p), roles, agent.canDig, p => own.has(p) || owns(p), p => marks.has(key(p)))
  }
  // blocks to place or dig, and cells to clear (a changed design wants air where the job built before)
  const todoCount = (d: ReturnType<typeof remaining>) => solidCells([...d.place, ...d.dig]).length + d.clear.length

  // get there first (a flight; the pathfinder if that fails)
  const box = bounds(rotate(bp, facing), origin)
  const centre = { x: Math.floor((box.min.x + box.max.x) / 2), y: box.max.y + 2, z: Math.floor((box.min.z + box.max.z) / 2) }
  if (Math.hypot(bot.entity.position.x - centre.x, bot.entity.position.z - centre.z) > 48) {
    const flown = await cruiseTo(bot, vec(bot, centre.x + 0.5, Math.min(300, origin.y + 20), centre.z + 0.5), signal).catch(e => { checkAborted(signal); return false })
    if (!flown) await travel(bot, { x: centre.x, z: centre.z }, signal, { range: 8 }).catch(e => { checkAborted(signal); log.debug('big build: travel', { error: (e as Error).message }) })
  }

  const attempts = Math.max(1, o.attempts ?? 4)
  const runSection = async (job: BuildJob, s: JobSection): Promise<string | null> => {
    const total = job.plan?.length ?? job.sections
    const v = variant(job, s)
    const keys = new Set(sectionCells(job, s).map(key))
    const marks = marksOf(job)
    let before = Infinity
    for (let a = 0; a < attempts; a++) {
      checkAborted(signal)
      const diff = remaining(job, s)
      const left = todoCount(diff)
      if (!left && !diff.clear.length) return null
      if (left >= before) return `section ${s.index + 1}/${total} stopped at ${left} blocks to go`
      before = left
      const stockErr = await restock(ctx, [...diff.place, ...diff.dig], v.roles, o.keep)
      if (stockErr) return `creative inventory: ${stockErr}`
      const r = await buildStructure(ctx, { template: v.bp.name, blueprint: v.bp, x: origin.x, y: origin.y, z: origin.z, facing, gather: false, path: false, only: c => keys.has(key(c)), foreign: p => marks.has(key(p)), owned: jobOwns(job, s), skipBlocked: true })
      log.info('big build: section', { name: bp.name, section: s.index, of: total, ok: r.ok, result: r.message.slice(0, 200) })
      if (r.ok) return null
      if (/protected area|too close to spawn|won't build|may not dig/.test(r.message)) return r.message
    }
    const left = solidCells([...remaining(job, s).place]).length
    return left ? `section ${s.index + 1}/${total}: ${left} blocks still missing after ${attempts} tries` : null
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
  for (const s of plan) if (!skipped.has(s.index)) missing += solidCells([...remaining(last, s, upkeep).place]).length
  const kept = last.playerMade?.length ?? 0
  if (upkeep) {
    const repaired = Math.max(0, missingBefore - missing)
    updateJob(agent, id, j => ({ ...j, upkeepCursor: undefined, upkeep: { at: Date.now(), checked, missing: missingBefore, repaired, left: missing, kept } }))
    return ok(`upkeep of the ${bp.name} at ${fmtPos(origin)}: checked ${checked} blocks, ${missingBefore} missing or wrong, repaired ${repaired}, ${missing} left${kept ? `, ${kept} player-made cells left alone` : ''}`, { checked, missing: missingBefore, repaired, left: missing, kept })
  }
  const finished = updateJob(agent, id, j => ({ ...j, status: 'done', finishedAt: Date.now(), current: undefined })) ?? last
  const hours = Math.round((((finished.finishedAt ?? Date.now()) - finished.startedAt) / 3_600_000) * 10) / 10
  const blocks = jobProgress(finished, Date.now()).total || blocksAll
  const note = missing ? `; ${missing} blocks could not be placed` : ''
  const keptNote = kept ? `; left ${kept} player-made cells alone` : ''
  return ok(`built the ${bp.name} at ${fmtPos(origin)} facing ${facing}: ${blocks - missing}/${blocks} blocks in ${plan.length} sections, ${hours} h${note}${keptNote}`, { blocks, missing, sections: plan.length })
}
