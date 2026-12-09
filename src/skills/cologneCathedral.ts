// Cologne Cathedral as a generated design (`cologne_cathedral`): registered at module load so the
// blueprint library lists it with its knobs, `build template=cologne_cathedral` builds it (in
// creative a big build goes through the build job and the big-build section loop: build_status,
// build_job pause, resume, change scale=0.8 ...), a group builds it from the work board ("jax rax
// gex build cologne here"), and the blueprint viewer shows it. The design is cologneCathedralPlan.ts.
import type { Blueprint } from './blueprint.ts'
import { generationCache, holdCaches } from './generationCache.ts'
import { registerGenerated, type GeneratedInfo, type Generator, type KnobValues } from './blueprint-library.ts'
import { designCologne, cologneBlueprint, COLOGNE_DEFAULTS, COLOGNE_MIN_SCALE, COLOGNE_MAX_SCALE, type CologneOptions } from './cologneCathedralPlan.ts'

export const COLOGNE_INFO: GeneratedInfo = {
  description: 'Cologne Cathedral (the Kölner Dom): twin open-work west towers with spires, a five-aisled nave under a steep dark roof, a three-aisled transept, the choir with an apse and seven radiating chapels, flying buttresses with pinnacles, a crossing spire, stained glass in pointed windows and roses',
  tags: ['monument', 'cathedral', 'church', 'gothic', 'cologne', 'decoration'],
  settings: 'cologneCathedral',
  knobs: {
    scale: { description: 'every size and height: 1 is the real one, a metre a block (144 long, towers 157 high); 0.6 is 61x97 and 94 high', default: COLOGNE_DEFAULTS.scale, min: COLOGNE_MIN_SCALE, max: COLOGNE_MAX_SCALE },
    spires: { description: 'the open-work spires on the towers and the crossing spire (else the towers end at the octagon, as they stood for centuries)', default: true, values: [true, false] },
    buttresses: { description: 'flying buttresses with pinnacles along the nave and the choir and round the apse', default: true, values: [true, false] },
    interior: { description: 'the inside: a lit floor, piers between the aisles, the crossing piers and the shrine (else the inside is left as the ground is)', default: true, values: [true, false] }
  },
  source: 'src/skills/cologneCathedralPlan.ts'
}

const flag = (v: unknown, dflt: boolean) => (v === undefined || v === '' ? dflt : v === true || v === 1 || (typeof v === 'string' && /^(true|1|yes|on)$/i.test(v)))

/** Design options from knob values (strings from a query or chat are fine). */
export function cologneKnobs (knobs: KnobValues): CologneOptions {
  return {
    scale: Number(knobs.scale ?? COLOGNE_DEFAULTS.scale) || COLOGNE_DEFAULTS.scale,
    spires: flag(knobs.spires, true),
    buttresses: flag(knobs.buttresses, true),
    interior: flag(knobs.interior, true)
  }
}

// emptied when this code generation goes (generationCache.ts)
const cache = generationCache<string, Blueprint>(4)
/** Makes (and keeps the last few of) the cathedral blueprint for knob values. */
export const cologneGenerator: Generator = (agent, knobs) => {
  holdCaches(agent)
  const o = cologneKnobs(knobs)
  const key = JSON.stringify(o)
  let bp = cache.get(key)
  if (!bp) {
    bp = cologneBlueprint(designCologne(o))
    cache.set(key, bp)
  }
  return bp
}

registerGenerated('cologne_cathedral', cologneGenerator, COLOGNE_INFO)
