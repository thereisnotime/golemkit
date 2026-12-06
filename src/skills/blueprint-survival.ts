// What a survival bot makes of a blueprint, as meta fields: can every block be placed in build
// order, does anything float, and which items can't gather_materials make. blueprint-fetch,
// blueprint-import, blueprint-check --fix and the library actions write it; the index reads it
// (blueprint-library.ts keeps no dependency on the gathering code).
import { resolveRoles, solidCells, type Blueprint } from './blueprint.ts'
import { unplaceableCells, floatingCells, feasibilityOf, type Feasibility } from './blueprint-library.ts'
import { wantsForRoles, planWood } from './materials.ts'

export interface SurvivalReport {
  feasibility: Feasibility
  blocks: number
  /** Item -> blocks that need it, for items gather_materials can't make (modded ones included). */
  uncraftable: Record<string, number>
  unplaceable: number
  floating: number
}

export function survivalReport (bp: Blueprint): SurvivalReport {
  const roles = resolveRoles(bp, {})
  const cells = solidCells(bp.cells)
  const wants = wantsForRoles(cells, roles)
  const uncraftable: Record<string, number> = {}
  for (const item of planWood(wants.required, {}).unsupported) uncraftable[item] = wants.required[item] ?? 0
  const sorted = Object.fromEntries(Object.entries(uncraftable).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])))
  const unplaceable = unplaceableCells(bp).length
  const floating = floatingCells(bp).length
  const n = Object.values(sorted).reduce((a, b) => a + b, 0)
  return { feasibility: feasibilityOf(cells.length, n, unplaceable, floating), blocks: cells.length, uncraftable: sorted, unplaceable, floating }
}

/** The meta fields for a report (only the non-zero counts). */
export function survivalMeta (r: SurvivalReport): Record<string, unknown> {
  return {
    feasibility: r.feasibility,
    uncraftable: Object.keys(r.uncraftable).length ? r.uncraftable : undefined,
    unplaceable: r.unplaceable || undefined,
    floating: r.floating || undefined
  }
}

/** "13 of 294 blocks need items gather_materials can't make: barrel, lantern; 2 unplaceable" for reports. */
export function fmtSurvival (r: SurvivalReport): string {
  const parts: string[] = []
  if (r.unplaceable) parts.push(`${r.unplaceable} unplaceable`)
  if (r.floating) parts.push(`${r.floating} floating`)
  const items = Object.keys(r.uncraftable)
  if (items.length) {
    const n = Object.values(r.uncraftable).reduce((a, b) => a + b, 0)
    parts.push(`${n} of ${r.blocks} blocks need items gather_materials can't make: ${items.slice(0, 6).join(', ')}${items.length > 6 ? ` +${items.length - 6}` : ''}`)
  }
  return `${r.feasibility}${parts.length ? ` (${parts.join('; ')})` : ''}`
}
