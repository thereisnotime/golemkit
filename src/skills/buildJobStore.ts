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

/** A job by id from storage, fresh. */
export function jobById (agent: StoreAgent, id: string): BuildJob | undefined {
  const reg = loadJobs(agent)
  return reg.active?.id === id ? reg.active : reg.history.find(j => j.id === id)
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
  if (!old) return undefined
  const job = fn(old)
  const live = job.status === 'running' || job.status === 'paused'
  if (isActive) reg = live ? { ...reg, active: job } : archive(reg, job)
  else if (live && !reg.active) reg = { active: job, history: reg.history.filter(j => j.id !== id) }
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
  const d = designs.get(name)
  if (d) return d.make(agent, knobs)
  const g = generatedDesigns().find(x => x.name === name)
  if (g) return runGenerated(name, agent, knobValues(g.info, agent, knobs)) ?? null
  return blueprintNamed(agent, name) ?? null
}

type Runner = (ctx: Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log' | 'player'>, job: BuildJob) => Promise<ActionResult>
const runners = new Map<string, Runner>()

/** Registers how a job of a kind is resumed (build_job resume): palace.ts for 'palace', buildJob.ts for 'library'. */
export function registerJobRunner (kind: string, run: Runner): void { runners.set(kind, run) }
export function jobRunner (kind: string): Runner | undefined { return runners.get(kind) }
