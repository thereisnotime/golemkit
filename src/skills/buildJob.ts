// Build jobs: status and control for any big build, not one command set per structure. Every big
// build (the ice palace, a big library blueprint or generated design built with build in
// creative) runs as a job (bigBuild.ts); here are build_status (progress, rate, ETA), build_job
// (pause, resume, stop, skip, redo, sections, swap, change), build_upkeep (re-check a finished
// build and repair it), the route that turns a big `build` into a job, the watcher that remembers
// blocks players put in a job's area (settings.build.watch) and the upkeep timer
// (settings.build.upkeep), which keeps up every finished build in turn: the bot's own and its
// group's finished group builds, adopted from the group board. The model and the rules are in buildJobPlan.ts (unit tests in
// test/build-job-plan.test.ts); docs/guide/build-jobs.md.
import type { Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import type { Entity } from 'prismarine-entity'
import type { ActionContext, ActionResult, Agent } from '../core/index.ts'
import { defineSkill, defineAction, z, ok, fail, PRIORITY, breather, type Scope } from '../core/index.ts'
import { rotate, placeCells, bounds, solidCells, resolveRoles, roleAccepts, type Facing } from './blueprint.ts'
import { buildSite, blueprintNamed, setBigBuildRoute, ownBlocks, placedRecently } from './construction.ts'
import { generatedDesigns, knobValues } from './blueprint-library.ts'
import { isCreative } from './creative.ts'
import { buildBig, bigBuildPlan } from './bigBuild.ts'
import {
  findJob, upkeepJob, keptJobs, upkeepPick, adoptGroupJobs, snapshotGroupMarks, fmtUpkeepList, designPrint, applyJobOp, fmtJobStatus, fmtSections, jobHeadline, replanRemaining, parseKnobText,
  attributeChange, updateMarks, inBox, buildJobSettings, type BuildJob, type JobOp, type BlockChange, type ChangeFacts, type XYZ, type GroupMarkSnapshots, type UpkeepCandidate
} from './buildJobPlan.ts'
import { palaceSettings } from './palaceSitePlan.ts'
import { loadJobs, saveJobs, updateJob, jobById, resolveDesign, designKnobs, registerJobRunner, jobRunner } from './buildJobStore.ts'
import { groupBoard } from '../core/group/boardStore.ts'
import { updateBoardMarks } from '../core/group/boardPlan.ts'
import { groupStatusLine } from './groupBuild.ts'
import { setupEviction } from './evict.ts'
import { clusters, fmtScan } from './scanPlan.ts'
import { Vec3 } from 'vec3'

type Ctx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player' | 'caller'>
type Box = { min: XYZ, max: XYZ }

/** Actions that run a job's build: a pause or stop cancels them. */
const RUNNING = new Set(['palace_build', 'palace_answer', 'build_job_run', 'build_upkeep'])
/** Upkeep only when the bot is this close to the build (it does not fly across the world for it). */
const UPKEEP_RANGE = 160

/** Marks of the group's live build jobs, saved per group job id while they run (the board's history drops them). */
const GROUP_MARKS_KEY = 'build.groupMarks'

const boxMiddleDist = (me: { x: number, z: number }, box: Box) => Math.hypot(me.x - (box.min.x + box.max.x) / 2, me.z - (box.min.z + box.max.z) / 2)

/**
 * The group board into this bot's registry (upkeep on only): the live build job's marks saved
 * under its id, the finished build jobs adopted for upkeep (adoptGroupJobs). Returns the board's
 * live build job (running or paused), if any. Writes storage only when something changed.
 */
function syncGroupBuilds (agent: Agent): { live?: { id: string, box?: Box, members: string[], running: boolean }, members: string[] } {
  const g = groupBoard(agent.settings)
  if (!g) return { members: [] }
  const board = g.store.read()
  const j = board.job
  const live = j && j.kind === 'build' && (j.status === 'running' || j.status === 'paused') ? j : undefined
  const raw = agent.storage.get<GroupMarkSnapshots>(GROUP_MARKS_KEY)
  let snap: GroupMarkSnapshots = raw && typeof raw === 'object' ? raw : {}
  if (j && j.kind === 'build') {
    const next = snapshotGroupMarks(snap, j, Date.now())
    if (next !== snap) { snap = next; agent.storage.set(GROUP_MARKS_KEY, snap) }
  }
  const reg = loadJobs(agent)
  const r = adoptGroupJobs(reg, g.settings.name, board.history, snap)
  if (r.added.length || r.updated.length) {
    saveJobs(agent, r.registry)
    agent.log.info('build upkeep: group builds adopted', { group: g.settings.name, added: r.added, updated: r.updated })
  }
  const last = live ?? board.history.at(-1)
  return {
    ...(live ? { live: { id: live.id, box: (live.spec as { box?: Box }).box, members: Object.keys(live.members), running: live.status === 'running' } } : {}),
    members: Object.keys(last?.members ?? {})
  }
}

const ownerOnly = (ctx: Pick<ActionContext, 'agent' | 'player'>, what: string) => (ctx.player && !ctx.agent.isOwner(ctx.player) ? `only my owner ${what}, ${ctx.player}` : null)

/** Section size for a job: what it was planned with, else the palace's or build's setting. */
function maxBlocksOf (agent: Pick<Agent, 'settings'>, job: BuildJob): number {
  const m = job.meta?.maxBlocks
  if (typeof m === 'number') return m
  return job.kind === 'palace' ? palaceSettings(agent.settings.palace).sectionBlocks : buildJobSettings(agent.settings.build).sectionBlocks
}

/** A job with its section boxes worked out (a migrated job has none until it runs), for showing only. */
function withPlan (agent: Agent, job: BuildJob): BuildJob {
  if (job.plan) return job
  try {
    const bp = resolveDesign(agent, job.generator ?? job.name, job.designs?.[0] ?? {})
    if (!bp) return job
    const plan = bigBuildPlan(bp, job.origin, job.facing as Facing, maxBlocksOf(agent, job)).sections
    return plan.length === job.sections || !job.sections ? { ...job, plan } : job
  } catch { return job }
}

/** One line for the chat status while a job is active. */
export function buildHeadline (agent: Pick<Agent, 'storage'>): string | null {
  const j = loadJobs(agent).active
  return j ? jobHeadline(j, Date.now()) : null
}

/** The active job is paused (castle jobs and other behaviours must not restart it then). */
export function buildJobPaused (agent: Pick<Agent, 'storage'>): boolean {
  return loadJobs(agent).active?.status === 'paused'
}

/** The state of the newest job of a blueprint: its status and when it was stopped, or null. */
export function buildJobState (agent: Pick<Agent, 'storage'>, name: string): Pick<BuildJob, 'id' | 'status' | 'stoppedAt' | 'pausedAt' | 'finishedAt'> | null {
  const reg = loadJobs(agent)
  const j = reg.active?.name === name ? reg.active : [...reg.history].reverse().find(x => x.name === name)
  return j ? { id: j.id, status: j.status, ...(j.stoppedAt ? { stoppedAt: j.stoppedAt } : {}), ...(j.pausedAt ? { pausedAt: j.pausedAt } : {}), ...(j.finishedAt ? { finishedAt: j.finishedAt } : {}) } : null
}

function cancelRunning (agent: Agent, job: BuildJob): number {
  return agent.cancelActions(i => RUNNING.has(i.name) || (job.kind === 'library' && i.name === 'build'), `build job ${job.status}`)
}

/** Starts a job's runner in the background (resume, change). */
function startRunner (ctx: Ctx, job: BuildJob): string {
  if (!jobRunner(job.kind)) return ` (nothing here knows how to run a ${job.kind} job: build it again to go on)`
  void ctx.agent.act('build_job_run', { id: job.id }, { caller: ctx.caller, ...(ctx.player ? { player: ctx.player } : {}) }).catch(() => {})
  return ''
}

// ------------------------------------------------------------------ actions

const buildStatus = defineAction({
  name: 'build_status',
  description: 'Progress of a big build job (the ice palace, a big blueprint): phase, sections done/total, blocks placed/total and %, blocks missing so far, the current section, the rate (blocks per minute over recent sections) and an ETA; also upkeep results and player-made cells it leaves alone. Without job: the active one, else the last, and with upkeep on the list of finished buildings it keeps up (mine and my group\'s) and when each is next due.',
  params: z.object({ job: z.string().optional().describe('job id, blueprint name, "last", or a history number (1 = newest); an adopted group build by its id or design name; default the active job') }),
  exclusive: false,
  run ({ agent }, p) {
    const reg = loadJobs(agent)
    const job = findJob(reg, p.job)
    // a bot in a group (golem.yaml group:) shows its group's job first
    const group = p.job ? null : groupStatusLine(agent)
    // what upkeep keeps up, in turn (own and adopted group builds)
    const s = buildJobSettings(agent.settings.build)
    const kept = s.upkeep && !p.job ? keptJobs(reg) : []
    const upkeep = kept.length ? `. Upkeep keeps ${kept.length} building${kept.length === 1 ? '' : 's'}: ${fmtUpkeepList(kept, Date.now(), s.upkeepMinutes)}` : ''
    const data = kept.length ? { upkeep: kept.map(k => k.id) } : {}
    if (!job) return ok((group ?? (p.job ? `no build job "${p.job}"` : 'no build jobs yet')) + upkeep, data)
    if (group && !reg.active) return ok(group + upkeep, data)
    const j = withPlan(agent, job)
    const others = reg.history.length + (reg.active ? 1 : 0) - 1
    return ok(`${group ? `${group}. Mine: ` : ''}${fmtJobStatus(j, Date.now())}${others > 0 && !p.job ? ` (${others} other job${others === 1 ? '' : 's'}: build_status <name>)` : ''}${upkeep}`, { job: { ...j, playerMade: j.playerMade?.length ?? 0 }, ...data })
  }
})

/** Most cells scan_blocks reads in one go (a 100x50x100 site is 500k). */
const SCAN_MAX = 1_200_000

const scanBlocks = defineAction({
  name: 'scan_blocks',
  description: 'Finds every block of one kind (default water) in a box and says where they are, grouped into clusters with their size and corners ("1187 water in 3 places: ..."). Read-only. Without a box: the group\'s or my current (or last) build site. Only loaded chunks are read, so stand near the place.',
  params: z.object({
    block: z.string().default('water').describe('block name, e.g. water, lava, cobblestone, ice'),
    box: z.string().optional().describe('"x1 y1 z1 x2 y2 z2"; default the build site')
  }),
  exclusive: false,
  async run ({ agent, bot, signal }, p) {
    let box: { min: { x: number, y: number, z: number }, max: { x: number, y: number, z: number } } | undefined
    if (p.box) {
      const n = p.box.trim().split(/[\s,]+/).map(Number)
      if (n.length !== 6 || n.some(v => !Number.isFinite(v))) return fail('box: six numbers, "x1 y1 z1 x2 y2 z2"')
      box = { min: { x: Math.min(n[0]!, n[3]!), y: Math.min(n[1]!, n[4]!), z: Math.min(n[2]!, n[5]!) }, max: { x: Math.max(n[0]!, n[3]!), y: Math.max(n[1]!, n[4]!), z: Math.max(n[2]!, n[5]!) } }
    } else {
      const g = groupBoard(agent.settings)
      const board = g?.store.read()
      const gj = board?.job ?? board?.history.at(-1)
      const reg = loadJobs(agent)
      const own = reg.active ?? reg.history.at(-1)
      box = (gj?.spec as { box?: typeof box } | undefined)?.box ?? (own?.meta as { box?: typeof box } | undefined)?.box
      if (!box) return fail('no build site to scan: give a box "x1 y1 z1 x2 y2 z2"')
    }
    const size = (box.max.x - box.min.x + 1) * (box.max.y - box.min.y + 1) * (box.max.z - box.min.z + 1)
    if (size > SCAN_MAX) return fail(`that box is ${size} blocks; at most ${SCAN_MAX}`)
    const name = p.block.replace(/^minecraft:/, '')
    const found: { x: number, y: number, z: number }[] = []
    let unloaded = 0
    for (let y = box.min.y; y <= box.max.y; y++) {
      await breather()
      if (signal.aborted) return fail('stopped')
      for (let x = box.min.x; x <= box.max.x; x++) {
        for (let z = box.min.z; z <= box.max.z; z++) {
          const b = bot.blockAt(new Vec3(x, y, z))
          if (!b) { unloaded++; continue }
          if (b.name === name) found.push({ x, y, z })
        }
      }
    }
    const where = `${box.min.x} ${box.min.y} ${box.min.z} .. ${box.max.x} ${box.max.y} ${box.max.z}`
    return ok(`${fmtScan(name, found)} (box ${where}${unloaded ? `; ${unloaded} cells not loaded, not read` : ''})`, { count: found.length, clusters: clusters(found).slice(0, 50), unloaded })
  }
})

const OPS = ['pause', 'resume', 'stop', 'skip', 'redo', 'sections', 'swap', 'change'] as const

const buildJob = defineAction({
  name: 'build_job',
  description: 'Controls the big build job (owners): pause (a real pause that lasts across restarts), resume, stop (keeps what is built), skip <section>, redo <section>, sections (the list with what is done), swap <old_block> <new_block> (in the sections not built yet), change <knob=value ...> (re-makes a generated design such as the ice palace with new knobs, e.g. scale=0.8, for the sections not built yet; what is built stays). args holds the section number, the two blocks or the knobs; add job=<id or name> for another job than the active one.',
  params: z.object({
    op: z.enum(OPS),
    args: z.string().optional().describe('skip/redo: section number; swap: "<old> <new>"; change: "scale=0.8 useIce=false"; job=<id> picks another job')
  }),
  exclusive: false,
  async run (ctx, p) {
    const { agent } = ctx
    let args = p.args ?? ''
    const jm = /\bjob=(\S+)/.exec(args)
    if (jm) args = args.replace(jm[0], '').trim()
    const reg = loadJobs(agent)
    const job = findJob(reg, jm?.[1] ?? (p.op === 'redo' || p.op === 'resume' ? undefined : 'active'))
    if (!job) return fail(jm ? `no build job "${jm[1]}"` : 'no build job is active')
    if (p.op === 'sections') return ok(`${job.name}: ${fmtSections(withPlan(agent, job))}`)
    if (job.kind === 'group') return fail(`the ${job.name} is the group's build (kept up by upkeep): group_control runs the group's jobs`)
    const no = ownerOnly(ctx, 'changes my build jobs')
    if (no) return fail(no)
    const now = Date.now()
    if (p.op === 'change') return change(ctx, job, args)
    let op: JobOp
    if (p.op === 'skip' || p.op === 'redo') {
      const n = Number(args.split(/\s+/)[0])
      if (!Number.isInteger(n)) return fail(`${p.op} needs a section number (build_job sections lists them)`)
      op = { op: p.op, section: n }
    } else if (p.op === 'swap') {
      const [from, to] = args.split(/[\s,>]+|->/).filter(Boolean)
      if (!from || !to) return fail('swap needs two blocks: swap packed_ice blue_ice')
      op = { op: 'swap', from, to }
    } else op = { op: p.op }
    const plan = op.op === 'skip' || op.op === 'redo' || op.op === 'swap' ? withPlan(agent, job) : job
    const r = applyJobOp(plan, op, now)
    if ('error' in r) return fail(r.error)
    const saved = updateJob(agent, job.id, () => r.job)
    if (!saved) return fail('the job is gone')
    let note = ''
    if (op.op === 'pause' || op.op === 'stop') {
      const n = cancelRunning(agent, saved)
      if (n) note = '; stopped building'
    }
    if (op.op === 'resume' || (op.op === 'redo' && job.status === 'done')) {
      const cur = loadJobs(agent).active
      if (cur?.id !== saved.id) return ok(`${r.message}, but ${cur?.name} is the active job: pause or stop it first`)
      note = startRunner(ctx, saved)
    }
    agent.log.info('build job', { op: p.op, id: saved.id, status: saved.status, by: ctx.player })
    return ok(r.message + note, { id: saved.id, status: saved.status })
  }
})

/** build_job change: the generated design again with new knobs, applied to the sections not built yet. */
async function change (ctx: Ctx, job: BuildJob, text: string): Promise<ActionResult> {
  const { agent } = ctx
  const gen = job.generator ?? job.name
  const knobs = designKnobs(gen)
  if (!knobs) return fail(`the ${job.name} is not a generated design: it has no knobs to change (swap changes blocks)`)
  const { values, problems } = parseKnobText(text, knobs)
  if (problems.length) return fail(problems.join('; '))
  const full = withPlan(agent, job)
  if (!full.plan) return fail(`can't work out the ${job.name}'s sections yet; let it build one section first`)
  const g = generatedDesigns().find(x => x.name === gen)
  const base = job.designs?.at(-1) ?? (g ? knobValues(g.info, agent) : Object.fromEntries(Object.entries(knobs).map(([k, v]) => [k, v.default])))
  const merged = { ...base, ...values }
  const bp = resolveDesign(agent, gen, merged)
  if (!bp) return fail(`the ${gen} design made nothing with ${text}`)
  const turned = rotate(bp, job.facing as Facing)
  const cells = placeCells(turned, job.origin)
  const designs = [...(job.designs?.length ? job.designs : [base]), merged]
  const re = replanRemaining(full, cells, designs.length - 1, { maxBlocks: maxBlocksOf(agent, job) })
  const wasRunning = cancelRunning(agent, job) > 0
  const remap = (rec: Record<string, unknown> | undefined) => rec ? Object.fromEntries(Object.entries(rec).flatMap(([k, v]) => { const n = re.renumber.get(Number(k)); return n === undefined ? [] : [[String(n), v]] })) : undefined
  const oldBox = job.meta?.box as Box | undefined
  const nb = bounds(turned, job.origin)
  const box = oldBox ? { min: { x: Math.min(oldBox.min.x, nb.min.x), y: Math.min(oldBox.min.y, nb.min.y), z: Math.min(oldBox.min.z, nb.min.z) }, max: { x: Math.max(oldBox.max.x, nb.max.x), y: Math.max(oldBox.max.y, nb.max.y), z: Math.max(oldBox.max.z, nb.max.z) } } : nb
  const todo = re.plan.length - re.done.length
  const saved = updateJob(agent, job.id, j => ({
    ...j,
    plan: re.plan,
    sections: re.plan.length,
    done: re.done,
    skipped: [],
    swaps: [],
    current: undefined,
    designs,
    generator: gen,
    timings: remap(j.timings) as BuildJob['timings'],
    missing: remap(j.missing) as BuildJob['missing'],
    meta: { ...j.meta, box },
    ...(j.status === 'done' && todo > 0 ? { status: 'running' as const, finishedAt: undefined } : {})
  }))
  if (!saved) return fail('the job is gone')
  const kept = re.done.length
  const blocks = re.plan.slice(kept).reduce((n, s) => n + s.blocks, 0)
  const restart = wasRunning && saved.status === 'running' ? startRunner(ctx, saved) : ''
  agent.log.info('build job: design changed', { id: job.id, knobs: merged, kept, todo })
  return ok(`changed the ${job.name} (${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' ')}): ${kept} built sections stay, ${todo} sections (${blocks} blocks) to build with the new design${wasRunning ? (restart || ', building on') : saved.status === 'running' ? '; resume or build it again to go on' : ''}`, { kept, todo, blocks })
}

const buildJobRun = defineAction({
  name: 'build_job_run',
  description: 'Runs (resumes) a build job by id. Used by build_job resume and change.',
  params: z.object({ id: z.string() }),
  internal: true,
  longRunning: true,
  async run (ctx, p) {
    const job = jobById(ctx.agent, p.id)
    if (!job) return fail('no such build job')
    if (job.status !== 'running') return fail(`the ${job.name} is ${job.status}`)
    const run = jobRunner(job.kind)
    if (!run) return fail(`no runner for ${job.kind} jobs`)
    return run(ctx, job)
  }
})

const buildUpkeep = defineAction({
  name: 'build_upkeep',
  description: 'Checks a finished big build against its blueprint now and repairs missing or wrong blocks (creative only), never removing blocks players put there; reports the counts. The buildings kept up are my finished jobs and my group\'s finished group builds (build_status lists them). Runs by itself every build.upkeepMinutes when build.upkeep is on, each building in turn.',
  params: z.object({
    job: z.string().optional().describe('job id or name (an adopted group build too, e.g. its design name); default the one most overdue'),
    forget_marks: z.boolean().optional().describe("owners: forget the blocks noted as player-made, so this check rebuilds those cells to the blueprint too"),
    strict: z.boolean().optional().describe('owners: true = from now on every block in the building\'s box that is not in the blueprint goes (player-made ones, lights, chests: replaced or dug); false = leave player-made and foreign blocks alone again')
  }),
  async run (ctx, p) {
    const { agent } = ctx
    if (buildJobSettings(agent.settings.build).upkeep) { try { syncGroupBuilds(agent) } catch { /* no board: own jobs only */ } }
    const reg = loadJobs(agent)
    let job = p.job ? findJob(reg, p.job) : mostOverdue(agent, reg)
    if (!job) return fail('no finished build job to look after')
    if (p.forget_marks) {
      if (ctx.caller.kind === 'player' && !agent.isOwner(ctx.caller.name)) return fail('only an owner can do that')
      const n = job.playerMade?.length ?? 0
      job = updateJob(agent, job.id, j => ({ ...j, playerMade: [] })) ?? job
      agent.log.info('build upkeep: forgot player-made marks', { id: job.id, marks: n })
    }
    if (p.strict !== undefined) {
      if (ctx.caller.kind === 'player' && !agent.isOwner(ctx.caller.name)) return fail('only an owner can do that')
      job = updateJob(agent, job.id, j => ({ ...j, strict: p.strict })) ?? job
      agent.log.info('build upkeep: strict', { id: job.id, strict: p.strict })
    }
    if (job.status !== 'done') return fail(`the ${job.name} is ${job.status}, not finished`)
    const bp = resolveDesign(agent, job.generator ?? job.name, job.designs?.[0] ?? {})
    if (!bp) return fail(`can't find the ${job.name} blueprint any more`)
    const r = await buildBig(ctx, bp, job.origin, job.facing as Facing, { kind: job.kind, mode: 'upkeep', jobId: job.id, maxBlocks: maxBlocksOf(agent, job), keep: /_(sword|pickaxe|axe|shovel)$|^(bread|cooked_)/ })
    return r
  }
})

/** build_upkeep without a job: the kept building most overdue (wherever it is), else the one checked longest ago. */
function mostOverdue (agent: Agent, reg: ReturnType<typeof loadJobs>): BuildJob | undefined {
  const kept = keptJobs(reg)
  const s = buildJobSettings(agent.settings.build)
  const pick = upkeepPick(kept.map(job => ({ job, design: '', dist: 0, ran: true })), Date.now(), { everyMin: s.upkeepMinutes, range: Infinity })
  if (pick) return pick.job
  return [...kept].sort((a, b) => (a.upkeep?.at ?? a.finishedAt ?? 0) - (b.upkeep?.at ?? b.finishedAt ?? 0))[0]
}

// ------------------------------------------------------------------ build -> job

setBigBuildRoute(async (ctx, p) => {
  const { bot, agent } = ctx
  if (!isCreative(bot) || p.material || p.theme || p.replace || p.only) return null
  const s = buildJobSettings(agent.settings.build)
  const bp = p.blueprint ?? blueprintNamed(agent, p.template)
  if (!bp || solidCells(bp.cells).length < s.jobMinBlocks) return null
  const site = buildSite(ctx, p)
  if (typeof site === 'string') return null
  const g = generatedDesigns().find(x => x.name === bp.name)
  const knobs = g?.info.knobs && Object.keys(g.info.knobs).length ? knobValues(g.info, agent) : undefined
  return buildBig(ctx, bp, site.origin, site.facing, { kind: 'library', maxBlocks: s.sectionBlocks, ...(g ? { generator: bp.name } : {}), ...(knobs ? { knobs } : {}) })
})

registerJobRunner('library', async (ctx, job) => {
  const bp = resolveDesign(ctx.agent, job.generator ?? job.name, job.designs?.[0] ?? {})
  if (!bp) return fail(`can't find the ${job.name} blueprint any more`)
  return buildBig(ctx, bp, job.origin, job.facing as Facing, { kind: 'library', maxBlocks: maxBlocksOf(ctx.agent, job) })
})

// ------------------------------------------------------------------ watching and upkeep

interface Watched { id: string, box: Box, rev: string, wants?: Map<string, (n: string) => boolean>, /** the group board's job (marks shared on the board) */ group?: boolean }
interface Pending { ch: BlockChange, facts: Omit<ChangeFacts, 'own' | 'planned'>, jobId: string }

/** What the plan wants per cell of a job (solid cells), to tell the bot's planned blocks from others. */
function plannedCells (agent: Agent, job: BuildJob): Map<string, (n: string) => boolean> {
  const out = new Map<string, (n: string) => boolean>()
  const designs = job.designs?.length ? job.designs : [{}]
  for (const knobs of (designs.length > 1 ? designs : [designs[0]!])) {
    const bp = resolveDesign(agent, job.generator ?? job.name, knobs)
    if (!bp) continue
    const turned = rotate(bp, job.facing as Facing)
    const roles = resolveRoles(turned, {})
    for (const c of solidCells(placeCells(turned, job.origin))) {
      const r = roles[c.role]
      if (r) out.set(`${c.x},${c.y},${c.z}`, n => roleAccepts(r, n))
    }
  }
  return out
}

function setupJobs (agent: Agent, bot: Bot, scope: Scope): void {
  const swings = new Map<string, number>()
  let watched: Watched[] = []
  let pending: Pending[] = []
  let upkeepBusy = false
  // the bots of this bot's group are not players for the watcher (their blocks are the job's)
  let mates = new Set<string>()

  /** The group board's build job as a job the watcher understands (no group: null). */
  const groupJob = (): BuildJob | null => {
    const g = groupBoard(agent.settings)
    const j = g?.store.read().job
    if (!j || j.kind !== 'build' || (j.status !== 'running' && j.status !== 'paused')) return null
    mates = new Set(Object.keys(j.members))
    const spec = j.spec as { design: string, knobs: Record<string, string | number | boolean>, origin: XYZ, facing: string, box: Box }
    return { id: `group:${j.id}`, name: spec.design, kind: 'group', origin: spec.origin, facing: spec.facing, sections: j.units.length, done: [], status: 'running', startedAt: j.postedAt, generator: spec.design, designs: [spec.knobs], playerMade: j.marks, meta: { box: spec.box } }
  }

  const refresh = () => {
    const s = buildJobSettings(agent.settings.build)
    if (!s.watch) { watched = []; return }
    const reg = loadJobs(agent)
    let gj: BuildJob | null = null
    try { gj = groupJob() } catch { gj = null }
    // the live group job before the kept ones: a repeat run's marks go to the board
    const jobs = [reg.active, gj, ...(s.upkeep ? keptJobs(reg) : [upkeepJob(reg)])].filter((j): j is BuildJob => !!j && !!j.meta?.box && j.status !== 'stopped')
    watched = jobs.map(j => {
      const rev = `${j.id}|${j.designs?.length ?? 0}`
      const old = watched.find(w => w.rev === rev)
      return old ?? { id: j.id, box: j.meta!.box as Box, rev, ...(j === gj ? { group: true } : {}) }
    })
  }
  refresh()
  scope.interval(refresh, 15_000)

  scope.on(bot, 'entitySwingArm', (e: Entity) => {
    if (e?.type === 'player' && e.username && e.username !== bot.username) swings.set(e.username, Date.now())
  })

  scope.on(bot, 'blockUpdate', (oldB: Block | null, newB: Block | null) => {
    if (!watched.length || !newB) return
    const from = oldB?.name ?? 'air'
    const to = newB.name
    if (from === to) return
    const pos = { x: newB.position.x, y: newB.position.y, z: newB.position.z }
    const w = watched.find(x => inBox(x.box, pos))
    if (!w) return
    const now = Date.now()
    const me = bot.entity?.position
    const d = (q: { x: number, y: number, z: number }) => Math.hypot(q.x - (pos.x + 0.5), q.y + 1.6 - (pos.y + 0.5), q.z - (pos.z + 0.5))
    const players = Object.values(bot.players ?? {})
      // the owner ordered the build: what they put on its site is cleared like the ground; other players' blocks stay
      .filter(pl => pl.username !== bot.username && pl.entity && !mates.has(pl.username) && !agent.isOwner(pl.username))
      .map(pl => { const at = swings.get(pl.username); return { name: pl.username, dist: d(pl.entity!.position), ...(at !== undefined ? { swungAgoMs: now - at } : {}) } })
      .filter(pl => pl.dist <= 12)
    // the group's bots build together: the nearest of them counts as the bot (a mate placing next
    // to the owner is the group building, not the owner)
    const mateDist = mates.size ? Math.min(Infinity, ...Object.values(bot.players ?? {}).filter(pl => pl.username !== bot.username && pl.entity && mates.has(pl.username)).map(pl => d(pl.entity!.position))) : Infinity
    pending.push({ ch: { pos, from, to, at: now }, facts: { botDist: Math.min(me ? d(me) : Infinity, mateDist), players }, jobId: w.id })
    if (pending.length > 2000) pending = pending.slice(-2000)
  })

  // a second later: the bot's own placement is in its memory by then
  scope.interval(() => {
    if (!pending.length) return
    const now = Date.now()
    const ready = pending.filter(p => now - p.ch.at >= 1200)
    if (!ready.length) return
    pending = pending.filter(p => now - p.ch.at < 1200)
    const own = ownBlocks(agent)
    const byJob = new Map<string, Pending[]>()
    for (const p of ready) { const l = byJob.get(p.jobId) ?? []; l.push(p); byJob.set(p.jobId, l) }
    for (const [id, list] of byJob) {
      const w = watched.find(x => x.id === id)
      if (w?.group) { groupMarks(w, list, own); continue }
      const job = jobById(agent, id)
      if (!w || !job) continue
      if (!w.wants) { try { w.wants = plannedCells(agent, job) } catch { w.wants = new Map() } }
      let marks = job.playerMade ?? []
      let changed = false
      let players = 0
      for (const p of list) {
        const k = `${p.ch.pos.x},${p.ch.pos.y},${p.ch.pos.z}`
        const who = attributeChange(p.ch, { ...p.facts, own: own.has(p.ch.pos) || placedRecently(agent, p.ch.pos), planned: !!w.wants.get(k)?.(p.ch.to) })
        const r = updateMarks(marks, p.ch, who)
        if (r.changed) { marks = r.marks; changed = true; if (who === 'player') players++ }
      }
      if (changed) {
        updateJob(agent, id, j => ({ ...j, playerMade: marks }))
        if (players) agent.log.info('build job: player-made blocks noted', { id, added: players, total: marks.length })
      }
    }
  }, 1000)

  // a group job's changes go to the shared board: every bot of the group leaves those cells alone
  const groupMarks = (w: Watched, list: Pending[], own: ReturnType<typeof ownBlocks>) => {
    const g = groupBoard(agent.settings)
    let job: BuildJob | null = null
    try { job = groupJob() } catch { job = null }
    if (!g || !job || job.id !== w.id) return
    if (!w.wants) { try { w.wants = plannedCells(agent, job) } catch { w.wants = new Map() } }
    const add: string[] = []
    const remove: string[] = []
    for (const p of list) {
      const k = `${p.ch.pos.x},${p.ch.pos.y},${p.ch.pos.z}`
      const who = attributeChange(p.ch, { ...p.facts, own: own.has(p.ch.pos) || placedRecently(agent, p.ch.pos), planned: !!w.wants.get(k)?.(p.ch.to) })
      const r = updateMarks([], p.ch, who)
      if (r.changed) add.push(k)
      else if (who === 'bot' || who === 'none') remove.push(k)
    }
    if (!add.length && !remove.length) return
    const known = new Set(job.playerMade ?? [])
    const gone = remove.filter(k => known.has(k))
    if (!add.length && !gone.length) return
    void g.store.update(b => { const r = updateBoardMarks(b, add, gone); return { board: r.board, value: null } })
      .then(() => { if (add.length) agent.log.info('group build: player-made blocks noted', { added: add.length }) })
      .catch(() => {})
  }

  // the group board into the registry (upkeep on): the live job's marks saved, finished group
  // builds adopted; its bots are the group building, not players, for the watcher
  let groupLive: { id: string, box?: Box, members: string[], running: boolean } | undefined
  const sync = () => {
    if (!buildJobSettings(agent.settings.build).upkeep) { groupLive = undefined; return }
    try {
      const r = syncGroupBuilds(agent)
      groupLive = r.live
      if (r.members.length && !r.live) mates = new Set(r.members)
    } catch (e) { agent.log.debug('build upkeep: group board', { error: (e as Error).message }) }
  }
  sync()
  scope.interval(sync, 15_000)

  // upkeep: every finished job it keeps (its own and the group's), each on its own
  // build.upkeepMinutes clock, the most overdue one in range first (upkeepPick), when idle and in creative
  const prints = new Map<string, string>()
  const ran = new Set<string>() // jobs upkeep ran in this code load (no design or leftover retry again)
  const printKey = (j: BuildJob) => `${j.id}|${j.generator ?? j.name}|${JSON.stringify(j.designs?.[0] ?? {})}`
  scope.interval(() => {
    const s = buildJobSettings(agent.settings.build)
    if (!s.upkeep || upkeepBusy || agent.currentAction || !agent.inSession) return
    const reg = loadJobs(agent)
    if (reg.active?.status === 'running') return
    // a group build running: upkeep only when the bot has no unit to work (agent.currentAction is
    // empty then); a freed unit starts group_build at a higher priority and upkeep resumes from its cursor
    const kept = keptJobs(reg).filter(j => !!j.meta?.box)
    if (!kept.length) return
    const me = bot.entity?.position
    if (!me || !isCreative(bot)) return
    // the design as this code makes it, once per job and code load (a reload brings a new one);
    // one new print a round, the nearest first, so a reload doesn't work out every big design at once
    const missing = kept.filter(j => !prints.has(printKey(j))).sort((a, b) => boxMiddleDist(me, a.meta!.box as Box) - boxMiddleDist(me, b.meta!.box as Box))[0]
    if (missing) {
      const bp = resolveDesign(agent, missing.generator ?? missing.name, missing.designs?.[0] ?? {})
      prints.set(printKey(missing), bp ? designPrint(bp) : '')
    }
    const cands: UpkeepCandidate[] = kept.map(job => ({ job, dist: boxMiddleDist(me, job.meta!.box as Box), ran: ran.has(job.id), ...(prints.has(printKey(job)) ? { design: prints.get(printKey(job))! } : {}) }))
    // never under a build in progress: the own active (paused) job, the group's live job
    const busy = [reg.active?.meta?.box as Box | undefined, groupLive?.box].filter((b): b is Box => !!b)
    const pick = upkeepPick(cands, Date.now(), { everyMin: s.upkeepMinutes, range: UPKEEP_RANGE, busy })
    if (!pick) return
    const job = pick.job
    upkeepBusy = true
    ran.add(job.id)
    agent.log.info('build upkeep: starting', { id: job.id, name: job.name, why: pick.reason, kept: kept.length })
    void agent.act('build_upkeep', { job: job.id }, { caller: { kind: 'brain', name: 'build-upkeep' }, priority: PRIORITY.idle })
      .then(r => {
        agent.log.info('build upkeep', { id: job.id, name: job.name, ok: r.ok, result: r.message.slice(0, 200) })
        const d = r.data as { repaired?: number, left?: number } | undefined
        if (r.ok && ((d?.repaired ?? 0) > 0 || (d?.left ?? 0) > 0)) {
          const online = agent.adapter.players?.() ?? []
          const owner = online.find(p => agent.isOwner(p) && p !== agent.username)
          if (owner) agent.whisper(owner, r.message.slice(0, 200))
        }
        // a failed upkeep waits for its next round; one cut short (a code reload, a preemption) goes again soon
        if (!r.ok && !/reloading code|aborted|preempted|interrupted|replaced|cancel/i.test(r.message)) updateJob(agent, job.id, j => ({ ...j, upkeep: { ...(j.upkeep ?? { checked: 0, missing: 0, repaired: 0, left: 0, kept: j.playerMade?.length ?? 0 }), at: Date.now(), design: prints.get(printKey(j)) } }))
      })
      .catch(() => {})
      .finally(() => { upkeepBusy = false })
  }, 60_000)
}

export const buildJobs = () => defineSkill({
  name: 'build_jobs',
  capabilities: ['move', 'place'],
  description: 'Status and control of big build jobs (any big build: the ice palace, big blueprints), upkeep of finished ones, remembering blocks players add and sending hostile mobs away from the site.',
  actions: [buildStatus, buildJob, buildJobRun, buildUpkeep, scanBlocks],
  setup (agent, bot, scope) { setupJobs(agent, bot as Bot, scope); setupEviction(agent, bot as Bot, scope) },
  headline: agent => buildHeadline(agent),
  observe (agent) {
    const j = loadJobs(agent).active
    return j ? { buildJob: { name: j.name, status: j.status, sections: `${j.done.length}/${j.plan?.length ?? j.sections}`, ...(j.current !== undefined ? { current: j.current + 1 } : {}) } } : {}
  },
  status (agent) {
    const line = buildHeadline(agent)
    return line ? [line] : []
  }
})

