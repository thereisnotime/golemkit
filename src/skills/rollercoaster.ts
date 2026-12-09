// The rollercoaster as a generated design (`rollercoaster`): registered at module load so the
// blueprint library lists it with its knobs, `build template=rollercoaster` builds it, a group
// builds it from the work board ("jax rax build the rollercoaster here"), and the blueprint viewer
// shows it. The design and its rules are in rollercoasterPlan.ts.
import type { Blueprint } from './blueprint.ts'
import { generationCache, holdCaches } from './generationCache.ts'
import { registerGenerated, type GeneratedInfo, type Generator, type KnobValues } from './blueprint-library.ts'
import {
  designCoaster, coasterBlueprint, COASTER_DEFAULTS, COASTER_MIN_HEIGHT, COASTER_MAX_HEIGHT, COASTER_MAX_LENGTH, COASTER_THEMES,
  type CoasterOptions, type CoasterTheme
} from './rollercoasterPlan.ts'

export const COASTER_INFO: GeneratedInfo = {
  description: 'a rideable rollercoaster: one closed circuit of rails from a station, a lift hill of powered rails, a drop, a square helix and the return; get into a minecart at the stop and press the button',
  tags: ['rollercoaster', 'minecart', 'rail', 'ride', 'redstone', 'decoration'],
  settings: 'rollercoaster',
  knobs: {
    height: { description: 'the lift hill\'s top above the station track', default: COASTER_DEFAULTS.height, min: COASTER_MIN_HEIGHT, max: COASTER_MAX_HEIGHT },
    length: { description: 'extra straight track along the station side and the top run', default: COASTER_DEFAULTS.length, min: 0, max: COASTER_MAX_LENGTH },
    helix: { description: 'the square helix after the drop (else the drop runs straight to the return)', default: true, values: [true, false] },
    theme: { description: 'beds, supports and the station: wood (spruce), stone (stone bricks) or quartz', default: COASTER_DEFAULTS.theme, values: [...COASTER_THEMES] },
    station: { description: 'the station\'s roof on posts and its lantern (the stop, the button and the platform are always there)', default: true, values: [true, false] }
  },
  source: 'src/skills/rollercoasterPlan.ts'
}

const flag = (v: unknown, dflt: boolean) => (v === undefined || v === '' ? dflt : v === true || v === 1 || (typeof v === 'string' && /^(true|1|yes|on)$/i.test(v)))

/** Design options from knob values (strings from a query or chat are fine). */
export function coasterKnobs (knobs: KnobValues): CoasterOptions {
  const num = (v: unknown, d: number) => { const n = Number(v); return v === undefined || v === '' || !Number.isFinite(n) ? d : n }
  const theme = (COASTER_THEMES as readonly string[]).includes(String(knobs.theme)) ? knobs.theme as CoasterTheme : COASTER_DEFAULTS.theme
  return {
    height: num(knobs.height, COASTER_DEFAULTS.height),
    length: num(knobs.length, COASTER_DEFAULTS.length),
    helix: flag(knobs.helix, true),
    theme,
    station: flag(knobs.station, true)
  }
}

// emptied when this code generation goes (generationCache.ts)
const cache = generationCache<string, Blueprint>(4)
/** Makes (and keeps the last few of) the coaster blueprint for knob values. */
export const coasterGenerator: Generator = (agent, knobs) => {
  holdCaches(agent)
  const o = coasterKnobs(knobs)
  const key = JSON.stringify(o)
  let bp = cache.get(key)
  if (!bp) {
    bp = coasterBlueprint(designCoaster(o))
    cache.set(key, bp)
  }
  return bp
}

registerGenerated('rollercoaster', coasterGenerator, COASTER_INFO)
