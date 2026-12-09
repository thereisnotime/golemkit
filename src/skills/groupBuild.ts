// Group builds: the bots of a group (golem.yaml `group: <name>`) build one big design together
// from the shared work board (src/core/group/). group_post puts the job on the board (or joins
// the same one), group_build is the work loop (claim the lowest ready unit, renew its lease while
// building it with the big-build section builder, mark it done; when every unit is done one bot
// runs the final check), group_control stops, pauses or resumes it. A timer joins the group job
// on its own whenever there is a unit to take and the bot does nothing more important (a group
// task outranks idle work, never safety: it runs just under the armed behaviours). The
// groupBuildBrain hears the owner's order in chat ("jax rax build the cathedral here").
// Pure parts: src/core/group/boardPlan.ts and groupBuildPlan.ts. Docs: docs/guide/groups.md.
import type { Bot } from 'mineflayer'
import type { ActionContext, ActionResult, Agent, ChatMessage } from '../core/index.ts'
import { defineSkill, defineAction, defineBrain, z, ok, fail, PRIORITY, sleep, checkAborted, Scope, fmtPos } from '../core/index.ts'
import { groupBoard, type BoardStore, type GroupSettings } from '../core/group/boardStore.ts'
import {
  claimUnit, renewLease, completeUnit, releaseUnit, claimFinal, renewFinal, finishJob, controlJob, postJob, groupProgress,
  expireLeases, heldBy, readyUnits, allUnitsFinished, fmtGroupStatus, type BoardUnit, type GroupJob
} from '../core/group/boardPlan.ts'
import { addressed } from '../brains/intents/parse.ts'
import { rotate, placeCells, bounds, solidCells, resolveRoles, roleAccepts, type Blueprint, type Facing, type Pos, type WorldCell } from './blueprint.ts'
import { generatedDesigns, knobValues } from './blueprint-library.ts'
import { parseKnobText } from './buildJobPlan.ts'
import { resolveDesign } from './buildJobStore.ts'
import { generationCache, holdCaches } from './generationCache.ts'
import { planSections } from './bigBuildPlan.ts'
import { buildCells, breakStrayVehicles, cellsLeft, todoCount, flyToBuild, blockAt, clearPlan, clearJob, type CellsJob, type ClearPlan } from './bigBuild.ts'
import { isCreative } from './creative.ts'
import { splitUnits, withClearUnits, migrateClearUnits, needsClearUnits, GROUP_SPEC_VERSION, spreadScore, inArea, sameBuild, parseGroupOrder, designWords, originFor, type GroupBuildSpec } from './groupBuildPlan.ts'

type Ctx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player' | 'caller'>

/** Just under the armed behaviours (keep_fed, stay_safe): above the LLM, idle chores and NPC routines. */
export const GROUP_PRIORITY = PRIORITY.behavior - 1
export const GROUP_CALLER = 'group-build'
/** A unit that gets no closer this long is given back (with the reason in the log). */
export const STALL_MS = 3 * 60_000
/** A clear unit sooner: what it can't reach then it never will, and the build doesn't need it. */
export const CLEAR_STALL_MS = 90_000
const KEEP = /_(sword|pickaxe|axe|shovel)$|^(bread|cooked_)/
const key = (p: Pos) => `${p.x},${p.y},${p.z}`
const FACINGS = ['north', 'south', 'east', 'west'] as const

interface Design { bp: Blueprint, roles: ReturnType<typeof resolveRoles>, cells: WorldCell[], clear: ClearPlan }
// world cells of the last couple of jobs; emptied when this code generation goes (generationCache.ts)
const designs = generationCache<string, Design>(2)

/** The job's blueprint, roles and world cells (kept for the last couple of jobs). */
function designFor (agent: Agent, job: GroupJob): Design | null {
  holdCaches(agent)
  let d = designs.get(job.id)
  if (d) return d
  const s = job.spec as unknown as GroupBuildSpec
  const bp = resolveDesign(agent, s.design, s.knobs)
  if (!bp) return null
  const turned = rotate(bp, s.facing as Facing)
  d = { bp, roles: resolveRoles(turned, {}), cells: placeCells(turned, s.origin), clear: clearPlan(turned, s.origin) }
  designs.set(job.id, d)
  return d
}

const upd = <T>(store: BoardStore, fn: Parameters<BoardStore['update']>[0]) => store.update(fn) as Promise<T>

/** The group board for this bot, or a failure message. */
function boardOf (agent: Pick<Agent, 'settings'>): { store: BoardStore, settings: GroupSettings & { strips: number, minWidth: number } } | string {
  const g = groupBoard(agent.settings)
  if (!g) return 'I am in no group (golem.yaml group:)'
  const raw = (agent.settings.group ?? {}) as { strips?: number, minWidth?: number }
  return { store: g.store, settings: { ...g.settings, strips: Number(raw.strips) || 4, minWidth: Number(raw.minWidth) || 10 } }
}

/** The units of a group build: the clear units (the site dug out top-down) and the build units. */
function groupUnits (cells: WorldCell[], clear: WorldCell[], maxBlocks: number, o: { strips: number, minWidth: number }): BoardUnit[] {
  const split = { strips: o.strips, minWidth: o.minWidth, ...xRange(cells) }
  return withClearUnits(splitUnits(planSections(cells, { maxBlocks }), cells, split), clear, split)
}

const xRange = (cells: readonly Pos[]) => ({ minX: cells.map(c => c.x).reduce((a, b) => Math.min(a, b), Infinity), maxX: cells.map(c => c.x).reduce((a, b) => Math.max(a, b), -Infinity) })

/**
 * A job posted before clear units (an older spec) gets them now, on the board, by whichever bot
 * loads it first: build units keep their state, a held build unit that now waits for clearing is
 * let go. True when it changed the board.
 */
async function migrateJob (agent: Agent, b: Exclude<ReturnType<typeof boardOf>, string>, d: Design, job: GroupJob): Promise<boolean> {
  if (!needsClearUnits(job)) return false
  const split = { strips: b.settings.strips, minWidth: b.settings.minWidth, ...xRange(d.cells) }
  const clear = d.clear.cells
  const changed = await upd<boolean>(b.store, bd => {
    if (!bd.job || bd.job.id !== job.id || !needsClearUnits(bd.job)) return { board: bd, value: false }
    return { board: { ...bd, job: migrateClearUnits(bd.job, clear, split) }, value: true }
  })
  if (changed) {
    const j = b.store.read().job
    agent.log.info('group build: added clear units to an older job', { id: job.id, clear: j?.units.filter(u => u.kind === 'clear').length, units: j?.units.length })
  }
  return changed
}

const ownerOnly = (ctx: Pick<ActionContext, 'agent' | 'player'>) => (ctx.player && !ctx.agent.isOwner(ctx.player) ? `only my owner gives group jobs, ${ctx.player}` : null)

// ------------------------------------------------------------------ posting

const groupPost = defineAction({
  name: 'group_post',
  description: 'Puts a big build on the group work board so every bot of my group builds it together (owners): a generated design or blueprint at x y z (the origin: layer 0 of the design; with ground, x y z is the ground block and its own ground layer goes there), facing, knobs ("scale=0.8 pool=false"). The same job already on the board is joined, not posted twice; another job on the board is replaced (what is built stays).',
  params: z.object({
    design: z.string(),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    facing: z.enum(FACINGS).default('south'),
    knobs: z.string().optional().describe('knob=value pairs for a generated design'),
    ground: z.boolean().default(false).describe('x y z is the ground block: the design\'s ground layer (meta.groundLayer, 0 if none) replaces it')
  }),
  exclusive: false,
  async run (ctx, p) {
    const { agent } = ctx
    const no = ownerOnly(ctx)
    if (no) return fail(no)
    const b = boardOf(agent)
    if (typeof b === 'string') return fail(b)
    const g = generatedDesigns().find(x => x.name === p.design)
    let knobs: Record<string, string | number | boolean> = {}
    if (g) {
      // no knobs given: the design's defaults ("build colosseum here" sends none)
      const parsed = p.knobs?.trim() ? parseKnobText(p.knobs, g.info.knobs ?? {}) : { values: {}, problems: [] }
      if (parsed.problems.length) return fail(parsed.problems.join('; '))
      knobs = knobValues(g.info, agent, parsed.values)
    }
    const bp = resolveDesign(agent, p.design, knobs)
    if (!bp) return fail(`no design or blueprint "${p.design}"`)
    const layer = p.ground && typeof bp.meta?.groundLayer === 'number' ? bp.meta.groundLayer : 0
    const origin = originFor(p, layer)
    const turned = rotate(bp, p.facing)
    const cells = placeCells(turned, origin)
    const maxBlocks = 1400
    const units = groupUnits(cells, clearPlan(turned, origin).cells, maxBlocks, b.settings)
    const spec: GroupBuildSpec = { v: GROUP_SPEC_VERSION, design: p.design, knobs, origin, facing: p.facing, maxBlocks, box: bounds(turned, origin) }
    const now = Date.now()
    const r = await upd<ReturnType<typeof postJob>>(b.store, board => {
      const x = postJob(board, { id: `${p.design}-${now.toString(36)}`, kind: 'build', name: p.design, spec: spec as unknown as Record<string, unknown>, units, by: agent.username, ...(ctx.player ? { orderedBy: ctx.player } : {}), now, same: sameBuild })
      return { board: x.board, value: x }
    })
    const at = fmtPos((r.job.spec as unknown as GroupBuildSpec).origin)
    const blocks = solidCells(cells).length
    agent.log.info('group build: post', { outcome: r.outcome, id: r.job.id, units: r.job.units.length, by: ctx.player })
    const msg = r.outcome === 'joined' ? `joining ${r.job.postedBy === agent.username ? 'the' : `${r.job.postedBy}'s`} group ${r.job.name} at ${at}`
      : r.outcome === 'resumed' ? `resumed the group ${r.job.name} at ${at}`
      : `posted the ${p.design} at ${at} facing ${p.facing} for group ${b.store.group}: ${r.job.units.length} units, ${blocks} blocks${r.outcome === 'replaced' ? ' (the old group job is stopped)' : ''}`
    return ok(msg, { outcome: r.outcome, id: r.job.id, units: r.job.units.length })
  }
})

const groupControl = defineAction({
  name: 'group_control',
  description: "Stops, pauses or resumes my group's build job, or redoes its units on the current rules: redo runs every unit again (clears the site again too), redo_skipped only the ones given up on (owners). What is built stays.",
  params: z.object({ op: z.enum(['stop', 'pause', 'resume', 'redo', 'redo_skipped']) }),
  exclusive: false,
  async run (ctx, p) {
    const { agent } = ctx
    const no = ownerOnly(ctx)
    if (no) return fail(no)
    const b = boardOf(agent)
    if (typeof b === 'string') return fail(b)
    const before = b.store.read().job
    const r = await upd<{ message: string, changed: boolean }>(b.store, board => {
      const x = controlJob(board, p.op, Date.now())
      return { board: x.board, value: { message: x.message, changed: x.board !== board } }
    })
    if (r.changed && (p.op === 'stop' || p.op === 'pause')) agent.cancelActions(i => i.name === 'group_build', `group job ${p.op}`)
    return r.changed ? ok(r.message, { changed: true, id: before?.id }) : fail(r.message, { changed: false })
  }
})

// ------------------------------------------------------------------ the work loop

/** Every block of the design's materials in these cells is the job's, unless a player put it there. */
const ownsFor = (ctx: Ctx, roles: Design['roles'], marks: Set<string>, ownerOrdered = false) => (p: Pos) => {
  if (marks.has(key(p))) return false
  const n = blockAt(ctx, p)
  // an owner ordered the build here: any block on the site may go, except other players' (marked)
  return !!n && (ownerOrdered || Object.values(roles).some(r => roleAccepts(r, n)))
}

function unitJob (ctx: Ctx, d: Design, job: GroupJob, label: string, cells: WorldCell[], clearing = false): CellsJob {
  const s = job.spec as unknown as GroupBuildSpec
  const marks = new Set(job.marks)
  const ownerOrdered = !!job.orderedBy && ctx.agent.isOwner(job.orderedBy)
  // a clear unit's blueprint is the air cells, already turned (clearPlan): its facing is the job's
  if (clearing) return clearJob(ctx, d.clear, { label, origin: s.origin, facing: s.facing as Facing, cells, marks, keep: KEEP, ownerOrdered })
  return { label, bp: d.bp, roles: d.roles, origin: s.origin, facing: s.facing as Facing, cells, marks, owns: ownsFor(ctx, d.roles, marks, ownerOrdered), attempts: 4, keep: KEEP }
}

/** Renews a lease every renewMs while `work` runs; a refused renewal aborts the work. Returns 'lost' then. */
async function underLease<T> (ctx: Ctx, renewMs: number, renew: () => Promise<boolean>, work: (signal: AbortSignal) => Promise<T>): Promise<T | 'lost'> {
  const ctl = new AbortController()
  const signal = AbortSignal.any([ctx.signal, ctl.signal])
  const scope = new Scope('group-lease', signal)
  let lost = false
  scope.interval(() => { void renew().then(okd => { if (!okd && !lost) { lost = true; ctl.abort(new Error('lease lost')) } }).catch(() => {}) }, renewMs)
  try {
    return await work(signal)
  } catch (e) {
    if (lost && !ctx.signal.aborted) return 'lost'
    throw e
  } finally { scope.dispose() }
}

async function runUnit (ctx: Ctx, b: Exclude<ReturnType<typeof boardOf>, string>, d: Design, unit: BoardUnit): Promise<'done' | 'failed' | 'lost'> {
  const { agent, log } = ctx
  const me = agent.username
  const { store, settings } = b
  const job = store.read().job
  if (!job) return 'lost'
  const clearing = unit.kind === 'clear'
  const cells = (clearing ? d.clear.cells : d.cells).filter(c => inArea(unit.area, c))
  const label = `${clearing ? 'clear ' : ''}unit ${unit.i + 1}/${job.units.length}`
  const t0 = Date.now()
  log.info('group build: unit', { unit: unit.i, kind: unit.kind ?? 'build', level: unit.level, area: unit.area, cells: cells.length })
  let before = 0
  const r = await underLease(ctx, settings.renewMs, () => upd<boolean>(store, bd => { const x = renewLease(bd, me, unit.i, Date.now(), settings.leaseMs); return { board: x.board, value: x.ok } }), async (signal) => {
    // a unit that gets no closer for STALL_MS is given back with the reason (backed off like a
    // failure), not looped on: cells inside solid ground that keep coming back 'later' or out of
    // reach never count as failures, and Jax and Rax sat 20 minutes on one unit that way
    const stallCtl = new AbortController()
    const inner = AbortSignal.any([signal, stallCtl.signal])
    const c = { ...ctx, signal: inner }
    const j = unitJob(c, d, job, label, cells, clearing)
    before = todoCount(cellsLeft(c, j))
    let best = before
    let bestAt = Date.now()
    let stalled = ''
    const watch = new Scope('group-stall', inner)
    watch.interval(() => {
      const n = todoCount(cellsLeft(c, j))
      if (n < best) { best = n; bestAt = Date.now(); return }
      if (Date.now() - bestAt < (clearing ? CLEAR_STALL_MS : STALL_MS)) return
      stalled = `no progress for ${Math.round((Date.now() - bestAt) / 60_000)} min with ${n} of ${before} left`
      stallCtl.abort(new Error(stalled))
    }, Math.min(settings.renewMs, 15_000))
    try {
      return await buildCells(c, j)
    } catch (e) {
      if (stalled && !signal.aborted) return `stalled: ${stalled}`
      // anything but an abort is this unit failing (backed off on the board below)
      if (!signal.aborted) return `error: ${(e as Error).message}`
      // stopped from outside (preempted, a reload): give the unit back at once, it is not a failure
      if (ctx.signal.aborted) await upd(store, bd => ({ board: releaseUnit(bd, me, unit.i, Date.now()), value: null })).catch(() => {})
      throw e
    } finally { watch.dispose() }
  })
  if (r === 'lost') { log.info('group build: lease lost, dropping the unit', { unit: unit.i }); return 'lost' }
  let err = r
  if (err) {
    // a few blocks the server won't take don't hold the group: the final check tries them again
    const left = todoCount(cellsLeft(ctx, unitJob(ctx, d, store.read().job ?? job, label, cells, clearing)))
    if (!/protected area|too close to spawn|won't build|may not dig|creative inventory/.test(err) && left <= Math.max(16, Math.ceil(before * 0.02))) err = null
    // a clear unit that dug what it could reach is done: the cells left (a hillside face at the
    // box's edge it can't get at) don't hold the build, and build units dig what is in their cells
    if (err && clearing && !/protected area|too close to spawn|may not dig|creative inventory/.test(err)) {
      log.info('group build: clear unit done, leaving cells it could not reach', { unit: unit.i, left, of: before, why: err.slice(0, 120) })
      err = null
    }
  }
  if (err) {
    log.info('group build: unit failed', { unit: unit.i, error: err.slice(0, 200) })
    await upd(store, bd => ({ board: releaseUnit(bd, me, unit.i, Date.now(), { failed: true }), value: null }))
    return 'failed'
  }
  const pct = await upd<{ before: number, after: number }>(store, bd => {
    const p0 = bd.job ? groupProgress(bd.job, Date.now()).pct : 0
    const x = completeUnit(bd, me, unit.i, Date.now(), { ms: Date.now() - t0 })
    return { board: x.board, value: { before: p0, after: x.board.job ? groupProgress(x.board.job, Date.now()).pct : 0 } }
  })
  // the bot whose unit crosses a quarter tells the owner (the board says which bot that is)
  if (Math.floor(pct.after / 25) > Math.floor(pct.before / 25) && pct.after < 100 && job.orderedBy) agent.whisper(job.orderedBy, `group ${job.name}: ${pct.after}% built`)
  return 'done'
}

async function runFinal (ctx: Ctx, b: Exclude<ReturnType<typeof boardOf>, string>, d: Design): Promise<ActionResult> {
  const { agent, log } = ctx
  const me = agent.username
  const { store, settings } = b
  const job0 = store.read().job
  if (!job0) return ok('the group job is gone')
  log.info('group build: final check', { id: job0.id })
  const r = await underLease(ctx, settings.renewMs, () => upd<boolean>(store, bd => { const x = renewFinal(bd, me, Date.now(), settings.leaseMs); return { board: x.board, value: x.ok } }), async (signal) => {
    const c = { ...ctx, signal }
    let missingBefore = 0
    // the design's cells, unit by unit (clear units cover the same cells' air: nothing more to check)
    const built = job0.units.filter(u => u.kind !== 'clear')
    for (const u of built) {
      checkAborted(signal)
      const job = store.read().job ?? job0
      const j = unitJob(c, d, job, `unit ${u.i + 1}/${job0.units.length} (final check)`, d.cells.filter(x => inArea(u.area, x)))
      // a boat left in an air cell counts as nothing missing: swept here even when the unit is complete
      await breakStrayVehicles(c, j)
      const n = todoCount(cellsLeft(c, j, true))
      if (!n) continue
      missingBefore += n
      const err = await buildCells(c, j)
      if (err) log.info('group build: final check left blocks missing', { unit: u.i, error: err.slice(0, 160) })
    }
    const job = store.read().job ?? job0
    let missing = 0
    for (const u of built) missing += solidCells([...cellsLeft(c, unitJob(c, d, job, '', d.cells.filter(x => inArea(u.area, x))), true).place]).length
    return { missingBefore, missing }
  })
  if (r === 'lost') return ok('another bot took over the final check')
  const total = solidCells(d.cells).length
  const result = `${total - r.missing}/${total} blocks${r.missing ? `, ${r.missing} could not be placed` : ''}`
  await upd(store, bd => ({ board: finishJob(bd, me, Date.now(), result), value: null }))
  const spec = job0.spec as unknown as GroupBuildSpec
  const msg = `the group ${job0.name} at ${fmtPos(spec.origin)} is built: ${result}${r.missingBefore ? ` (the final check fixed ${Math.max(0, r.missingBefore - r.missing)})` : ''}`
  if (job0.orderedBy) agent.whisper(job0.orderedBy, msg)
  return ok(msg)
}

const groupBuild = defineAction({
  name: 'group_build',
  description: "Works on my group's build job from the shared board: claims the lowest ready unit, builds it, marks it done, and so on; runs the final check when every unit is done. Creative only. Started by itself when the group has a job.",
  params: z.object({}),
  longRunning: true,
  capabilities: ['move', 'place'],
  async run (ctx) {
    const { agent, bot, signal, log } = ctx
    const b = boardOf(agent)
    if (typeof b === 'string') return fail(b)
    if (!isCreative(bot as Bot)) return fail('I build group jobs only in creative')
    const me = agent.username
    let units = 0
    let idleSince = 0
    let flown = ''
    for (;;) {
      checkAborted(signal)
      const job = b.store.read().job
      if (!job || job.kind !== 'build') return ok(units ? `built ${units} units; no group build left` : 'no group build on the board')
      if (job.status !== 'running') return ok(`the group ${job.name} is ${job.status}`)
      const d = designFor(agent, job)
      if (!d) return fail(`can't make the ${job.name} design`)
      if (await migrateJob(agent, b, d, job)) continue
      if (flown !== job.id) { const s = job.spec as unknown as GroupBuildSpec; await flyToBuild(ctx, s.box, s.origin); flown = job.id }
      const claim = await upd<ReturnType<typeof claimUnit>>(b.store, bd => { const x = claimUnit(bd, me, Date.now(), { leaseMs: b.settings.leaseMs, score: spreadScore }); return { board: x.board, value: x } })
      if (claim.unit) {
        idleSince = 0
        const r = await runUnit(ctx, b, d, claim.unit)
        if (r === 'done') units++
        continue
      }
      const now = claim.board.job
      if (now && allUnitsFinished(now)) {
        if (now.final?.doneAt) return ok('the group build is done')
        const mine = await upd<boolean>(b.store, bd => { const x = claimFinal(bd, me, Date.now(), b.settings.leaseMs); return { board: x.board, value: x.ok } })
        if (mine) return runFinal(ctx, b, d)
      }
      if (!idleSince) idleSince = Date.now()
      if (Date.now() - idleSince > 20_000) {
        log.debug('group build: nothing ready, stepping back', { id: job.id })
        return ok(`built ${units} units; the rest are held by others or wait for the units under them`)
      }
      await sleep(3000, signal)
    }
  }
})

/** One status paragraph for the group's job (build_status), or null without a group or a job. */
export function groupStatusLine (agent: Pick<Agent, 'settings'>): string | null {
  const g = groupBoard(agent.settings)
  if (!g) return null
  const board = g.store.read()
  const job = board.job ?? (board.history.at(-1) ? { ...board.history.at(-1)!, units: [], marks: [] } as GroupJob : undefined)
  if (!job) return null
  if (!board.job) return `group ${g.settings.name}: last job ${job.name} ${job.status}${job.final?.result ? ` (${job.final.result})` : ''}`
  return fmtGroupStatus(job, Date.now(), g.settings.name)
}

// ------------------------------------------------------------------ joining by itself

function setupGroup (agent: Agent, bot: Bot, scope: Scope): void {
  let starting = false
  let toldNotCreative = ''
  scope.interval(() => {
    if (starting || !agent.inSession) return
    const g = groupBoard(agent.settings)
    if (!g) return
    let job: GroupJob | undefined
    try { job = g.store.read().job } catch { return }
    if (!job || job.status !== 'running' || job.kind !== 'build') return
    const cur = agent.currentAction
    if (cur && (cur.name === 'group_build' || cur.priority >= GROUP_PRIORITY)) return
    const me = agent.username
    const now = Date.now()
    const j = expireLeases(job, now)
    const work = !!heldBy(j, me, now) || readyUnits(j, now).length > 0 || (allUnitsFinished(j) && !j.final?.doneAt && (!j.final?.holder || j.final.holder === me))
    if (!work) return
    if (!isCreative(bot)) {
      if (toldNotCreative !== job.id && job.orderedBy) { toldNotCreative = job.id; agent.whisper(job.orderedBy, `I build the group ${job.name} only in creative: say "${me.toLowerCase()} creative" (I may need op for it)`) }
      return
    }
    starting = true
    void agent.act('group_build', {}, { caller: { kind: 'brain', name: GROUP_CALLER }, priority: GROUP_PRIORITY })
      .then(r => agent.log.info('group build: run ended', { ok: r.ok, result: r.message.slice(0, 200) }))
      .catch(() => {})
      .finally(() => { starting = false })
  }, 5_000)
}

export const groupBuilds = () => defineSkill({
  name: 'group_builds',
  capabilities: ['move', 'place'],
  description: 'Big builds shared by the bots of a group through a common work board: post, work, stop, status (build_status).',
  actions: [groupPost, groupControl, groupBuild],
  setup (agent, bot, scope) { setupGroup(agent, bot as Bot, scope) },
  observe (agent) {
    const g = groupBoard(agent.settings)
    const job = g?.store.read().job
    if (!job) return {}
    const p = groupProgress(job, Date.now())
    return { groupJob: { name: job.name, status: job.status, units: `${p.done}/${p.total}`, pct: p.pct } }
  }
})

// ------------------------------------------------------------------ the owner's order in chat

export interface GroupBuildBrainOptions {
  /** The design to build ('brasilia_cathedral'). */
  design: string
  /** Words that name it in chat ('cathedral', 'brasilia'). */
  words: string[]
  /** The design's layer that sits on the ground (the cathedral's plaza: 5). */
  groundLayer?: number
  /** Knob defaults for the group ("pool=false"). */
  knobs?: string
  /** Other names the bot answers to for group orders: its group mates, the group's name. */
  aliases?: string[]
  /** Default facing (south). */
  facing?: typeof FACINGS[number]
}

/** Of the bot names in a line, the first one (so only one bot answers a status question). Pure. */
export function firstNamed (line: string, names: readonly string[]): string | null {
  let best: { n: string, at: number } | null = null
  for (const n of names) {
    const m = new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').exec(line)
    if (m && (!best || m.index < best.at)) best = { n, at: m.index }
  }
  return best?.n ?? null
}

/**
 * Hears an owner's group order: "build the cathedral here" (at the owner's feet; the bot
 * teleports itself to the owner when it can't see them or is more than TP_BEYOND blocks away), "... at X Y Z", "stop / pause / resume
 * the cathedral", "cathedral status". Either bot hearing it posts the job, the others join
 * (the board takes the second post as a join). Lines are claimed so the LLM and intents leave
 * them alone.
 */
/** "here" orders: a bot further than this from the owner teleports to them instead of flying. */
export const TP_BEYOND = 32

export const groupBuildBrain = (o: GroupBuildBrainOptions) => defineBrain({
  name: GROUP_CALLER,
  start (agent: Agent, scope) {
    const as = (who: string) => ({ caller: { kind: 'player' as const, name: who }, priority: PRIORITY.player, player: who })
    const mates = (o.aliases ?? []).filter(a => a.toLowerCase() !== agent.username.toLowerCase())
    const post = async (msg: ChatMessage, owner: string, ground: Pos, order: { facing?: string, knobs: Record<string, string>, design?: string }) => {
      const mode = (agent.adapter.self?.() as { game?: { gameMode?: string } } | null)?.game?.gameMode
      if (mode && mode !== 'creative') {
        // the owner asking for the build is asking for creative (own game mode only)
        await agent.act('gamemode', { mode: 'creative' }, as(owner)).catch(() => null)
      }
      // another design than the group's own ("build the colosseum here"): its layer 0 on the ground, its own knob defaults
      const own = !order.design || order.design === o.design
      // the group's own design: its configured ground layer; another one: the layer the design reports (group_post ground)
      const origin = own ? originFor(ground, o.groundLayer ?? 0) : { x: Math.floor(ground.x), y: Math.floor(ground.y), z: Math.floor(ground.z), ground: true }
      const knobs = [own ? (o.knobs ?? '') : '', ...Object.entries(order.knobs).map(([k, v]) => `${k}=${v}`)].join(' ').trim()
      const r = await agent.act('group_post', { design: own ? o.design : order.design, ...origin, facing: order.facing ?? o.facing ?? 'south', ...(knobs ? { knobs } : {}) }, as(owner)).catch(e => ({ ok: false, message: (e as Error).message }))
      agent.reply(msg, r.message.slice(0, 220))
    }
    scope.prepend(agent, 'chat', (msg: ChatMessage) => {
      if (msg.claimedBy || msg.from === agent.username || !agent.isOwner(msg.from)) return
      const a = addressed(msg.message, { names: [agent.username, ...(o.aliases ?? [])], whisper: msg.whisper })
      const order = a ? parseGroupOrder(a.body, o.words, designWords(generatedDesigns().map(d => d.name))) : null
      if (!order) return
      msg.claimedBy = GROUP_CALLER
      const owner = msg.from
      // with several bots named, the first one named answers questions and controls
      const first = firstNamed(msg.message, [agent.username, ...mates])
      const speaker = msg.whisper || !first || first.toLowerCase() === agent.username.toLowerCase()
      if (order.op === 'status') {
        if (!speaker) return
        void agent.act('build_status', {}, as(owner)).then(r => agent.reply(msg, r.message.slice(0, 240))).catch(() => {})
        return
      }
      if (order.op !== 'build') {
        void agent.act('group_control', { op: order.op }, as(owner)).then(r => { if (r.ok || speaker) agent.reply(msg, r.message.slice(0, 200)) }).catch(() => {})
        return
      }
      if (order.at) {
        if (order.at.y === undefined) { if (speaker) agent.reply(msg, `I need all three: "build the ${order.design ?? o.words[0]} at X Y Z" (Y = the height you stand at, from F3)`); return }
        void post(msg, owner, { x: order.at.x, y: order.at.y - 1, z: order.at.z }, order)
        return
      }
      const p = agent.adapter.playerPosition?.(owner)
      const me = agent.adapter.self?.()?.position
      const near = p && (!me || Math.hypot(p.x - me.x, p.y - me.y, p.z - me.z) <= TP_BEYOND)
      if (p && near) { void post(msg, owner, { x: Math.floor(p.x), y: Math.floor(p.y) - 1, z: Math.floor(p.z) }, order); return }
      // the server only tells a bot where players are within view range, and a far site is a long
      // flight: teleport itself to the owner who asked (the owner's ok for /tp of the bot itself to an owner)
      if (!/^[A-Za-z0-9_]{1,16}$/.test(owner)) return
      agent.reply(msg, 'coming to you')
      void (async () => {
        await agent.command(`/tp ${agent.username} ${owner}`)
        for (let i = 0; i < 10; i++) {
          await sleep(500)
          const q = agent.adapter.playerPosition?.(owner)
          if (q) { await post(msg, owner, { x: Math.floor(q.x), y: Math.floor(q.y) - 1, z: Math.floor(q.z) }, order); return }
        }
        agent.whisper(owner, `the teleport didn't bring me to you; say "build the ${order.design ?? o.words[0]} at X Y Z"`)
      })()
    })
  }
})
