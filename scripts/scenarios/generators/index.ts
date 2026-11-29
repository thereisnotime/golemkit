// Every scenario generator, by category (docs/guide/scenarios.md). Add one here when you add it.
import type { Generator } from '../mc.ts'
import { MOVEMENT } from './movement.ts'
import { SAFETY } from './safety.ts'
import { NEEDS } from './needs.ts'

export const GENERATORS: Generator[] = [...MOVEMENT, ...SAFETY, ...NEEDS]
export { MOVEMENT, SAFETY, NEEDS }
