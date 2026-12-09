// The Cathedral of Brasília as a generated design (`brasilia_cathedral`): registered at module
// load so the blueprint library lists it with its knobs, `build template=brasilia_cathedral`
// builds it (in creative a big build goes through the build job and the big-build section loop:
// build_status, build_job pause, resume, change scale=0.8 ...), and the blueprint viewer shows it.
// The design is brasiliaCathedralPlan.ts.
import type { Blueprint } from './blueprint.ts'
import { generationCache, holdCaches } from './generationCache.ts'
import { registerGenerated, type GeneratedInfo, type Generator, type KnobValues } from './blueprint-library.ts'
import { designBrasilia, brasiliaBlueprint, BRASILIA_GLASS, type BrasiliaOptions, type BrasiliaGlass } from './brasiliaCathedralPlan.ts'

export const BRASILIA_INFO: GeneratedInfo = {
  description: "Niemeyer's Cathedral of Brasília: a hyperboloid crown of 16 curved white ribs with stained glass between them, a sunken nave entered by a dark ramp, a reflecting pool, the bell tower and the baptistery on a white plaza",
  tags: ['monument', 'cathedral', 'church', 'modernist', 'niemeyer', 'decoration'],
  settings: 'brasiliaCathedral',
  knobs: {
    scale: { description: 'every size and height, from a crown 60 across and about 40 high (96x87 with the plaza)', default: 1, min: 0.6, max: 1.5 },
    pool: { description: 'the reflecting pool round the crown', default: true, values: [true, false] },
    bell_tower: { description: 'the free-standing bell tower with four bells', default: true, values: [true, false] },
    statues: { description: 'the four bronze evangelists by the entrance ramp', default: true, values: [true, false] },
    glass: { description: "glass between the ribs: Marianne Peretti's blue, white and green bands, or clear", default: 'peretti', values: [...BRASILIA_GLASS] }
  },
  source: 'src/skills/brasiliaCathedralPlan.ts'
}

const flag = (v: unknown, dflt: boolean) => (v === undefined || v === '' ? dflt : v === true || v === 1 || (typeof v === 'string' && /^(true|1|yes|on)$/i.test(v)))

/** Design options from knob values (strings from a query or chat are fine). */
export function brasiliaKnobs (knobs: KnobValues): BrasiliaOptions {
  const glass = String(knobs.glass ?? 'peretti')
  return {
    scale: Number(knobs.scale ?? 1) || 1,
    pool: flag(knobs.pool, true),
    bellTower: flag(knobs.bell_tower, true),
    statues: flag(knobs.statues, true),
    glass: BRASILIA_GLASS.includes(glass as BrasiliaGlass) ? glass as BrasiliaGlass : 'peretti'
  }
}

// emptied when this code generation goes (generationCache.ts)
const cache = generationCache<string, Blueprint>(4)
/** Makes (and keeps the last few of) the cathedral blueprint for knob values. */
export const brasiliaGenerator: Generator = (agent, knobs) => {
  holdCaches(agent)
  const o = brasiliaKnobs(knobs)
  const key = JSON.stringify(o)
  let bp = cache.get(key)
  if (!bp) {
    bp = brasiliaBlueprint(designBrasilia(o))
    cache.set(key, bp)
  }
  return bp
}

registerGenerated('brasilia_cathedral', brasiliaGenerator, BRASILIA_INFO)
