// The fortress design an agent builds: fortressPlan.ts's model for its settings (settings.fortress)
// and the ground at its chosen site (storage `fortress`), registered as the generated blueprint
// `keep` (FORTRESS_TEMPLATE) so build, base projects and base safety find it by name. Cached per
// settings and ground: generating places the lights, which takes a few hundred ms.
import type { Blueprint } from './blueprint.ts'
import { registerGenerated } from './blueprint-library.ts'
import { generateFortress, fortressBlueprint, fortressSettings, FORTRESS_TEMPLATE, type FortressModel, type FortressState } from './fortressPlan.ts'

export const FORTRESS_KEY = 'fortress'

interface Holder { settings: Record<string, unknown>, storage?: unknown }

const storageOf = (agent: Holder) => agent.storage as { get: <T>(k: string, d?: T) => T | undefined } | undefined

/** The run's state in storage, or null. */
export function fortressStateOf (agent: Holder): FortressState | null {
  try { return storageOf(agent)?.get<FortressState>(FORTRESS_KEY) ?? null } catch { return null }
}

let cache: { key: string, model: FortressModel, bp: Blueprint } | null = null

/** The model for this agent: its settings on the ground of its site (level ground before a site is chosen). */
export function fortressModelFor (agent: Holder): { model: FortressModel, bp: Blueprint } {
  const s = fortressSettings((agent.settings as { fortress?: unknown }).fortress)
  const st = fortressStateOf(agent)
  const ground = st?.ground ?? null
  const gate = st?.gate ?? null
  const key = JSON.stringify([s, ground, gate])
  if (cache?.key === key) return { model: cache.model, bp: cache.bp }
  const model = generateFortress(s, ground ? (x, z) => ground[z]?.[x] ?? null : undefined, gate)
  const bp = fortressBlueprint(model)
  cache = { key, model, bp }
  return { model, bp }
}

registerGenerated(FORTRESS_TEMPLATE, agent => fortressModelFor(agent).bp)
