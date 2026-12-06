// Checks for the shipped blueprint libraries (scripts/blueprint-check.ts, `just blueprint-check`,
// part of `just check`): every file parses, names only blocks 1.21.1 knows, renders a preview and
// stays inside the size limits; every blueprint in the shared library (blueprints/library/) also
// carries its license, author and source, a license that allows sharing it, the license text, and
// a row in LICENSES.md. `full` adds the survival simulation (placeable in order, nothing floating,
// what gather_materials can't make) and compares it with meta.feasibility. Blueprints whose meta
// says walkable: true get the walking checks (blueprintWalk.ts: reachable from outside, rooms with
// doors, stairs with head room; spider proof for defence ones, no dark spot inside with lit: true),
// and our own houses and defences must say walkable: true or false.
import { readdirSync, readFileSync, existsSync, lstatSync } from 'node:fs'
import { join, basename } from 'node:path'
import { parseBlueprint, renderBlueprint, solidCells, isBlueprintFile, type Blueprint } from './blueprint.ts'
import { checkName, licenseAllowed, licensesMarkdown, NO_TEXT_NEEDED, FEASIBILITY, type LicenseRow } from './blueprint-library.ts'
import { survivalReport } from './blueprint-survival.ts'
import { walkProblems } from './blueprintWalk.ts'

/** Tags of our own blueprints that must say whether they are walkable (meta.walkable true or false). */
export const WALK_TAGS = ['house', 'defence', 'fort', 'castle']

export interface CheckLimits {
  /** Largest side (width, depth or height). */
  maxSide: number
  maxBlocks: number
  /** Largest YAML file. */
  maxBytes: number
}

/** Big enough for a castle, small enough that the index and a build stay quick. */
export const LIBRARY_LIMITS: CheckLimits = { maxSide: 128, maxBlocks: 30000, maxBytes: 2 * 1024 * 1024 }

export interface CheckOptions {
  limits?: CheckLimits
  /** Is this a 1.21.1 block or item? (schematic.ts isVanillaBlockOrItem) */
  known: (name: string) => boolean
  /** Also run the survival simulation and render every layer. */
  full?: boolean
}

export interface FileResult { file: string, name?: string, problems: string[], warnings: string[], bp?: Blueprint }

export interface LibraryDirSpec {
  dir: string
  /** The shared, redistributed library: license, author and source required, LICENSES.md checked. */
  shared: boolean
}

export interface CheckReport { files: FileResult[], problems: number, warnings: number, licenses?: { dir: string, expected: string, ok: boolean }[] }

/** Checks one blueprint file. */
export function checkBlueprintFile (path: string, shared: boolean, opts: CheckOptions): FileResult {
  const lim = opts.limits ?? LIBRARY_LIMITS
  const r: FileResult = { file: path, problems: [], warnings: [] }
  const st = lstatSync(path)
  if (!st.isFile()) { r.problems.push('not a regular file (symlinks are skipped by the loader)'); return r }
  if (st.size > lim.maxBytes) r.problems.push(`file is ${st.size} bytes, at most ${lim.maxBytes}`)
  let bp: Blueprint
  try {
    bp = parseBlueprint(readFileSync(path, 'utf8'), basename(path))
  } catch (e) {
    r.problems.push(`doesn't parse: ${(e as Error).message}`)
    return r
  }
  r.name = bp.name
  r.bp = bp
  const bad = checkName(bp.name)
  if (bad) r.problems.push(bad)
  if (shared && basename(path) !== `${bp.name}.yaml`) r.problems.push(`file name should be ${bp.name}.yaml`)
  const side = Math.max(bp.width, bp.depth, bp.height)
  if (side > lim.maxSide) r.problems.push(`${bp.width}x${bp.depth}x${bp.height}: at most ${lim.maxSide} on each side`)
  const blocks = solidCells(bp.cells).length
  if (blocks > lim.maxBlocks) r.problems.push(`${blocks} blocks, at most ${lim.maxBlocks}`)
  for (const [role, def] of Object.entries(bp.roles)) {
    for (const item of [def.default, ...(def.fallback ?? [])]) {
      const name = String(item).replace(/^minecraft:/, '')
      if (name.includes(':')) (shared ? r.problems : r.warnings).push(`role ${role}: modded block ${item}`)
      else if (!opts.known(name)) r.problems.push(`role ${role}: ${item} is not a 1.21.1 block or item`)
    }
  }
  try {
    const text = renderBlueprint(bp, { layers: !!opts.full })
    if (!text.trim()) r.problems.push('empty preview')
  } catch (e) {
    r.problems.push(`preview fails: ${(e as Error).message}`)
  }
  const m = (bp.meta ?? {}) as Record<string, unknown>
  if (!shared && Array.isArray(m.tags) && m.tags.some(t => WALK_TAGS.includes(String(t))) && typeof m.walkable !== 'boolean') {
    r.problems.push(`meta.walkable is missing: a ${WALK_TAGS.filter(t => (m.tags as unknown[]).includes(t)).join('/')} blueprint says walkable: true (checked: reachable, doors, head room, spider proof) or false`)
  }
  r.problems.push(...walkProblems(bp))
  if (shared) {
    for (const k of ['license', 'author', 'source'] as const) if (typeof m[k] !== 'string' || !(m[k] as string).trim()) r.problems.push(`meta.${k} is missing`)
    if (typeof m.license === 'string' && !licenseAllowed(m.license)) r.problems.push(`license "${m.license}" doesn't allow sharing a converted copy (MIT, Apache-2.0, CC0-1.0, CC-BY, CC-BY-SA, LGPL, BSD, public domain)`)
    if (typeof m.source === 'string' && !/^https:\/\//.test(m.source)) r.problems.push('meta.source should be the https page the build comes from')
    if (!Array.isArray(m.tags) || !m.tags.length) r.problems.push('meta.tags is missing')
    if (!FEASIBILITY.includes(m.feasibility as typeof FEASIBILITY[number])) r.problems.push('meta.feasibility is missing (just blueprint-check --fix)')
    if (typeof m.license === 'string' && !NO_TEXT_NEEDED.test(m.license)) {
      if (typeof m.license_file !== 'string') r.problems.push('meta.license_file is missing (licenses/<file>.txt with the license text)')
    }
  }
  if (opts.full) {
    const s = survivalReport(bp)
    if (m.feasibility !== undefined && m.feasibility !== s.feasibility) r.problems.push(`meta.feasibility says ${String(m.feasibility)}, the simulation says ${s.feasibility} (just blueprint-check --fix)`)
    if (!shared && s.feasibility !== 'survival') r.warnings.push(`survival: ${s.feasibility}`)
  }
  return r
}

/** Checks every blueprint in the folders: each file, names unique, and the shared library's licenses. */
export function checkLibraries (dirs: LibraryDirSpec[], opts: CheckOptions): CheckReport {
  const files: FileResult[] = []
  const names = new Map<string, string>()
  const licenses: { dir: string, expected: string, ok: boolean }[] = []
  for (const { dir, shared } of dirs) {
    if (!existsSync(dir)) continue
    const rows: LicenseRow[] = []
    for (const f of readdirSync(dir).filter(isBlueprintFile).sort()) {
      const r = checkBlueprintFile(join(dir, f), shared, opts)
      files.push(r)
      if (!r.name) continue
      const prev = names.get(r.name)
      if (prev) r.problems.push(`name ${r.name} is also used by ${prev}`)
      else names.set(r.name, r.file)
      const m = (r.bp?.meta ?? {}) as Record<string, unknown>
      if (shared) {
        if (typeof m.license_file === 'string' && !existsSync(join(dir, m.license_file))) r.problems.push(`meta.license_file ${m.license_file} doesn't exist`)
        rows.push({ name: r.name, author: String(m.author ?? '?'), license: String(m.license ?? '?'), ...(typeof m.license_file === 'string' ? { licenseFile: m.license_file } : {}), source: String(m.source ?? '?') })
      }
      delete r.bp
    }
    if (shared) {
      const expected = licensesMarkdown(rows)
      const path = join(dir, 'LICENSES.md')
      const ok = existsSync(path) && readFileSync(path, 'utf8') === expected
      licenses.push({ dir, expected, ok })
    }
  }
  const problems = files.reduce((n, f) => n + f.problems.length, 0) + licenses.filter(l => !l.ok).length
  const warnings = files.reduce((n, f) => n + f.warnings.length, 0)
  return { files, problems, warnings, licenses }
}
