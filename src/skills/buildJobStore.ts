// Build jobs in agent storage (key build.jobs): reading the registry (migrating the palace's old
// palace.build / palace.state keys the first time), changing one job without clobbering what
// another caller wrote meanwhile, and the two small registries other modules fill at load: the
// designs a job can be re-made from (a generated design and its knobs) and the runners that
// resume a job of a kind ('palace', 'library'). The model and the rules are in buildJobPlan.ts.
import type { Agent, ActionContext, ActionResult } from '../core/index.ts'
import type { Blueprint } from './blueprint.ts'
import { generatedDesigns, runGenerated, knobValues, type Knob } from './blueprint-library.ts'
import { blueprintNamed } from './construction.ts'
import { migrateRegistry, archive, type BuildJob, type JobRegistry, type KnobValues } from './buildJobPlan.ts'

export const JOBS_KEY = 'build.jobs'
const LEGACY_BUILD_KEY = 'palace.build'
const LEGACY_STATE_KEY = 'palace.state'

type StoreAgent = Pick<Agent, 'storage'> & { log?: Pick<Agent['log'], 'info'> }

/** The job registry; the first read after the update migrates palace.build so a palace in progress resumes. */
export function loadJobs (agent: StoreAgent): JobRegistry {
  const raw = agent.storage.get<unknown>(JOBS_KEY)
  const { registry, migrated } = migrateRegistry(raw, raw === undefined ? { palaceBuild: agent.storage.get(LEGACY_BUILD_KEY), palaceState: agent.storage.get(LEGACY_STATE_KEY) } : {})
  if (migrated) {
    agent.storage.set(JOBS_KEY, registry)
    const j = registry.active ?? registry.history.at(-1)
    agent.log?.info('build jobs: migrated palace.build', { id: j?.id, done: j?.done.length, sections: j?.sections })
  }
  return registry
}

export function saveJobs (agent: Pick<Agent, 'storage'>, reg: JobRegistry): void {
  agent.storage.set(JOBS_KEY, reg)
}

/** The active job (running or paused), if any. */
export function activeJob (agent: StoreAgent): BuildJob | undefined {
  return loadJobs(agent).active
}

/** A job by id from storage, fresh (an adopted group build too). */
export function jobById (agent: StoreAgent, id: string): BuildJob | undefined {
  const reg = loadJobs(agent)
  return reg.active?.id === id ? reg.active : reg.history.find(j => j.id === id) ?? reg.adopted?.find(j => j.id === id)
}

/**
 * Changes one job, read fresh from storage: a finished or stopped active job moves to the
 * history; a history job that runs again becomes the active one (when none is). Returns the job
 * as saved, or undefined when there is no such job.
 */
export function updateJob (agent: StoreAgent, id: string, fn: (j: BuildJob) => BuildJob): BuildJob | undefined {
  let reg = loadJobs(agent)
  const isActive = reg.active?.id === id
  const old = isActive ? reg.active : reg.history.find(j => j.id === id)
  if (!old) {
    // an adopted group build stays in its own list whatever it becomes
    const a = reg.adopted?.find(j => j.id === id)
    if (!a) return undefined
    const job = fn(a)
    saveJobs(agent, { ...reg, adopted: reg.adopted!.map(j => (j.id === id ? job : j)) })
    return job
  }
  const job = fn(old)
  const live = job.status === 'running' || job.status === 'paused'
  if (isActive) reg = live ? { ...reg, active: job } : archive(reg, job)
  else if (live && !reg.active) reg = { ...reg, active: job, history: reg.history.filter(j => j.id !== id) }
  else reg = { ...reg, history: reg.history.map(j => (j.id === id ? job : j)) }
  saveJobs(agent, reg)
  return job
}

// ------------------------------------------------------------------ designs and runners

export interface DesignDef {
  make: (agent: Pick<Agent, 'settings' | 'storage'>, knobs: KnobValues) => Blueprint | null
  knobs: Record<string, Knob>
}
const designs = new Map<string, DesignDef>()

/** Registers a design a job can be re-made from with other knobs (palace.ts: ice_palace). */
export function registerJobDesign (name: string, def: DesignDef): void { designs.set(name, def) }

/** The knobs of a design: a job design's, else a generated design's; null when it has none. */
export function designKnobs (name: string): Record<string, Knob> | null {
  const d = designs.get(name)
  if (d) return d.knobs
  const g = generatedDesigns().find(x => x.name === name)
  return g?.info.knobs && Object.keys(g.info.knobs).length ? g.info.knobs : null
}

/** The blueprint of a design with knob values: a job design, a generated design, or a library blueprint by name. */
export function resolveDesign (agent: Pick<Agent, 'settings' | 'storage' | 'dataDir'>, name: string, knobs: KnobValues = {}): Blueprint | null {
  const bp = rawDesign(agent, name, knobs)
  // build.clearArea (default on): the whole box of the design is the design's, so whatever stands
  // in a cell it leaves empty (stone, water, a bridge) is cleared, checked and repaired like air
  const on = (agent.settings.build as { clearArea?: unknown } | undefined)?.clearArea !== false
  return bp && on ? withAreaAir(bp) : bp
}

function rawDesign (agent: Pick<Agent, 'settings' | 'storage' | 'dataDir'>, name: string, knobs: KnobValues): Blueprint | null {
  const d = designs.get(name)
  if (d) return d.make(agent, knobs)
  const g = generatedDesigns().find(x => x.name === name)
  if (g) return runGenerated(name, agent, knobValues(g.info, agent, knobs)) ?? null
  return blueprintNamed(agent, name) ?? null
}

/**
 * Every cell of the blueprint's box the design doesn't list, above its lowest solid layer, as an
 * explicit air cell (the ground layer and what is under it stay). Pure.
 */
export function withAreaAir (bp: Blueprint): Blueprint {
  const cells = bp.cells
  if (!cells.length) return bp
  let x0 = Infinity; let x1 = -Infinity; let z0 = Infinity; let z1 = -Infinity; let y1 = -Infinity; let base = Infinity
  for (const c of cells) {
    if (c.x < x0) x0 = c.x
    if (c.x > x1) x1 = c.x
    if (c.z < z0) z0 = c.z
    if (c.z > z1) z1 = c.z
    if (c.y > y1) y1 = c.y
    if (c.role !== 'air' && c.y < base) base = c.y
  }
  if (base === Infinity) return bp
  const have = new Set(cells.map(c => `${c.x},${c.y},${c.z}`))
  const extra: Blueprint['cells'] = []
  for (let y = base + 1; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      for (let z = z0; z <= z1; z++) if (!have.has(`${x},${y},${z}`)) extra.push({ x, y, z, role: 'air' })
    }
  }
  return extra.length ? { ...bp, cells: [...cells, ...extra] } : bp
}

type Runner = (ctx: Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player'>, job: BuildJob) => Promise<ActionResult>
const runners = new Map<string, Runner>()

/** Registers how a job of a kind is resumed (build_job resume): palace.ts for 'palace', buildJob.ts for 'library'. */
export function registerJobRunner (kind: string, run: Runner): void { runners.set(kind, run) }
export function jobRunner (kind: string): Runner | undefined { return runners.get(kind) }
