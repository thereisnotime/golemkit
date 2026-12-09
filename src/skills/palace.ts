// The ice palace: scouting a snowy site, asking the owner, and building the palace in creative.
// palace_plan shows the design (counts, checks, text previews); palace_scout looks at ring points
// round a start (flying in creative) for a flat, snowy, empty square away from spawn, the places
// in settings.palace.avoid and other bots' bases, and whispers the owner the spot; palace_answer
// takes the owner's yes (build there) or no (look further); palace_build builds or resumes it
// section by section (bigBuild.ts), whispering progress now and then. Never in survival: then it
// says how many blocks it would need. The design is icePalacePlan.ts, the site rules
// palaceSitePlan.ts; docs/guide/ice-palace.md.
import type { Bot } from 'mineflayer'
import type { Block } from 'prismarine-block'
import { readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { ActionContext } from '../core/index.ts'
import { defineSkill, defineAction, z, ok, fail, checkAborted, sleep, fmtPos, travel } from '../core/index.ts'
import { vec, isReplaceable } from './world.ts'
import { isNaturalBlock, type Facing } from './blueprint.ts'
import { isCreative, cruiseTo } from './creative.ts'
import { designIcePalace, validatePalace, palaceCounts, palaceBlueprint, palaceTopView, palaceFrontView, PREVIEW_LEGEND, type PalaceDesign } from './icePalacePlan.ts'
import { ringPoints, judgeSite, samplePoints, siteRules, palaceSettings, avoidList, avoidFromStore, type Avoid, type Sample, type XZ, type PalaceSettings } from './palaceSitePlan.ts'
import { buildBig } from './bigBuild.ts'
import { shouldReport, hoursLeft } from './bigBuildPlan.ts'
import { fmtJobStatus, type BuildJob } from './buildJobPlan.ts'
import { loadJobs, updateJob, registerJobDesign, registerJobRunner } from './buildJobStore.ts'
import { onCachesGone, cachesGone } from './generationCache.ts'

const STATE_KEY = 'palace.state'
/** The palace's build job name (the generated design it is made from). */
const DESIGN = 'ice_palace'
/** An answer this soon after the last one is the same answer (the LLM and the chat brain both heard it). */
const ANSWER_DEDUPE_MS = 15_000

const lastNote = new WeakMap<object, string>()

export interface PalaceSpot { x: number, y: number, z: number, facing: Facing, why: string }

export interface PalaceState {
  phase: 'idle' | 'scouting' | 'awaiting' | 'building' | 'done'
  start?: XZ
  /** Next ring point to look at. */
  next: number
  candidate?: PalaceSpot
  /** The spot the owner said yes to. */
  site?: PalaceSpot
  answeredAt?: number
  scale?: number
}

type Ctx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player'>

export function palaceState (agent: Ctx['agent']): PalaceState {
  return agent.storage.get<PalaceState | undefined>(STATE_KEY) ?? { phase: 'idle', next: 0 }
}
function setState (agent: Ctx['agent'], st: PalaceState): void { agent.storage.set(STATE_KEY, st) }

let cached: { scale: number, design: PalaceDesign } | null = null
onCachesGone(() => { cached = null })
/** The design for a scale (cached: it takes a fraction of a second; not after this code generation is gone). */
export function palaceDesign (scale: number): PalaceDesign {
  if (cached?.scale === scale) return cached.design
  const design = designIcePalace({ scale })
  if (!cachesGone()) cached = { scale, design }
  return design
}

/** Owners to tell: the asker if an owner, else every owner online (or the first owner). */
function tell (ctx: Ctx, text: string): void {
  const { agent, bot } = ctx
  const online = Object.keys(bot.players ?? {})
  const owners = agent.owners.map(o => online.find(p => p.toLowerCase() === o) ?? o)
  const to = ctx.player && agent.isOwner(ctx.player) ? [ctx.player] : owners.filter(o => online.includes(o))
  for (const p of (to.length ? to : owners.slice(0, 1))) agent.whisper(p, text)
}

/** Places to avoid, with other bots' homes read from their stores (missing files skipped). */
function avoids (ctx: Ctx, s: PalaceSettings): Avoid[] {
  const fromStores: Avoid[] = []
  for (const st of s.avoidStores) {
    const file = isAbsolute(st.file) ? st.file : join(ctx.agent.dataDir ?? '.', st.file)
    try { fromStores.push(...avoidFromStore(JSON.parse(readFileSync(file, 'utf8')), st.name, st.radius)) } catch { /* not there: skip */ }
  }
  return avoidList(s, fromStores)
}

/** The biome name of a block (a server-synced registry keeps names only as keys). */
function biomeOf (bot: Bot, b: Block | null): string | null {
  const raw = (b as (Block & { biome?: { name?: string, id?: number } }) | null)?.biome
  if (!raw) return null
  if (raw.name) return raw.name.replace(/^minecraft:/, '')
  const byName = (bot.registry as { biomesByName?: Record<string, { id?: number }> }).biomesByName ?? {}
  const k = Object.keys(byName).find(n => byName[n]?.id === raw.id && raw.id !== undefined)
  return k ? k.replace(/^minecraft:/, '') : null
}

const SKIP = (n: string) => isReplaceable(n) || n.endsWith('_leaves') || n === 'snow' || n === 'powder_snow'
const LOG = /(_log|_wood|_stem)$/

/** Samples the square round a centre: ground, top block, biome; logs and player-made blocks seen. */
function sampleSite (ctx: Ctx, center: XZ, size: number): { samples: Sample[], logs: number, built: number } {
  const { bot } = ctx
  const fromY = Math.min(319, Math.floor(bot.entity.position.y) + 40)
  let logs = 0
  let built = 0
  const samples: Sample[] = []
  for (const p of samplePoints(center, size, 3)) {
    let y: number | null = null
    let top = ''
    let biome: string | null = null
    for (let yy = fromY; yy > fromY - 140 && yy > -64; yy--) {
      const b = bot.blockAt(vec(bot, p.x, yy, p.z))
      if (!b) break
      if (SKIP(b.name)) continue
      if (LOG.test(b.name)) { logs++; continue }
      if (!isNaturalBlock(b.name)) built++
      y = yy
      top = b.name
      biome = biomeOf(bot, b)
      break
    }
    samples.push({ x: p.x, z: p.z, y, top, biome })
  }
  return { samples, logs, built }
}

const describe = (s: PalaceSpot) => `${fmtPos(s)} (${s.why})`

/** Looks at ring points from state.next on until one passes; stores and whispers it. */
async function scout (ctx: Ctx, s: PalaceSettings, st: PalaceState): Promise<{ ok: boolean, message: string }> {
  const { bot, agent, signal, log } = ctx
  const design = palaceDesign(s.scale)
  const rules = siteRules({ size: design.width + 10, biomes: s.biomes, maxSpread: s.maxSpread, maxLogs: s.maxLogs, playerRadius: s.playerRadius, maxDip: design.options.footing, avoid: avoids(ctx, s) })
  const start = st.start ?? { x: Math.floor(bot.entity.position.x), z: Math.floor(bot.entity.position.z) }
  st.start = start
  const points = ringPoints(start, s.ringStep, s.rings, rules.avoid, rules.size / 2)
  st.phase = 'scouting'
  setState(agent, st)
  const reasons: string[] = []
  for (let i = st.next; i < points.length; i++) {
    checkAborted(signal)
    const p = points[i]!
    st.next = i + 1
    setState(agent, st)
    const dest = vec(bot, p.x + 0.5, Math.min(300, Math.floor(bot.entity.position.y) + 10), p.z + 0.5)
    if (Math.hypot(bot.entity.position.x - p.x, bot.entity.position.z - p.z) > 8) {
      const flown = isCreative(bot) && await cruiseTo(bot, dest, signal).catch(e => { checkAborted(signal); return false })
      if (!flown) await travel(bot, { x: p.x, z: p.z }, signal, { range: 6 }).catch(e => { checkAborted(signal); log.debug('palace scout: travel', { error: (e as Error).message }) })
    }
    await sleep(2000, signal) // chunks round the spot
    const { samples, logs, built } = sampleSite(ctx, p, rules.size)
    const players = Object.values(bot.players ?? {}).filter(pl => pl.username !== bot.username && !agent.isOwner(pl.username) && pl.entity &&
      Math.hypot(pl.entity.position.x - p.x, pl.entity.position.z - p.z) < rules.playerRadius).length
    const half = Math.floor(rules.size / 2)
    const corners = [[0, 0], [-half, -half], [half, -half], [-half, half], [half, half]].map(([dx, dz]) => ({ x: p.x + dx!, y: Math.floor(bot.entity.position.y), z: p.z + dz! }))
    const prot = corners.some(c => agent.protectedAreas.isProtected(c))
    const v = judgeSite({ center: p, samples, logs, built, protected: prot, players }, rules, start)
    log.info('palace scout: site', { at: `${p.x} ${p.z}`, ok: v.ok, why: v.why })
    if (!v.ok || v.ground === null) { reasons.push(`${p.x} ${p.z}: ${v.why}`); continue }
    const spot: PalaceSpot = { x: p.x, y: v.ground + 1, z: p.z, facing: 'south', why: v.why }
    st.candidate = spot
    st.phase = 'awaiting'
    setState(agent, st)
    const fromSpawn = Math.round(Math.hypot(p.x - s.spawn.x, p.z - s.spawn.z))
    tell(ctx, `found a spot for the ice palace at ${fmtPos(spot)}: ${v.why}, ${fromSpawn} blocks from spawn. Say "${bot.username.toLowerCase()} yes" to build or "${bot.username.toLowerCase()} no, next" for another`)
    return { ok: true, message: `proposed ${describe(spot)}; waiting for the owner's yes` }
  }
  st.phase = 'idle'
  setState(agent, st)
  const msg = `no site for the ice palace in ${s.rings} rings round ${start.x} ${start.z}${reasons.length ? ` (last: ${reasons.slice(-3).join('; ')})` : ''}`
  tell(ctx, msg)
  return { ok: false, message: msg }
}

/** The palace's build job: the active one, else the newest one in the history. */
export function palaceJob (agent: Ctx['agent']): BuildJob | undefined {
  const reg = loadJobs(agent)
  return reg.active?.name === DESIGN ? reg.active : [...reg.history].reverse().find(j => j.name === DESIGN)
}

/** Builds (or resumes) the palace at a spot, whispering progress. */
async function build (ctx: Ctx, s: PalaceSettings, spot: PalaceSpot): Promise<{ ok: boolean, message: string }> {
  const { bot, agent } = ctx
  const design = palaceDesign(s.scale)
  const bp = palaceBlueprint(design)
  const origin = { x: spot.x, y: spot.y - design.groundLayer - 1, z: spot.z }
  const active = loadJobs(agent).active
  if (active?.name === DESIGN && active.status === 'paused') return { ok: false, message: `the ice palace is paused at ${active.done.length}/${active.sections} sections; build_job resume goes on` }
  const st = palaceState(agent)
  if (!isCreative(bot)) {
    const n = palaceCounts(design).total
    tell(ctx, `put me in creative for the ice palace, or I'd need ~${n} blocks`)
    return { ok: false, message: `not in creative: the ice palace needs ~${n} blocks; put me in creative` }
  }
  st.phase = 'building'
  st.site = spot
  setState(agent, st)
  const r = await buildBig(ctx, bp, origin, spot.facing, {
    kind: 'palace',
    generator: DESIGN,
    knobs: { scale: s.scale },
    meta: { site: spot },
    maxBlocks: s.sectionBlocks,
    keep: /_(sword|pickaxe|axe|shovel)$|^(bread|cooked_)/,
    progress: (pct, job) => {
      const now = Date.now()
      if (!shouldReport(pct, now, { pct: job.reportedPct, at: job.reportedAt }, { stepPct: s.reportEveryPct, minGapMs: s.reportMinMinutes * 60_000 })) return
      updateJob(agent, job.id, j => ({ ...j, reportedPct: pct, reportedAt: now }))
      const left = hoursLeft(pct, job.startedAt, now)
      if (pct < 100) tell(ctx, `ice palace ${pct}% done${left !== null ? `, about ${left} h to go` : ''}`)
    }
  })
  const after = palaceState(agent)
  after.phase = r.ok ? 'done' : 'building'
  setState(agent, after)
  // a pause or stop the owner asked for needs no whisper: build_job already answered
  const held = (r.data as { paused?: boolean, stopped?: boolean } | undefined)
  // only a finish or a new reason is worth a whisper: the same failure again stays in the log
  const note = r.ok ? `the ice palace is finished at ${fmtPos(spot)}. ${r.message}` : `ice palace stopped: ${r.message.slice(0, 180)}`
  if (!held?.paused && !held?.stopped && (r.ok || lastNote.get(ctx.agent) !== note.replace(/\d+%|\d+\/\d+/g, ''))) { lastNote.set(ctx.agent, note.replace(/\d+%|\d+\/\d+/g, '')); tell(ctx, note) }
  return r
}

const ownerOnly = (ctx: Ctx) => (ctx.player && !ctx.agent.isOwner(ctx.player) ? `only my owner decides about the palace, ${ctx.player}` : null)

const palacePlan = defineAction({
  name: 'palace_plan',
  description: 'The ice palace design: size, block counts by material, the checks (every block held, every walkable cell lit, the entrance reachable, no ice that would melt) and text previews (top view, front view from the south).',
  params: z.object({
    scale: z.number().min(0.35).max(1.5).optional().describe('size: 1 = full (61 x 61, ~70 high); default settings.palace.scale'),
    preview: z.boolean().default(false).describe('add the top and front views'),
    step: z.number().int().min(1).max(4).default(2).describe('preview resolution: 1 every block, 2 every other')
  }),
  exclusive: false,
  run (ctx, p) {
    const s = palaceSettings(ctx.agent.settings.palace)
    const d = palaceDesign(p.scale ?? s.scale)
    const v = validatePalace(d)
    const c = palaceCounts(d)
    const mats = Object.entries(c.blocks).filter(([k]) => k !== 'footing').map(([k, n]) => `${n} ${k}`).join(', ')
    const views = p.preview ? `\ntop (north up):\n${palaceTopView(d, p.step)}\nfront (from the south):\n${palaceFrontView(d, p.step)}\n${PREVIEW_LEGEND}` : ''
    return ok(`ice palace ${d.width}x${d.depth}, ${d.height} high: ${c.total} blocks (${mats}) plus up to ${c.footing} footing where the ground dips; checks ${v.ok ? 'pass' : `fail: ${v.problems.join('; ')}`}${views}`,
      { width: d.width, depth: d.depth, height: d.height, blocks: c.blocks, total: c.total, ok: v.ok })
  }
})

const palaceScout = defineAction({
  name: 'palace_scout',
  description: 'Looks for a site for the ice palace: flies (creative) or walks to points on rings round a start, and checks each square for a snowy biome, flat ground, no water, few trees, no player builds, no protection, no players near, far from world spawn and the places to avoid. Whispers the owner the first good spot and waits for their yes (palace_answer). Calling it again goes on from the next point.',
  params: z.object({
    x: z.number().optional().describe('start of the rings; default where it is (or where the last scouting started)'),
    z: z.number().optional(),
    restart: z.boolean().default(false).describe('start the rings over')
  }),
  longRunning: true,
  async run (ctx, p) {
    const no = ownerOnly(ctx)
    if (no) return fail(no)
    const s = palaceSettings(ctx.agent.settings.palace)
    const st = palaceState(ctx.agent)
    if (p.restart || p.x !== undefined) { st.next = 0; st.start = p.x !== undefined && p.z !== undefined ? { x: Math.floor(p.x), z: Math.floor(p.z) } : undefined }
    const r = await scout(ctx, s, st)
    return r.ok ? ok(r.message) : fail(r.message)
  }
})

const palaceAnswer = defineAction({
  name: 'palace_answer',
  description: 'The owner\'s answer to the proposed palace site: yes builds the ice palace there (creative only, takes hours, resumable), no looks for the next site, stop ends the scouting.',
  params: z.object({ answer: z.enum(['yes', 'no', 'stop']) }),
  longRunning: true,
  async run (ctx, p) {
    const no = ownerOnly(ctx)
    if (no) return fail(no)
    const { agent } = ctx
    const s = palaceSettings(agent.settings.palace)
    const st = palaceState(agent)
    if (st.answeredAt && Date.now() - st.answeredAt < ANSWER_DEDUPE_MS) return ok('already answered')
    if (st.phase !== 'awaiting' || !st.candidate) return fail(`nothing to answer: ${st.phase === 'building' ? 'the palace is being built' : 'no site proposed (palace_scout finds one)'}`)
    st.answeredAt = Date.now()
    if (p.answer === 'stop') { st.phase = 'idle'; st.candidate = undefined; setState(agent, st); return ok('stopped looking for a palace site') }
    if (p.answer === 'no') {
      st.candidate = undefined
      setState(agent, st)
      const r = await scout(ctx, s, st)
      return r.ok ? ok(r.message) : fail(r.message)
    }
    const spot = st.candidate
    setState(agent, st)
    const r = await build(ctx, s, spot)
    return r.ok ? ok(r.message) : fail(r.message)
  }
})

const palaceBuild = defineAction({
  name: 'palace_build',
  description: 'Builds or resumes the ice palace (creative only): at x y z (y = the ground level the terrace stands on, centre of the footprint, entrance south) or at the site the owner approved. Section by section, progress saved, so calling it again resumes. In survival it refuses and says how many blocks it would need.',
  params: z.object({
    x: z.number().optional(),
    y: z.number().optional(),
    z: z.number().optional(),
    facing: z.enum(['north', 'east', 'south', 'west']).optional().describe('side the entrance faces (default south)')
  }),
  longRunning: true,
  async run (ctx, p) {
    const no = ownerOnly(ctx)
    if (no) return fail(no)
    const s = palaceSettings(ctx.agent.settings.palace)
    const st = palaceState(ctx.agent)
    let spot: PalaceSpot | undefined
    if (p.x !== undefined && p.y !== undefined && p.z !== undefined) spot = { x: Math.floor(p.x), y: Math.floor(p.y) + 1, z: Math.floor(p.z), facing: p.facing ?? 'south', why: 'given' }
    else spot = st.site
    if (!spot) return fail('no approved site: give x y z, or palace_scout and say yes')
    if (p.facing) spot = { ...spot, facing: p.facing }
    const r = await build(ctx, s, spot)
    return r.ok ? ok(r.message) : fail(r.message)
  }
})

const palaceStatus = defineAction({
  name: 'palace_status',
  description: 'Where the ice palace stands: scouting, waiting for the owner, or its build job (the same as build_status for the palace: sections, blocks, rate, ETA).',
  params: z.object({}),
  exclusive: false,
  run (ctx) {
    const st = palaceState(ctx.agent)
    const job = palaceJob(ctx.agent)
    const parts = [`phase ${st.phase}`]
    if (st.candidate && st.phase === 'awaiting') parts.push(`proposed ${describe(st.candidate)}`)
    if (job) parts.push(fmtJobStatus(job, Date.now()))
    else if (st.site) parts.push(`site ${fmtPos(st.site)}`)
    return ok(parts.join('; '), { state: st, build: job })
  }
})

export const icePalace = () => defineSkill({
  name: 'ice_palace',
  capabilities: ['move', 'place'],
  description: 'Scouting a snowy site, asking the owner, and building a big ice palace in creative.',
  actions: [palacePlan, palaceScout, palaceAnswer, palaceBuild, palaceStatus],
  observe (agent) {
    const st = palaceState(agent)
    if (st.phase === 'idle') return {}
    const b = palaceJob(agent)
    return { palace: { phase: st.phase, ...(st.candidate && st.phase === 'awaiting' ? { proposed: fmtPos(st.candidate) } : {}), ...(st.site ? { site: fmtPos(st.site) } : {}), ...(b ? { sections: `${b.done.length}/${b.sections}`, job: b.status } : {}) } }
  }
})

// the palace as a job design (build_job change scale=0.8) and how a palace job resumes (build_job resume)
registerJobDesign(DESIGN, {
  make: (_agent, knobs) => palaceBlueprint(designIcePalace({ scale: Number(knobs.scale ?? 1) || 1, useIce: knobs.useIce !== false && knobs.useIce !== 'false' })),
  knobs: {
    scale: { description: 'every size and height, from the 61x61 default', default: 1, min: 0.35, max: 1.5 },
    useIce: { description: 'plain ice in tower windows where no light can melt it', default: true, values: [true, false] }
  }
})
registerJobRunner('palace', async (ctx, job) => {
  const site = (job.meta?.site as PalaceSpot | undefined) ?? palaceState(ctx.agent).site
  if (!site) return fail('the palace job has no site')
  const r = await build(ctx, palaceSettings(ctx.agent.settings.palace), site)
  return r.ok ? ok(r.message) : fail(r.message)
})
