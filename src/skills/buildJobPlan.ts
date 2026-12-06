// Build jobs: the pure parts. Every big build (the ice palace, a big library blueprint, a
// generated design) runs as a job with an id, its blueprint, where and which way, its sections,
// which are done, timings per section and the cells a player was seen building. One job is
// active (running or paused); finished and stopped ones go to a short history, the last finished
// one kept up by upkeep. This file holds the job model, the migration from the palace's old
// storage keys, progress (blocks, rate, ETA), the owner's operations (pause, resume, stop, skip,
// redo, swap, change), re-planning the unbuilt part of a changed design, and telling a player's
// block change from the bot's own or the world's. No bot, no world. Runtime: buildJob.ts and
// bigBuild.ts. Unit tests: test/build-job-plan.test.ts.
import { createHash } from 'node:crypto'
import { planSections, type PlanCell, type Section } from './bigBuildPlan.ts'
import type { Blueprint } from './blueprint.ts'
import { toggleSettings } from '../core/toggles.ts'

export type JobStatus = 'running' | 'paused' | 'stopped' | 'done'
export type KnobValues = Record<string, string | number | boolean>

export interface XYZ { x: number, y: number, z: number }

/** One section of a job's plan: a box of layers and columns, and the design it is built from. */
export interface JobSection extends Section {
  /** Index into job.designs (a changed design keeps the built sections on the old one). */
  design?: number
}

export interface SectionTiming { ms: number, blocks: number, at: number }

/** A block swap in the plan, for the sections that were not built when it was asked. */
export interface Swap { from: string, to: string, sections: number[] }

export interface BuildJob {
  id: string
  /** Blueprint name. */
  name: string
  /** Who runs it: 'palace' (palace.ts), 'library' (any blueprint by name). */
  kind: string
  origin: XYZ
  facing: string
  /** Number of sections (kept for the palace's old check). */
  sections: number
  /** The section boxes; missing on a migrated job until the first run fills it. */
  plan?: JobSection[]
  /** Indexes of finished sections. */
  done: number[]
  /** Sections the owner said to skip (counted as finished, not as built). */
  skipped?: number[]
  status: JobStatus
  startedAt: number
  finishedAt?: number
  stoppedAt?: number
  pausedAt?: number
  /** Section being built now. */
  current?: number
  /** The generated design's name and the knob values of each design version (change adds one). */
  generator?: string
  designs?: KnobValues[]
  swaps?: Swap[]
  timings?: Record<string, SectionTiming>
  /** Blocks still missing after each section ran. */
  missing?: Record<string, number>
  /** Cells ("x,y,z") a player was seen building: never removed. */
  playerMade?: string[]
  upkeep?: { at: number, checked: number, missing: number, repaired: number, left: number, kept: number, design?: string }
  /** The last section an upkeep in progress got through: one cut short (a reload, a stop) goes on after it. */
  upkeepCursor?: number
  /** Last progress whisper. */
  reportedAt?: number
  reportedPct?: number
  /** Kind-specific facts (the palace's site). */
  meta?: Record<string, unknown>
}

export interface JobRegistry { active?: BuildJob, history: BuildJob[] }

export const HISTORY_MAX = 10
export const PLAYER_MADE_MAX = 20_000

// ------------------------------------------------------------------ registry and migration

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isPos = (v: unknown): v is XYZ => isObj(v) && ['x', 'y', 'z'].every(k => typeof v[k] === 'number')

/** A registry from storage (anything else: empty). Pure. */
export function normalizeRegistry (raw: unknown): JobRegistry {
  if (!isObj(raw)) return { history: [] }
  const ok = (j: unknown): j is BuildJob => isObj(j) && typeof j.id === 'string' && typeof j.name === 'string' && isPos(j.origin) && Array.isArray(j.done)
  return {
    ...(ok(raw.active) ? { active: raw.active } : {}),
    history: Array.isArray(raw.history) ? raw.history.filter(ok).slice(-HISTORY_MAX) : []
  }
}

/**
 * The registry, migrated from the palace's old keys when there is none yet: palace.build
 * ({ name, origin, facing, sections, done, startedAt, finishedAt?, reported* }) becomes the
 * active job (or a finished one in the history) with the same sections done, so a build in
 * progress resumes at the same section. palace.state's site goes into meta. Pure.
 */
export function migrateRegistry (raw: unknown, legacy: { palaceBuild?: unknown, palaceState?: unknown } = {}): { registry: JobRegistry, migrated: boolean } {
  if (isObj(raw)) return { registry: normalizeRegistry(raw), migrated: false }
  const b = legacy.palaceBuild
  if (!isObj(b) || typeof b.name !== 'string' || !isPos(b.origin) || !Array.isArray(b.done)) return { registry: { history: [] }, migrated: false }
  const st = isObj(legacy.palaceState) ? legacy.palaceState : {}
  const startedAt = typeof b.startedAt === 'number' ? b.startedAt : Date.now()
  const finished = typeof b.finishedAt === 'number' ? b.finishedAt : undefined
  const job: BuildJob = {
    id: jobId(b.name, startedAt),
    name: b.name,
    kind: 'palace',
    origin: { x: b.origin.x, y: b.origin.y, z: b.origin.z },
    facing: typeof b.facing === 'string' ? b.facing : 'south',
    sections: typeof b.sections === 'number' ? b.sections : 0,
    done: [...new Set(b.done.filter((n): n is number => Number.isInteger(n)))].sort((x, y) => x - y),
    status: finished ? 'done' : 'running',
    startedAt,
    ...(finished ? { finishedAt: finished } : {}),
    generator: b.name,
    ...(typeof b.reportedAt === 'number' ? { reportedAt: b.reportedAt } : {}),
    ...(typeof b.reportedPct === 'number' ? { reportedPct: b.reportedPct } : {}),
    meta: { ...(isObj(st.site) ? { site: st.site } : {}), migratedFrom: 'palace.build' }
  }
  if (typeof st.scale === 'number') job.designs = [{ scale: st.scale }]
  return { registry: finished ? { history: [job] } : { active: job, history: [] }, migrated: true }
}

export function jobId (name: string, at: number): string {
  return `${name}-${at.toString(36)}`
}

/** A new running job. Pure. */
export function newJob (o: { name: string, kind: string, origin: XYZ, facing: string, plan: JobSection[], now: number, generator?: string, knobs?: KnobValues, meta?: Record<string, unknown> }): BuildJob {
  return {
    id: jobId(o.name, o.now),
    name: o.name,
    kind: o.kind,
    origin: o.origin,
    facing: o.facing,
    sections: o.plan.length,
    plan: o.plan,
    done: [],
    status: 'running',
    startedAt: o.now,
    ...(o.generator ? { generator: o.generator } : {}),
    ...(o.knobs ? { designs: [o.knobs] } : {}),
    ...(o.meta ? { meta: o.meta } : {})
  }
}

/** Same target: name, origin and facing. Pure. */
export function sameTarget (j: Pick<BuildJob, 'name' | 'origin' | 'facing'>, t: Pick<BuildJob, 'name' | 'origin' | 'facing'>): boolean {
  return j.name === t.name && j.facing === t.facing && j.origin.x === t.origin.x && j.origin.y === t.origin.y && j.origin.z === t.origin.z
}

/** Puts a job in the history (newest last, one entry per id). Pure. */
export function archive (reg: JobRegistry, job: BuildJob): JobRegistry {
  const history = [...reg.history.filter(j => j.id !== job.id), job].slice(-HISTORY_MAX)
  return { ...(reg.active && reg.active.id !== job.id ? { active: reg.active } : {}), history }
}

/** A job by reference: its id, its name, "active", "last", or a history number from 1 (newest). Pure. */
export function findJob (reg: JobRegistry, ref?: string): BuildJob | undefined {
  const all = [...(reg.active ? [reg.active] : []), ...[...reg.history].reverse()]
  if (!ref || ref === 'active' || ref === 'current') return all[0]
  if (ref === 'last') return reg.history.at(-1)
  if (/^\d+$/.test(ref)) return [...reg.history].reverse()[Number(ref) - 1]
  return all.find(j => j.id === ref) ?? all.find(j => j.name === ref) ?? all.find(j => j.name.includes(ref))
}

/** The finished job upkeep looks after: the newest done one. Pure. */
export function upkeepJob (reg: JobRegistry): BuildJob | undefined {
  return [...reg.history].reverse().find(j => j.status === 'done')
}

// ------------------------------------------------------------------ sections

const boxHas = (s: Pick<Section, 'y0' | 'y1' | 'x0' | 'x1'>, c: { x: number, y: number }) => c.y >= s.y0 && c.y <= s.y1 && c.x >= s.x0 && c.x <= s.x1

/**
 * The section a cell belongs to: the first in the plan whose box holds it (a changed design's
 * kept sections come first, so their cells stay theirs). -1 when none. Pure.
 */
export function sectionOf (plan: readonly Pick<Section, 'y0' | 'y1' | 'x0' | 'x1'>[], c: { x: number, y: number }): number {
  for (let i = 0; i < plan.length; i++) if (boxHas(plan[i]!, c)) return i
  return -1
}

/** The next section to build: the first neither done nor skipped. -1 when all are. Pure. */
export function nextJobSection (job: Pick<BuildJob, 'done' | 'skipped' | 'sections' | 'plan'>): number {
  const n = job.plan?.length ?? job.sections
  const done = new Set([...job.done, ...(job.skipped ?? [])])
  for (let i = 0; i < n; i++) if (!done.has(i)) return i
  return -1
}

/** The design version a section is built from. Pure. */
export const designOf = (s: Pick<JobSection, 'design'>): number => s.design ?? 0

/**
 * A changed design: the finished sections stay as they are (and on their design), the cells of
 * the new design outside them are cut into new sections after them. Returns the new plan and the
 * new done list (the kept sections, renumbered from 0). Pure.
 */
export function replanRemaining (job: Pick<BuildJob, 'plan' | 'done' | 'skipped'>, newCells: readonly PlanCell[], design: number, o: { maxBlocks?: number } = {}): { plan: JobSection[], done: number[], renumber: Map<number, number> } {
  const plan = job.plan ?? []
  const keep = new Set(job.done)
  const kept: JobSection[] = []
  const renumber = new Map<number, number>()
  for (const s of plan) {
    if (!keep.has(s.index)) continue
    renumber.set(s.index, kept.length)
    kept.push({ ...s, index: kept.length, design: designOf(s) })
  }
  const rest = newCells.filter(c => sectionOf(kept, c) < 0)
  const fresh = planSections(rest, o).map((s, i) => ({ ...s, index: kept.length + i, design }))
  return { plan: [...kept, ...fresh], done: kept.map(s => s.index), renumber }
}

// ------------------------------------------------------------------ progress

export interface JobProgress {
  sectionsDone: number
  sectionsTotal: number
  placed: number
  total: number
  pct: number
  missing: number
  current: number | null
  /** Blocks per minute over the recent sections (null: no timings yet). */
  rate: number | null
  /** Minutes to go at that rate (null: unknown). */
  etaMin: number | null
}

/** Progress of a job: sections, blocks in finished sections, the recent rate and an ETA. Pure. */
export function jobProgress (job: BuildJob, now: number, o: { recent?: number } = {}): JobProgress {
  const plan = job.plan
  const finished = new Set(job.done)
  const skipped = new Set(job.skipped ?? [])
  const total = plan ? plan.reduce((n, s) => n + (skipped.has(s.index) ? 0 : s.blocks), 0) : 0
  const placed = plan ? plan.reduce((n, s) => n + (finished.has(s.index) && !skipped.has(s.index) ? s.blocks : 0), 0) : 0
  const sectionsTotal = plan?.length ?? job.sections
  const sectionsDone = new Set([...finished, ...skipped]).size
  const pct = total ? Math.floor((100 * placed) / total) : plan ? 100 : Math.floor((100 * sectionsDone) / Math.max(1, sectionsTotal))
  const missing = Object.values(job.missing ?? {}).reduce((n, v) => n + v, 0)
  const timed = Object.entries(job.timings ?? {}).map(([k, t]) => ({ k: Number(k), ...t })).sort((a, b) => a.at - b.at).slice(-Math.max(1, o.recent ?? 5))
  const ms = timed.reduce((n, t) => n + t.ms, 0)
  const blocks = timed.reduce((n, t) => n + t.blocks, 0)
  let rate: number | null = ms > 0 && blocks > 0 ? Math.round((blocks / (ms / 60_000)) * 10) / 10 : null
  // no timings (a migrated job): the pace since the start
  if (rate === null && placed > 0 && now > job.startedAt) rate = Math.round((placed / ((now - job.startedAt) / 60_000)) * 10) / 10
  const left = Math.max(0, total - placed)
  const etaMin = job.status === 'done' || !left ? 0 : rate ? Math.round(left / rate) : null
  return { sectionsDone, sectionsTotal, placed, total, pct, missing, current: job.current ?? null, rate, etaMin }
}

export function fmtMinutes (min: number): string {
  if (min < 90) return `${Math.max(1, Math.round(min))} min`
  return `${Math.round((min / 60) * 10) / 10} h`
}

/** The phase in words. Pure. */
export function jobPhase (job: BuildJob, p: JobProgress): string {
  if (job.status === 'done') return 'finished'
  if (job.status === 'stopped') return 'stopped'
  if (job.status === 'paused') return 'paused'
  if (p.current !== null && p.current >= 0) return `building section ${p.current + 1}/${p.sectionsTotal}`
  return p.sectionsDone >= p.sectionsTotal ? 'rechecking' : 'building'
}

/** The full status of a job (build_status). Pure. */
export function fmtJobStatus (job: BuildJob, now: number): string {
  const p = jobProgress(job, now)
  const parts = [`${job.name} at ${job.origin.x} ${job.origin.y} ${job.origin.z} facing ${job.facing}: ${jobPhase(job, p)}`]
  parts.push(`sections ${p.sectionsDone}/${p.sectionsTotal}${job.skipped?.length ? ` (${job.skipped.length} skipped)` : ''}`)
  if (p.total) parts.push(`blocks ${p.placed}/${p.total} (${p.pct}%)`)
  if (p.missing) parts.push(`${p.missing} blocks missing so far`)
  if (p.rate !== null && job.status !== 'done') parts.push(`${p.rate} blocks/min`)
  if (p.etaMin !== null && job.status === 'running' && p.etaMin > 0) parts.push(`ETA ${fmtMinutes(p.etaMin)}`)
  if (job.status === 'done' && job.finishedAt) parts.push(`took ${fmtMinutes((job.finishedAt - job.startedAt) / 60_000)}`)
  if (job.playerMade?.length) parts.push(`${job.playerMade.length} player-made cells left alone`)
  if (job.swaps?.length) parts.push(`swaps ${job.swaps.map(s => `${s.from}->${s.to}`).join(', ')}`)
  if ((job.designs?.length ?? 0) > 1) parts.push(`design changed ${job.designs!.length - 1}x`)
  if (job.upkeep) parts.push(`upkeep ${fmtMinutes((now - job.upkeep.at) / 60_000)} ago: ${job.upkeep.missing} missing, ${job.upkeep.repaired} repaired, ${job.upkeep.left} left`)
  return parts.join('; ')
}

/** One short line for the chat status: "build ice_palace 41% (12/29), ETA 3.2 h". Pure. */
export function jobHeadline (job: BuildJob, now: number): string {
  const p = jobProgress(job, now)
  const eta = job.status === 'running' && p.etaMin ? `, ETA ${fmtMinutes(p.etaMin)}` : ''
  const state = job.status === 'running' ? '' : ` ${job.status}`
  return `build ${job.name}${state} ${p.pct}% (${p.sectionsDone}/${p.sectionsTotal} sections)${eta}`
}

/** The section list (build_job sections). Pure. */
export function fmtSections (job: BuildJob, max = 40): string {
  const plan = job.plan
  if (!plan) return `${job.sections} sections, ${job.done.length} done (the boxes are worked out on the next run)`
  const done = new Set(job.done)
  const skipped = new Set(job.skipped ?? [])
  const rows = plan.slice(0, max).map(s => {
    const mark = skipped.has(s.index) ? 'skipped' : done.has(s.index) ? 'done' : job.current === s.index ? 'now' : 'todo'
    const t = job.timings?.[s.index]
    const took = t ? ` ${fmtMinutes(t.ms / 60_000)}` : ''
    return `${s.index + 1}: y${s.y0}-${s.y1} x${s.x0}-${s.x1} ${s.blocks} blocks ${mark}${took}`
  })
  return rows.join(' | ') + (plan.length > max ? ` | ... ${plan.length - max} more` : '')
}

// ------------------------------------------------------------------ operations

export type JobOp =
  | { op: 'pause' } | { op: 'resume' } | { op: 'stop' }
  | { op: 'skip', section: number } | { op: 'redo', section: number }
  | { op: 'swap', from: string, to: string }

/**
 * Applies an owner's operation to a job (section numbers from 1, as shown). Returns the new job
 * and what to say, or an error. Pure.
 */
export function applyJobOp (job: BuildJob, o: JobOp, now: number): { job: BuildJob, message: string } | { error: string } {
  const n = job.plan?.length ?? job.sections
  const idx = (s: number) => (Number.isInteger(s) && s >= 1 && s <= n ? s - 1 : null)
  switch (o.op) {
    case 'pause':
      if (job.status === 'paused') return { job, message: `${job.name} is already paused` }
      if (job.status !== 'running') return { error: `${job.name} is ${job.status}, nothing to pause` }
      return { job: { ...job, status: 'paused', pausedAt: now }, message: `paused ${job.name} (${job.done.length}/${n} sections); resume goes on from there` }
    case 'resume':
      if (job.status === 'running') return { job, message: `${job.name} is running` }
      if (job.status === 'done' && nextJobSection(job) < 0) return { error: `${job.name} is finished (redo <n> rebuilds a section)` }
      return { job: { ...job, status: 'running', pausedAt: undefined, stoppedAt: undefined }, message: `resuming ${job.name} at section ${nextJobSection(job) + 1}/${n}` }
    case 'stop':
      if (job.status === 'stopped' || job.status === 'done') return { error: `${job.name} is already ${job.status}` }
      return { job: { ...job, status: 'stopped', stoppedAt: now, current: undefined }, message: `stopped ${job.name} at ${job.done.length}/${n} sections; what is built stays` }
    case 'skip': {
      const i = idx(o.section)
      if (i === null) return { error: `no section ${o.section} (1 to ${n})` }
      if (job.done.includes(i)) return { error: `section ${o.section} is already built` }
      return { job: { ...job, skipped: [...new Set([...(job.skipped ?? []), i])].sort((a, b) => a - b) }, message: `skipping section ${o.section}` }
    }
    case 'redo': {
      const i = idx(o.section)
      if (i === null) return { error: `no section ${o.section} (1 to ${n})` }
      const reopened = job.status === 'done' ? { status: 'running' as const, finishedAt: undefined } : {}
      return { job: { ...job, ...reopened, done: job.done.filter(d => d !== i), skipped: (job.skipped ?? []).filter(d => d !== i) }, message: `section ${o.section} will be built again` }
    }
    case 'swap': {
      const from = blockName(o.from)
      const to = blockName(o.to)
      if (!from || !to) return { error: 'swap needs two block names, e.g. swap packed_ice blue_ice' }
      if (from === to) return { error: 'that is the same block' }
      const finished = new Set([...job.done, ...(job.skipped ?? [])])
      const sections = Array.from({ length: n }, (_, i) => i).filter(i => !finished.has(i))
      if (!sections.length) return { error: 'every section is built: nothing left to swap in' }
      return { job: { ...job, swaps: [...(job.swaps ?? []), { from, to, sections }] }, message: `${from} becomes ${to} in the ${sections.length} sections still to build` }
    }
  }
}

/** A block name from a player's word ("Blue Ice" -> blue_ice, "minecraft:ice" -> ice); null if not one. Pure. */
export function blockName (raw: string): string | null {
  const t = raw.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_')
  return /^[a-z0-9_]{2,64}$/.test(t) ? t : null
}

/** The swaps for one section, oldest first: block -> block. Pure. */
export function swapsFor (job: Pick<BuildJob, 'swaps'>, section: number): Record<string, string> {
  const out: Record<string, string> = {}
  for (const s of job.swaps ?? []) {
    if (!s.sections.includes(section)) continue
    for (const [k, v] of Object.entries(out)) if (v === s.from) out[k] = s.to
    out[s.from] ??= s.to
  }
  return out
}

/** A blueprint with blocks swapped: every role whose block is a key takes the other block (and accepts only it). Pure. */
export function swapBlueprint (bp: Blueprint, swaps: Record<string, string>): Blueprint {
  if (!Object.keys(swaps).length) return bp
  const roles: Blueprint['roles'] = {}
  for (const [name, role] of Object.entries(bp.roles)) {
    const to = swaps[role.default]
    if (!to) { roles[name] = role; continue }
    const { accept: _drop, ...rest } = role
    roles[name] = { ...rest, default: to }
  }
  return { ...bp, roles }
}

/**
 * Knob values from "scale=0.8 useIce=false" (or "scale 0.8"), checked against the knobs:
 * numbers clamped, lists enforced, unknown keys reported. Pure.
 */
export function parseKnobText (text: string, knobs: Record<string, { default: string | number | boolean, values?: (string | number | boolean)[], min?: number, max?: number }>): { values: KnobValues, problems: string[] } {
  const values: KnobValues = {}
  const problems: string[] = []
  const pairs = [...text.matchAll(/([A-Za-z][\w.]*)\s*[=:\s]\s*([^\s,;]+)/g)]
  if (!pairs.length) problems.push(`give knobs as name=value (${Object.keys(knobs).join(', ') || 'this design has none'})`)
  for (const [, k, raw] of pairs) {
    const key = Object.keys(knobs).find(n => n.toLowerCase() === k!.toLowerCase())
    if (!key) { problems.push(`unknown knob ${k} (knobs: ${Object.keys(knobs).join(', ') || 'none'})`); continue }
    const knob = knobs[key]!
    let v: string | number | boolean
    if (typeof knob.default === 'number') {
      const n = Number(raw)
      if (!Number.isFinite(n)) { problems.push(`${key} needs a number`); continue }
      v = Math.min(knob.max ?? Infinity, Math.max(knob.min ?? -Infinity, n))
    } else if (typeof knob.default === 'boolean') {
      if (!/^(true|false|yes|no|on|off)$/i.test(raw!)) { problems.push(`${key} is true or false`); continue }
      v = /^(true|yes|on)$/i.test(raw!)
    } else v = raw!
    if (knob.values && !knob.values.some(x => String(x) === String(v))) { problems.push(`${key} is one of ${knob.values.join(', ')}`); continue }
    values[key] = v
  }
  return { values, problems }
}

// ------------------------------------------------------------------ upkeep

/** Upkeep is due: on, the job finished, and the last check (or the finish) at least `everyMin` ago. Pure. */
export function upkeepDue (job: Pick<BuildJob, 'status' | 'finishedAt' | 'upkeep' | 'upkeepCursor'> | undefined, now: number, o: { enabled: boolean, everyMin: number, design?: string, retryLeft?: boolean }): boolean {
  if (!o.enabled || !job || job.status !== 'done') return false
  if (job.upkeepCursor !== undefined) return true // a pass cut short (reload, another action) goes on as soon as the bot is free
  if (o.design && job.upkeep?.design !== o.design) return true // the design changed since the last pass: build the change now
  if (o.retryLeft && (job.upkeep?.left ?? 0) > 0) return true // new code since a pass that left blocks: it may get them now
  const last = job.upkeep?.at ?? job.finishedAt ?? 0
  return now - last >= Math.max(1, o.everyMin) * 60_000
}

// ------------------------------------------------------------------ who changed a block

export interface BlockChange { pos: XYZ, from: string, to: string, at: number }

export interface ChangeFacts {
  /** The bot placed it (its own-block memory, saved or recent). */
  own: boolean
  /** The new block is what the plan wants in that cell. */
  planned: boolean
  /** Distance from the bot to the cell. */
  botDist: number
  /** Other players (not the bot) near the cell: distance and ms since they last swung an arm. */
  players: { name: string, dist: number, swungAgoMs?: number }[]
}

export type Attribution = 'player' | 'bot' | 'natural' | 'none'

const REPLACEABLE = /^(air|cave_air|void_air|water|lava|bubble_column|short_grass|grass|tall_grass|fern|large_fern|snow|dead_bush|vine|seagrass|tall_seagrass|fire|soul_fire|light)$/
const FAMILY: RegExp[] = [
  /^(water|lava|ice|frosted_ice|obsidian|cobblestone|stone|basalt|bubble_column)$/,
  /^(dirt|grass_block|mycelium|podzol|farmland|dirt_path|coarse_dirt|rooted_dirt|mud)$/,
  /^(snow|snow_block|powder_snow)$/,
  /_leaves$/,
  /(_concrete_powder|_concrete)$/,
  /^(wheat|carrots|potatoes|beetroots|melon_stem|pumpkin_stem|attached_melon_stem|attached_pumpkin_stem|melon|pumpkin|sweet_berry_bush|cocoa|nether_wart|bamboo|bamboo_sapling|sugar_cane|cactus|kelp|kelp_plant|cave_vines|cave_vines_plant|twisting_vines|twisting_vines_plant|weeping_vines|weeping_vines_plant|chorus_plant|chorus_flower|[a-z_]+_sapling|[a-z_]+_log|azalea|flowering_azalea)$/,
  /^(copper_block|exposed_copper|weathered_copper|oxidized_copper)$|(^|_)(exposed|weathered|oxidized)?_?cut_copper/,
  /^(sculk|sculk_vein|sculk_catalyst|sculk_sensor|sculk_shrieker)$/
]
/** Blocks that fall (a falling block landing looks like a placement). */
const FALLS = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|pointed_dripstone|[a-z_]+_concrete_powder|dragon_egg|scaffolding)$/

/** The world changed it (fluids, ice, snow, grass, crops, leaves, copper): not a person. Pure. */
export function naturalChange (from: string, to: string): boolean {
  if (FAMILY.some(re => re.test(from) && re.test(to))) return true
  if (REPLACEABLE.test(from) && FALLS.test(to)) return true
  return false
}

/**
 * Who changed a block in a job's area: 'none' when nothing worth keeping is there now (air,
 * plants, the same block), 'natural' for the world's own changes, 'bot' for its own placements,
 * and 'player' only when a player stood within reach and swung an arm just then, or stood within
 * reach while the bot was too far to have done it. When unsure it is not a player's: the
 * natural-block rule still protects anything that doesn't look natural. Pure.
 */
export function attributeChange (ch: BlockChange, f: ChangeFacts, o: { reach?: number, swingMs?: number } = {}): Attribution {
  const reach = o.reach ?? 6
  const swingMs = o.swingMs ?? 1500
  if (ch.from === ch.to) return 'none'
  if (REPLACEABLE.test(ch.to)) return 'none'
  if (f.own) return 'bot'
  if (naturalChange(ch.from, ch.to)) return 'natural'
  const near = f.players.filter(p => p.dist <= reach)
  if (!near.length) return f.botDist <= reach ? 'bot' : 'natural'
  if (near.some(p => p.swungAgoMs !== undefined && p.swungAgoMs <= swingMs)) return 'player'
  if (f.botDist > reach) return 'player'
  return f.planned ? 'bot' : 'player'
}

/** The player-made set after a change: marked for 'player', unmarked when the cell is empty again or the bot built it. Pure. */
export function updateMarks (marks: readonly string[], ch: BlockChange, who: Attribution, max = PLAYER_MADE_MAX): { marks: string[], changed: boolean } {
  const k = `${ch.pos.x},${ch.pos.y},${ch.pos.z}`
  const has = marks.includes(k)
  if (who === 'player') return has ? { marks: [...marks], changed: false } : { marks: [...marks, k].slice(-max), changed: true }
  if (has && (REPLACEABLE.test(ch.to) || who === 'bot')) return { marks: marks.filter(m => m !== k), changed: true }
  return { marks: [...marks], changed: false }
}

/** A cell is in a box grown by `pad`. Pure. */
export function inBox (box: { min: XYZ, max: XYZ }, p: XYZ, pad = 0): boolean {
  return p.x >= box.min.x - pad && p.x <= box.max.x + pad && p.y >= box.min.y - pad && p.y <= box.max.y + pad && p.z >= box.min.z - pad && p.z <= box.max.z + pad
}

// ------------------------------------------------------------------ settings

export interface BuildJobSettings {
  /** Re-check the last finished job now and then and repair it. */
  upkeep: boolean
  upkeepMinutes: number
  /** Watch the job's area for blocks players put there. */
  watch: boolean
  /** A build request this big (blocks) in creative runs as a job in sections. */
  jobMinBlocks: number
  /** Most blocks per section of a job made by build. */
  sectionBlocks: number
}

export const BUILD_JOB_SETTINGS: BuildJobSettings = { upkeep: false, upkeepMinutes: 30, watch: false, jobMinBlocks: 1500, sectionBlocks: 1400 }

/** settings.build's job keys with per-key fallback to the defaults. Pure. */
export function buildJobSettings (raw: unknown): BuildJobSettings {
  const s = toggleSettings('build', raw, BUILD_JOB_SETTINGS)
  return { upkeep: s.upkeep, upkeepMinutes: s.upkeepMinutes, watch: s.watch, jobMinBlocks: s.jobMinBlocks, sectionBlocks: s.sectionBlocks }
}

/** A short fingerprint of a design's blocks: upkeep goes again at once when it changes. Pure. */
export function designPrint (bp: object): string {
  const { description: _d, meta: _m, ...blocks } = bp as Record<string, unknown>
  return createHash('sha1').update(JSON.stringify(blocks)).digest('hex').slice(0, 16)
}
