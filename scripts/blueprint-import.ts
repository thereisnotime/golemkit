// Converts a schematic (Sponge/WorldEdit .schem, legacy .schematic, Litematica .litematic, structure .nbt, Axiom .bp)
// into a blueprint. The format is read from the content, not the extension.
//   node scripts/blueprint-import.ts <file> [--name tower] [--crop "x1 y1 z1 x2 y2 z2"] [--max-blocks 4000]
//        [--no-air] [--no-terrain] [--exact] [--facing south] [--tags house,stone] [--out <dir> | --bot <username>] [--force]
//        [--license MIT --author Name --source https://... --url https://... --license-file LICENSE --style medieval --category castle]
// Without --out or --bot it prints the YAML and a preview. --bot writes into that bot's learned
// library (data/bots/<username>/blueprints/), --out into any folder (e.g. one listed in
// settings.build.blueprintDirs). --out blueprints/library contributes it to the shared library:
// then --license (one that allows sharing), --author and --source are required, --license-file
// is copied to blueprints/library/licenses/, LICENSES.md is rewritten and the result must pass
// the checks of `just blueprint-check` (docs/guide/blueprints.md#contributing-a-blueprint).
import { readFileSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { basename, resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseBlueprint, renderBlueprint, FACINGS, type Facing } from '../src/skills/blueprint.ts'
import { readSchematic, importStructure, parseBox, isVanillaBlockOrItem } from '../src/skills/schematic.ts'
import { writeLearned, withMeta, guessTags, checkName, today, licenseAllowed, writeLicensesIndex, CATEGORIES, NO_TEXT_NEEDED, COMMUNITY_DIR } from '../src/skills/blueprint-library.ts'
import { survivalReport, survivalMeta, fmtSurvival } from '../src/skills/blueprint-survival.ts'
import { checkBlueprintFile } from '../src/skills/blueprint-check.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    crop: { type: 'string' },
    'max-blocks': { type: 'string', default: '4000' },
    'no-air': { type: 'boolean', default: false },
    'no-terrain': { type: 'boolean', default: false },
    exact: { type: 'boolean', default: false },
    facing: { type: 'string' },
    tags: { type: 'string' },
    description: { type: 'string' },
    out: { type: 'string' },
    bot: { type: 'string' },
    force: { type: 'boolean', default: false },
    license: { type: 'string' },
    author: { type: 'string' },
    source: { type: 'string' },
    url: { type: 'string' },
    'license-file': { type: 'string' },
    style: { type: 'string' },
    category: { type: 'string' }
  }
})

const die = (msg: string): never => { console.error(msg); process.exit(1) }
const file = positionals[0] ?? die('usage: blueprint-import <file.schem|.schematic|.litematic|.nbt|.bp> [--name x] [--crop "x1 y1 z1 x2 y2 z2"] [--max-blocks n] [--no-air] [--no-terrain] [--facing f] [--tags a,b] [--out dir | --bot name]')
const name = (values.name ?? basename(file).replace(/\.[^.]+$/, '')).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')
const bad = checkName(name)
if (bad) die(bad)
if (values.facing && !FACINGS.includes(values.facing as Facing)) die(`--facing must be one of ${FACINGS.join(', ')}`)
const outDir = values.bot ? resolve('data', 'bots', values.bot, 'blueprints') : values.out ? resolve(values.out) : null
/** Writing into the shared library (blueprints/library/, or any folder with a LICENSES.md): attribution is required. */
const shared = !!outDir && (outDir === resolve(COMMUNITY_DIR) || existsSync(join(outDir, 'LICENSES.md')))
const categories = values.category ? values.category.split(',').map(c => c.trim()) : undefined
for (const c of categories ?? []) if (!(CATEGORIES as readonly string[]).includes(c)) die(`--category must be among ${CATEGORIES.join(', ')}`)
if (values.license && !licenseAllowed(values.license) && shared) die(`--license ${values.license} doesn't allow sharing a converted copy; the shared library takes MIT, Apache-2.0, CC0-1.0, CC-BY, CC-BY-SA, LGPL, BSD or public domain`)
if (shared) {
  const missing = (['license', 'author', 'source'] as const).filter(k => !values[k])
  if (missing.length) die(`the shared library needs ${missing.map(k => `--${k}`).join(', ')} (docs/guide/blueprints.md#contributing-a-blueprint)`)
  if (!/^https:\/\//.test(values.source!)) die('--source must be the https page the build comes from')
  if (!NO_TEXT_NEEDED.test(values.license!) && !values['license-file']) die(`--license-file is required for ${values.license}: the license text (the repository's LICENSE file)`)
}
const licenseName = values['license-file'] ? `${name}.txt` : undefined
const crop = values.crop ? parseBox(values.crop) ?? die('--crop takes six whole numbers: "x1 y1 z1 x2 y2 z2"') : undefined

try {
  const s = await readSchematic(readFileSync(file))
  const names = [...new Set(s.palette.map(e => e.name.replace(/^minecraft:/, '')))]
  const tags = values.tags ? values.tags.split(',').map(t => t.trim()).filter(Boolean) : guessTags(`${name} ${values.description ?? ''}`, names)
  const out = importStructure(s, {
    name, description: values.description, facing: values.facing as Facing | undefined, air: !values['no-air'], terrain: !values['no-terrain'], anyWood: !values.exact, maxBlocks: Number(values['max-blocks']), ...(crop ? { crop } : {}),
    meta: {
      tags, ...(categories ? { category: categories.length === 1 ? categories[0] : categories } : {}), ...(values.style ? { style: values.style } : {}),
      author: values.author ?? process.env.USER ?? 'cli', source: values.source ?? `imported from ${basename(file)} (${s.format})`,
      ...(values.url ? { url: values.url } : {}), ...(values.license ? { license: values.license } : {}),
      ...(licenseName ? { license_file: `licenses/${licenseName}` } : {}), created: today()
    }
  })
  const bp = parseBlueprint(out.yaml, name)
  const survival = survivalReport(bp)
  const yaml = withMeta(out.yaml, survivalMeta(survival))
  for (const w of out.warnings) console.error(`warning: ${w}`)
  console.error(`${s.format}: ${s.width}x${s.depth}x${s.height} -> ${name}: ${out.width}x${out.depth}x${out.height}, ${out.blocks} blocks, entrance ${out.facing}`)
  console.error(`survival: ${fmtSurvival(survival)}`)
  if (!outDir) {
    console.log(yaml)
    console.error(renderBlueprint(bp, { layers: false }))
  } else {
    const path = writeLearned(outDir, name, yaml, values.force)
    console.error(`wrote ${path}`)
    if (shared) {
      if (values['license-file']) {
        mkdirSync(join(outDir, 'licenses'), { recursive: true })
        copyFileSync(values['license-file'], join(outDir, 'licenses', licenseName!))
      }
      console.error(`wrote ${writeLicensesIndex(outDir)}`)
      const r = checkBlueprintFile(path, true, { known: isVanillaBlockOrItem, full: true })
      for (const w of r.warnings) console.error(`warning: ${w}`)
      if (r.problems.length) die(`it doesn't pass the library checks yet:\n  ${r.problems.join('\n  ')}`)
      console.error(renderBlueprint(bp, { layers: false }))
      console.error('passes the library checks; run just blueprint-check before committing')
    }
  }
} catch (e) {
  die(`can't import ${file}: ${(e as Error).message}`)
}
