// The group work board: bots of one group (golem.yaml `group: <name>`) share a job split into
// units. Each bot claims the lowest ready unit (its dependencies done), holds a lease on it that
// it renews while it works, and marks it done; a lease that runs out puts the unit back, a renewal
// that is refused (someone else holds it now) means the bot drops it. When every unit is done one
// bot holds the final lease and runs the final check. The board also keeps the cells players were
// seen building (marks), so no bot of the group ever removes them.
//
// Pure: plain data in, plain data out, the clock passed in. The file and lock are in
// boardStore.ts; how a big build is cut into units is in src/skills/groupBuildPlan.ts.
// Unit tests: test/group-board-plan.test.ts. Docs: docs/guide/groups.md.

export type UnitState = 'todo' | 'done' | 'skipped'

export interface BoardUnit {
  i: number
  /** Lower levels go first: a bot claims the lowest ready one. */
  level: number
  /** Units that must be done (or skipped) before this one is ready. */
  deps: number[]
  /** Amount of work (blocks), for the progress and the ETA. */
  weight: number
  state: UnitState
  holder?: string
  leaseUntil?: number
  claims?: number
  fails?: number
  /** Not ready again before this (backoff after a failure). */
  notBefore?: number
  doneBy?: string
  doneAt?: number
  ms?: number
  /** What sort of work ('clear': dig the site out before building); missing: the job's main work. */
  kind?: string
  /** Kind-specific numbers (a build unit's box: y0 y1 x0 x1). */
  area?: Record<string, number>
}

export type GroupJobStatus = 'running' | 'paused' | 'stopped' | 'done'

export interface GroupMember { seen: number, unit?: number, final?: boolean }

export interface GroupJob {
  id: string
  /** Who runs it ('build'). */
  kind: string
  /** Label: the design name. */
  name: string
  /** Kind-specific (a build's design, knobs, origin, facing). */
  spec: Record<string, unknown>
  /** The bot that posted it, and the owner who asked. */
  postedBy: string
  orderedBy?: string
  postedAt: number
  status: GroupJobStatus
  pausedAt?: number
  stoppedAt?: number
  finishedAt?: number
  units: BoardUnit[]
  /** Cells ("x,y,z") players were seen building: never removed by any bot of the group. */
  marks: string[]
  members: Record<string, GroupMember>
  final?: { holder?: string, leaseUntil?: number, doneAt?: number, result?: string }
}

export interface Board {
  /** 2: units may carry a kind (a build job's clear units). Older boards are read the same. */
  version: 2
  group: string
  job?: GroupJob
  /** Finished, stopped or replaced jobs, newest last, without their units. */
  history: Omit<GroupJob, 'units' | 'marks'>[]
}

export const LEASE_MS = 60_000
export const RENEW_MS = 15_000
export const MARKS_MAX = 20_000
export const HISTORY_MAX = 5
/** A second order within this long of a posted job is the same order heard by another bot. */
export const JOIN_WINDOW_MS = 30_000

export function emptyBoard (group: string): Board {
  return { version: 2, group, history: [] }
}

/** A board read from disk: anything odd becomes an empty board for the group. Pure. */
export function normalizeBoard (raw: unknown, group: string): Board {
  if (!raw || typeof raw !== 'object') return emptyBoard(group)
  const b = raw as Partial<Board>
  const job = b.job && typeof b.job === 'object' && Array.isArray(b.job.units) ? { ...b.job, marks: Array.isArray(b.job.marks) ? b.job.marks : [], members: b.job.members ?? {} } : undefined
  return { version: 2, group: typeof b.group === 'string' ? b.group : group, ...(job ? { job } : {}), history: Array.isArray(b.history) ? b.history : [] }
}

const live = (j: GroupJob | undefined): j is GroupJob => !!j && (j.status === 'running' || j.status === 'paused')
const finished = (u: BoardUnit) => u.state === 'done' || u.state === 'skipped'
const withJob = (board: Board, job: GroupJob): Board => ({ ...board, job })
const summary = (j: GroupJob): Omit<GroupJob, 'units' | 'marks'> => {
  const { units: _u, marks: _m, ...rest } = j
  return rest
}
const archived = (board: Board, job: GroupJob): Board => ({ ...board, job: undefined, history: [...board.history, summary(job)].slice(-HISTORY_MAX) })

/** Leases that ran out put their units back; a final lease that ran out frees the final check. Pure. */
export function expireLeases (job: GroupJob, now: number): GroupJob {
  let changed = false
  const units = job.units.map(u => {
    if (u.holder && (u.leaseUntil ?? 0) <= now) { changed = true; const { holder: _h, leaseUntil: _l, ...rest } = u; return rest }
    return u
  })
  let final = job.final
  if (final?.holder && (final.leaseUntil ?? 0) <= now && !final.doneAt) { final = { ...final, holder: undefined, leaseUntil: undefined }; changed = true }
  return changed ? { ...job, units, ...(final ? { final } : {}) } : job
}

/** A unit can be claimed now: to do, nobody holds it, its dependencies finished, not backing off. Pure. */
export function isReady (job: GroupJob, u: BoardUnit, now: number): boolean {
  if (u.state !== 'todo') return false
  if (u.holder && (u.leaseUntil ?? 0) > now) return false
  if ((u.notBefore ?? 0) > now) return false
  return u.deps.every(d => { const x = job.units[d]; return !x || finished(x) })
}

export function readyUnits (job: GroupJob, now: number): BoardUnit[] {
  return job.units.filter(u => isReady(job, u, now))
}

export function allUnitsFinished (job: Pick<GroupJob, 'units'>): boolean {
  return job.units.every(finished)
}

/** The unit a bot holds now, if any. Pure. */
export function heldBy (job: GroupJob, bot: string, now: number): BoardUnit | undefined {
  return job.units.find(u => u.holder === bot && u.state === 'todo' && (u.leaseUntil ?? 0) > now)
}

export function heartbeat (board: Board, bot: string, now: number, extra: Partial<GroupMember> = {}): Board {
  if (!board.job) return board
  const members = { ...board.job.members, [bot]: { ...board.job.members[bot], ...extra, seen: now } }
  return withJob(board, { ...board.job, members })
}

export interface PostInput {
  id: string
  kind: string
  name: string
  spec: Record<string, unknown>
  units: BoardUnit[]
  by: string
  orderedBy?: string
  now: number
  /** The same job (same design, place and knobs): join it instead of posting again. */
  same?: (a: Record<string, unknown>, b: Record<string, unknown>) => boolean
  joinWindowMs?: number
}

export type PostOutcome = 'posted' | 'joined' | 'replaced' | 'resumed'

/**
 * Posts a job, or joins the one on the board: the same job running or paused (a paused one is
 * resumed), or any job another bot posted within the join window (both bots heard the same
 * order). Otherwise the job on the board (if live) is stopped and archived and the new one
 * replaces it; a finished or stopped one just goes to the history. Pure.
 */
export function postJob (board: Board, p: PostInput): { board: Board, outcome: PostOutcome, job: GroupJob } {
  const cur = board.job
  const window = p.joinWindowMs ?? JOIN_WINDOW_MS
  if (live(cur) && (p.same?.(cur.spec, p.spec) || (cur.postedBy !== p.by && p.now - cur.postedAt < window))) {
    if (cur.status === 'paused') {
      const { pausedAt: _p, ...rest } = cur
      const job: GroupJob = { ...rest, status: 'running' }
      return { board: heartbeat(withJob(board, job), p.by, p.now), outcome: 'resumed', job }
    }
    return { board: heartbeat(board, p.by, p.now), outcome: 'joined', job: cur }
  }
  let b = board
  let outcome: PostOutcome = 'posted'
  if (cur) {
    if (live(cur)) outcome = 'replaced'
    b = archived(b, live(cur) ? { ...cur, status: 'stopped', stoppedAt: p.now } : cur)
  }
  const job: GroupJob = {
    id: p.id, kind: p.kind, name: p.name, spec: p.spec, postedBy: p.by, ...(p.orderedBy ? { orderedBy: p.orderedBy } : {}),
    postedAt: p.now, status: 'running', units: p.units.map(u => ({ ...u, state: u.state ?? 'todo' })), marks: [], members: { [p.by]: { seen: p.now } }
  }
  return { board: withJob(b, job), outcome, job }
}

export interface ClaimOptions {
  leaseMs?: number
  /** Among the ready units of the lowest level, higher goes first (spread the bots out). */
  score?: (u: BoardUnit, heldByOthers: BoardUnit[]) => number
}

/**
 * The bot's claim: the unit it already holds (lease renewed), else the lowest ready unit (by
 * level, then score, then index), with a fresh lease. Nothing when the job isn't running or
 * nothing is ready. Expired leases are cleared first. Pure.
 */
export function claimUnit (board: Board, bot: string, now: number, o: ClaimOptions = {}): { board: Board, unit?: BoardUnit, renewed?: boolean } {
  if (!board.job || board.job.status !== 'running') return { board }
  const leaseMs = o.leaseMs ?? LEASE_MS
  let job = expireLeases(board.job, now)
  const mine = heldBy(job, bot, now)
  const pick = mine ?? (() => {
    const ready = readyUnits(job, now)
    if (!ready.length) return undefined
    const low = Math.min(...ready.map(u => u.level))
    const others = job.units.filter(u => u.holder && u.holder !== bot && u.state === 'todo')
    const score = (u: BoardUnit) => o.score?.(u, others) ?? 0
    return ready.filter(u => u.level === low).sort((a, b) => score(b) - score(a) || a.i - b.i)[0]
  })()
  if (!pick) return { board: heartbeat(withJob(board, job), bot, now, { unit: undefined }) }
  const unit: BoardUnit = { ...pick, holder: bot, leaseUntil: now + leaseMs, ...(mine ? {} : { claims: (pick.claims ?? 0) + 1 }) }
  job = { ...job, units: job.units.map(u => (u.i === unit.i ? unit : u)) }
  return { board: heartbeat(withJob(board, job), bot, now, { unit: unit.i }), unit, renewed: !!mine }
}

/** Renews the bot's lease on a unit: refused when it no longer holds it (expired, taken, done). Pure. */
export function renewLease (board: Board, bot: string, i: number, now: number, leaseMs = LEASE_MS): { board: Board, ok: boolean } {
  const job = board.job
  const u = job?.units[i]
  if (!job || job.status !== 'running' || !u || u.state !== 'todo' || u.holder !== bot || (u.leaseUntil ?? 0) <= now) return { board, ok: false }
  const units = job.units.map(x => (x.i === i ? { ...x, leaseUntil: now + leaseMs } : x))
  return { board: heartbeat(withJob(board, { ...job, units }), bot, now, { unit: i }), ok: true }
}

/**
 * The bot finished a unit. Done stays done; a unit to do becomes done whoever holds it (the
 * blocks are in the world either way). Pure.
 */
export function completeUnit (board: Board, bot: string, i: number, now: number, o: { ms?: number } = {}): { board: Board, ok: boolean } {
  const job = board.job
  const u = job?.units[i]
  if (!job || !u) return { board, ok: false }
  if (finished(u)) return { board, ok: true }
  const { holder: _h, leaseUntil: _l, notBefore: _n, ...rest } = u
  const done: BoardUnit = { ...rest, state: 'done', doneBy: bot, doneAt: now, ...(o.ms !== undefined ? { ms: o.ms } : {}) }
  const units = job.units.map(x => (x.i === i ? done : x))
  return { board: heartbeat(withJob(board, { ...job, units }), bot, now, { unit: undefined }), ok: true }
}

/**
 * The bot gives a unit back (stopped, preempted, or failed). A failure backs it off (backoffMs,
 * doubling per failure, at most 10 minutes); after maxFails failures it is skipped (counted as
 * finished, the final check tries it again). Only the holder can release. Pure.
 */
export function releaseUnit (board: Board, bot: string, i: number, now: number, o: { failed?: boolean, backoffMs?: number, maxFails?: number } = {}): Board {
  const job = board.job
  const u = job?.units[i]
  if (!job || !u || u.holder !== bot) return board
  const { holder: _h, leaseUntil: _l, ...rest } = u
  let next: BoardUnit = rest
  if (o.failed) {
    const fails = (u.fails ?? 0) + 1
    const back = Math.min(10 * 60_000, (o.backoffMs ?? 30_000) * 2 ** (fails - 1))
    next = fails >= (o.maxFails ?? 5) ? { ...rest, fails, state: 'skipped', doneBy: bot, doneAt: now } : { ...rest, fails, notBefore: now + back }
  }
  const units = job.units.map(x => (x.i === i ? next : x))
  return heartbeat(withJob(board, { ...job, units }), bot, now, { unit: undefined })
}

/** The final check, once every unit is finished: one bot at a time, under a lease. Pure. */
export function claimFinal (board: Board, bot: string, now: number, leaseMs = LEASE_MS): { board: Board, ok: boolean } {
  const job0 = board.job
  if (!job0 || job0.status !== 'running' || !allUnitsFinished(job0)) return { board, ok: false }
  const job = expireLeases(job0, now)
  if (job.final?.doneAt) return { board, ok: false }
  if (job.final?.holder && job.final.holder !== bot) return { board: withJob(board, job), ok: false }
  return { board: heartbeat(withJob(board, { ...job, final: { ...job.final, holder: bot, leaseUntil: now + leaseMs } }), bot, now, { final: true }), ok: true }
}

export function renewFinal (board: Board, bot: string, now: number, leaseMs = LEASE_MS): { board: Board, ok: boolean } {
  const job = board.job
  if (!job || job.status !== 'running' || job.final?.holder !== bot || (job.final.leaseUntil ?? 0) <= now) return { board, ok: false }
  return { board: withJob(board, { ...job, final: { ...job.final, leaseUntil: now + leaseMs } }), ok: true }
}

/** The final check is done: the job is finished and moves to the history. Pure. */
export function finishJob (board: Board, bot: string, now: number, result: string): Board {
  const job = board.job
  if (!job || job.status !== 'running') return board
  return archived(board, { ...job, status: 'done', finishedAt: now, final: { doneAt: now, result, holder: bot } })
}

/** The owner's stop, pause or resume. Pure. */
export function controlJob (board: Board, op: 'stop' | 'pause' | 'resume' | 'redo' | 'redo_skipped', now: number): { board: Board, message: string } {
  const job = board.job
  if (!job) return { board, message: 'no group job' }
  const p = groupProgress(job, now)
  if (op === 'redo' || op === 'redo_skipped') {
    // run units again on the code as it is now: the skipped ones (gave up after failures), or all of
    // them (a site cleared by older rules, water that ran in after its clear unit). Built blocks stay.
    const again = (u: BoardUnit) => op === 'redo' ? u.state !== 'todo' || !!u.fails : u.state === 'skipped'
    const n = job.units.filter(again).length
    if (!n) return { board, message: `nothing to redo in the group ${job.name}` }
    const units = job.units.map(u => {
      if (!again(u)) return u
      const { holder: _h, leaseUntil: _l, fails: _f, notBefore: _n, doneBy: _b, doneAt: _a, ms: _m, ...rest } = u
      return { ...rest, state: 'todo' as const }
    })
    const { final: _final, stoppedAt: _s, pausedAt: _p, ...rest } = job as GroupJob & { stoppedAt?: number, pausedAt?: number }
    return { board: withJob(board, { ...rest, status: 'running', units }), message: `the group ${job.name} will redo ${n} unit${n === 1 ? '' : 's'} (what is built stays)` }
  }
  if (op === 'stop') return { board: archived(board, { ...job, status: 'stopped', stoppedAt: now, units: job.units }), message: `stopped the group ${job.name} at ${p.done}/${p.total} units (what is built stays)` }
  if (op === 'pause') {
    if (job.status !== 'running') return { board, message: `the group ${job.name} is ${job.status}` }
    return { board: withJob(board, { ...job, status: 'paused', pausedAt: now }), message: `paused the group ${job.name} at ${p.done}/${p.total} units` }
  }
  if (job.status !== 'paused') return { board, message: `the group ${job.name} is ${job.status}` }
  const { pausedAt: _p, ...rest } = job
  return { board: withJob(board, { ...rest, status: 'running' }), message: `resumed the group ${job.name} at ${p.done}/${p.total} units` }
}

/** Adds and removes player-made marks (kept to the newest MARKS_MAX). Pure. */
export function updateBoardMarks (board: Board, add: readonly string[], remove: readonly string[] = []): { board: Board, changed: boolean } {
  const job = board.job
  if (!job || (!add.length && !remove.length)) return { board, changed: false }
  const gone = new Set(remove)
  const have = new Set(job.marks)
  const kept = job.marks.filter(m => !gone.has(m))
  const added = add.filter(m => !have.has(m) && !gone.has(m))
  if (kept.length === job.marks.length && !added.length) return { board, changed: false }
  return { board: withJob(board, { ...job, marks: [...kept, ...added].slice(-MARKS_MAX) }), changed: true }
}

export interface GroupProgress {
  done: number
  skipped: number
  total: number
  /** Percent of the work (by weight) in finished units. */
  pct: number
  /** Who holds which unit now, and the lease left in seconds. */
  workers: { bot: string, unit: number, leaseS: number }[]
  /** Members heard from in the last two minutes. */
  members: string[]
  /** Minutes left at the pace so far, or null before the first unit is done. */
  etaMin: number | null
}

export function groupProgress (job: GroupJob, now: number): GroupProgress {
  const total = job.units.length
  const doneUnits = job.units.filter(finished)
  const weight = job.units.reduce((n, u) => n + u.weight, 0) || 1
  const doneWeight = doneUnits.reduce((n, u) => n + u.weight, 0)
  const pct = Math.floor((100 * doneWeight) / weight)
  const workers = job.units.filter(u => u.holder && u.state === 'todo' && (u.leaseUntil ?? 0) > now).map(u => ({ bot: u.holder!, unit: u.i, leaseS: Math.round(((u.leaseUntil ?? now) - now) / 1000) }))
  const members = Object.entries(job.members).filter(([, m]) => now - m.seen < 120_000).map(([n]) => n).sort()
  const built = doneUnits.filter(u => u.state === 'done' && u.doneAt)
  const first = Math.min(job.postedAt, ...built.map(u => u.doneAt! - (u.ms ?? 0)))
  const elapsed = now - first
  const etaMin = doneWeight > 0 && doneWeight < weight && elapsed > 0 ? Math.max(1, Math.round(((weight - doneWeight) * elapsed) / doneWeight / 60_000)) : null
  return { done: doneUnits.length - doneUnits.filter(u => u.state === 'skipped').length, skipped: doneUnits.filter(u => u.state === 'skipped').length, total, pct, workers, members, etaMin }
}

const fmtMin = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`)

/** One status paragraph for build_status. Pure. */
export function fmtGroupStatus (job: GroupJob, now: number, group: string): string {
  const p = groupProgress(job, now)
  const work = p.workers.length ? p.workers.map(w => `${w.bot} on unit ${w.unit + 1}`).join(', ') : 'nobody on a unit right now'
  const state = job.status === 'done' ? `done${job.final?.result ? ` (${job.final.result})` : ''}` : job.status === 'running' && allUnitsFinished(job) ? (job.final?.holder ? `final check by ${job.final.holder}` : 'final check next') : job.status
  const eta = job.status === 'running' && p.etaMin !== null ? `, ETA ~${fmtMin(p.etaMin)}` : ''
  return `group ${group}: ${job.name} ${state}, ${p.done}/${p.total} units${p.skipped ? ` (+${p.skipped} skipped)` : ''}, ${p.pct}%${eta}; ${work}; members: ${p.members.join(', ') || 'none'}${job.marks.length ? `; ${job.marks.length} player-made cells left alone` : ''}`
}
