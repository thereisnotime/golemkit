// The colosseum as a generated design (`colosseum`): registered at module load so the blueprint
// library lists it with its knobs, `build template=colosseum` builds it (in creative a big build
// goes through the build job and the big-build section loop: build_status, build_job pause,
// resume, change scale=0.8 ...), and the blueprint viewer shows it. The design is colosseumPlan.ts.
import type { Blueprint } from './blueprint.ts'
import { generationCache, holdCaches } from './generationCache.ts'
import { registerGenerated, type GeneratedInfo, type Generator, type KnobValues } from './blueprint-library.ts'
import { designColosseum, colosseumBlueprint } from './colosseumPlan.ts'

export const COLOSSEUM_INFO: GeneratedInfo = {
  description: 'a Roman colosseum: elliptical, three arcaded storeys with half-columns and an attic with velarium masts, vaulted ambulatories, a stepped cavea round a sand arena',
  tags: ['monument', 'arena', 'amphitheatre', 'roman', 'decoration'],
  settings: 'colosseum',
  knobs: {
    scale: { description: 'every size and height, from the 95x79 default', default: 1, min: 0.75, max: 1.5 },
    hypogeum: { description: 'corridors under the arena with trapdoor lines in the floor', default: false, values: [true, false] },
    ruined: { description: 'the east side of the outer ring broken down, as on the real one', default: false, values: [true, false] },
    velarium: { description: 'velarium masts above the attic', default: true, values: [true, false] }
  },
  source: 'src/skills/colosseumPlan.ts'
}

const flag = (v: unknown, dflt: boolean) => (v === undefined || v === '' ? dflt : v === true || v === 1 || (typeof v === 'string' && /^(true|1|yes|on)$/i.test(v)))

/** Design options from knob values (strings from a query or chat are fine). */
export function colosseumKnobs (knobs: KnobValues): { scale: number, hypogeum: boolean, ruined: boolean, velarium: boolean } {
  return {
    scale: Number(knobs.scale ?? 1) || 1,
    hypogeum: flag(knobs.hypogeum, false),
    ruined: flag(knobs.ruined, false),
    velarium: flag(knobs.velarium, true)
  }
}

// emptied when this code generation goes (generationCache.ts)
const cache = generationCache<string, Blueprint>(4)
/** Makes (and keeps the last few of) the colosseum blueprint for knob values. */
export const colosseumGenerator: Generator = (agent, knobs) => {
  holdCaches(agent)
  const o = colosseumKnobs(knobs)
  const key = JSON.stringify(o)
  let bp = cache.get(key)
  if (!bp) {
    bp = colosseumBlueprint(designColosseum(o))
    cache.set(key, bp)
  }
  return bp
}

registerGenerated('colosseum', colosseumGenerator, COLOSSEUM_INFO)
