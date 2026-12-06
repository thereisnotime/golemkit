// Validates the shipped blueprint libraries (src/skills/blueprint-check.ts): blueprints/*.yaml and
// the shared library blueprints/library/ (license, author, source, license text, LICENSES.md).
//   node scripts/blueprint-check.ts [--full] [--fix] [--dir <folder>]... [--shared <folder>]... [-q]
// --full also runs the survival simulation and renders every layer (slower; `just check` skips it).
// --fix rewrites the computed meta (size, blocks, materials, feasibility...) of the shared library
// files and LICENSES.md, then checks again. --dir / --shared check other folders instead.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import YAML from 'yaml'
import { parseBlueprint, isBlueprintFile, solidCells, BLUEPRINTS_DIR } from '../src/skills/blueprint.ts'
import { COMMUNITY_DIR, materialSummary, withMeta, writeLicensesIndex } from '../src/skills/blueprint-library.ts'
import { checkLibraries, type LibraryDirSpec } from '../src/skills/blueprint-check.ts'
import { survivalReport, survivalMeta } from '../src/skills/blueprint-survival.ts'
import { isVanillaBlockOrItem } from '../src/skills/schematic.ts'

const { values } = parseArgs({
  options: {
    full: { type: 'boolean', default: false },
    fix: { type: 'boolean', default: false },
    dir: { type: 'string', multiple: true },
    shared: { type: 'string', multiple: true },
    quiet: { type: 'boolean', short: 'q', default: false }
  }
})

const dirs: LibraryDirSpec[] = values.dir || values.shared
  ? [...(values.dir ?? []).map(dir => ({ dir, shared: false })), ...(values.shared ?? []).map(dir => ({ dir, shared: true }))]
  : [{ dir: BLUEPRINTS_DIR, shared: false }, { dir: COMMUNITY_DIR, shared: true }]

if (values.fix) {
  for (const { dir, shared } of dirs.filter(d => d.shared && existsSync(d.dir))) {
    if (!shared) continue
    for (const f of readdirSync(dir).filter(isBlueprintFile)) {
      const path = join(dir, f)
      try {
        const text = readFileSync(path, 'utf8')
        const bp = parseBlueprint(text, f)
        const top = Object.fromEntries(Object.entries(materialSummary(bp)).slice(0, 6))
        const s = survivalReport(bp)
        // drop counts that went to zero, then write the current ones
        const doc = YAML.parseDocument(text)
        for (const k of ['uncraftable', 'unplaceable', 'floating']) doc.deleteIn(['meta', k])
        const cleared = doc.toString({ lineWidth: 100 })
        const next = withMeta(cleared, { size: [bp.width, bp.depth, bp.height], blocks: solidCells(bp.cells).length, materials: top, ...survivalMeta(s) })
        if (next !== text) { writeFileSync(path, next); console.log(`fixed ${relative(process.cwd(), path)}`) }
      } catch (e) {
        console.error(`can't fix ${f}: ${(e as Error).message}`)
      }
    }
    writeLicensesIndex(dir)
  }
}

const t0 = Date.now()
const report = checkLibraries(dirs, { known: isVanillaBlockOrItem, full: values.full })
for (const f of report.files) {
  const rel = relative(process.cwd(), f.file)
  for (const p of f.problems) console.log(`${rel}: ${p}`)
  if (!values.quiet) for (const w of f.warnings) console.log(`${rel}: warning: ${w}`)
}
for (const l of report.licenses ?? []) if (!l.ok) console.log(`${relative(process.cwd(), join(l.dir, 'LICENSES.md'))}: out of date with the blueprints' meta (just blueprint-check --fix)`)
console.log(`blueprint-check: ${report.files.length} blueprints, ${report.problems} problem${report.problems === 1 ? '' : 's'}, ${report.warnings} warning${report.warnings === 1 ? '' : 's'}${values.full ? ' (full)' : ''}, ${Date.now() - t0} ms`)
if (report.problems) process.exitCode = 1
