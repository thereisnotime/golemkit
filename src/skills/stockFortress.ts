// The stock fortress (blueprints/fortress.yaml) as a generated design: the file's fort with an
// air gap round the outside of its walls (basePlan.ts clearanceRing / withClearance), sized by
// the knobs in settings.fortress (clearance, clearanceAbove). Registered at module load under the
// file's own name, so build, base projects and blueprint_show get the fortress with its gap; the
// knobs show in blueprint_list and the viewer. Whatever stands in the gap (dirt piled by the wall,
// leaves, a tree) is dug out by the build like any air cell; the ground under it stays.
import type { Blueprint } from './blueprint.ts'
import { loadLibrary, libraryDirs, registerGenerated, type GeneratedInfo, type Generator } from './blueprint-library.ts'
import { clearanceOf, withClearance, DEFAULT_CLEARANCE, MAX_CLEARANCE } from './basePlan.ts'

export const FORTRESS = 'fortress'

export const FORTRESS_INFO: GeneratedInfo = {
  settings: 'fortress',
  knobs: {
    clearance: { description: 'blocks of air kept round the outside of the walls so nothing next to them lets a mob jump or climb in (0: none)', default: DEFAULT_CLEARANCE.width, min: 0, max: MAX_CLEARANCE },
    clearanceAbove: { description: 'how far above the top of the wall next to it the gap goes', default: DEFAULT_CLEARANCE.above, min: 0, max: MAX_CLEARANCE }
  },
  source: 'blueprints/fortress.yaml'
}

const cache = new WeakMap<Blueprint, Map<string, Blueprint>>()

/** The fortress from the libraries (a learned one by that name wins, as for any blueprint) with its gap for the knob values. */
export const fortressGenerator: Generator = (agent, knobs) => {
  const base = loadLibrary(libraryDirs(agent)).blueprints.get(FORTRESS)
  if (!base) return null
  const c = clearanceOf(knobs)
  const key = `${c.width}|${c.above}`
  let byKnobs = cache.get(base)
  if (!byKnobs) { byKnobs = new Map(); cache.set(base, byKnobs) }
  let bp = byKnobs.get(key)
  if (!bp) { bp = withClearance(base, c); byKnobs.set(key, bp) }
  return bp
}

registerGenerated(FORTRESS, fortressGenerator, FORTRESS_INFO)
