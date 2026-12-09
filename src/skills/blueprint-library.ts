// Blueprint libraries: where blueprints live, a small searchable index, the checks an
// LLM-designed blueprint has to pass, the building policy (library | creative | ask) and safe
// file handling for the bot's own (learned) library. Pure or plain fs; the actions are in
// library.ts.
//
//   shipped   blueprints/, blueprints/library/    read only, comes with the code (library/: fetched, freely licensed)
//   user      settings.build.blueprintDirs        read only, the owner's folders (profile `blueprints:`)
//   learned   data/bots/<name>/blueprints/        written by the bot: captured, imported, designed
//
// Later libraries win by name, but a learned blueprint never takes a shipped or user name.
import { readdirSync, readFileSync, existsSync, statSync, lstatSync, realpathSync, mkdirSync, writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { join, resolve, sep, isAbsolute, basename } from 'node:path'
import YAML from 'yaml'
import {
  parseBlueprint, resolveRoles, solidCells, orderCells, isBlueprintFile, BLUEPRINTS_DIR, type Blueprint
} from './blueprint.ts'
import { planPlacement, DIR_VEC, type PlaceEnv } from './blockstate.ts'
import { holdCaches, onCachesGone, cachesGone } from './generationCache.ts'

export type LibraryKind = 'shipped' | 'user' | 'learned'
export interface LibraryDir { kind: LibraryKind, dir: string }

interface SettingsHolder { settings: Record<string, unknown>, dataDir: string }

const buildSettings = (agent: Pick<SettingsHolder, 'settings'>) => (agent.settings.build ?? {}) as { blueprintDirs?: string | string[], importDir?: string, importMaxBlocks?: number, designMaxBlocks?: number, captureMaxSize?: number, captureMaxBlocks?: number }

/** The bot's own library: data/bots/<name>/blueprints/. */
export const learnedDir = (agent: Pick<SettingsHolder, 'dataDir'>) => resolve(agent.dataDir, 'blueprints')

/** The only folder blueprint_import reads from: settings.build.importDir, default blueprints/import/. */
export const importDir = (agent: Pick<SettingsHolder, 'settings'>) => resolve(buildSettings(agent).importDir ?? join(BLUEPRINTS_DIR, 'import'))

/** Freely licensed blueprints fetched with `just blueprint-fetch` and committed (blueprints/sources.yaml). */
export const COMMUNITY_DIR = join(BLUEPRINTS_DIR, 'library')
/** Fetched blueprints whose license doesn't allow committing them; gitignored, add it to blueprintDirs to use it. */
export const DOWNLOADED_DIR = join(BLUEPRINTS_DIR, 'downloaded')

/** Shipped (blueprints/ and blueprints/library/), then the user's folders, then the learned library (later wins by name). */
export function libraryDirs (agent?: SettingsHolder): LibraryDir[] {
  const out: LibraryDir[] = [{ kind: 'shipped', dir: BLUEPRINTS_DIR }, { kind: 'shipped', dir: COMMUNITY_DIR }]
  if (!agent) return out
  const extra = buildSettings(agent).blueprintDirs
  for (const d of [extra ?? []].flat()) if (typeof d === 'string' && d) out.push({ kind: 'user', dir: resolve(d) })
  out.push({ kind: 'learned', dir: learnedDir(agent) })
  return out
}

/** Limits, from settings.build with defaults. */
export function limits (agent?: Pick<SettingsHolder, 'settings'>) {
  const b = agent ? buildSettings(agent) : {}
  return {
    importMaxBlocks: Number(b.importMaxBlocks ?? 4000),
    designMaxBlocks: Number(b.designMaxBlocks ?? 1500),
    designMaxSize: 24,
    captureMaxSize: Number(b.captureMaxSize ?? 32),
    captureMaxBlocks: Number(b.captureMaxBlocks ?? 4000)
  }
}

// ------------------------------------------------------------------ index

/** One line of the index: enough to search and choose without loading the cells. */
export interface IndexEntry {
  name: string
  library: LibraryKind
  file: string
  description: string
  tags: string[]
  /** width (x), depth (z), height (y). */
  size: [number, number, number]
  blocks: number
  /** Blocks by item, most first (role defaults). */
  materials: Record<string, number>
  author?: string
  source?: string
  created?: string
  rating?: number
  notes?: string
  license?: string
  /** house, farm, defence, castle, decoration, infrastructure: from meta.category or the tags. */
  categories: Category[]
  /** By block count, bumped for tall or wide builds (sizeClass). */
  sizeClass: SizeClass
  /** medieval, nordic, asian, desert, ice...: meta.style, else guessed from name, tags and materials. */
  style?: string
  /** What a survival bot can make of it (meta.feasibility, written by fetch, import and blueprint-check --fix). */
  feasibility?: Feasibility
  /** Blocks that need items gather_materials can't make (meta.uncraftable, summed). */
  uncraftable?: number
  /** A generated (parametric) design: its knobs, from registerGenerated. */
  generated?: GeneratedInfo
}

export interface Library {
  /** Winners by name, in library order. */
  entries: IndexEntry[]
  blueprints: Map<string, Blueprint>
  errors: string[]
}

/** What a blueprint is made of, by default item, most first. */
export function materialSummary (bp: Blueprint): Record<string, number> {
  const roles = resolveRoles(bp, {})
  const n = new Map<string, number>()
  for (const c of solidCells(bp.cells)) {
    const item = roles[c.role]?.item ?? c.role
    n.set(item, (n.get(item) ?? 0) + 1)
  }
  return Object.fromEntries([...n].sort((a, b) => b[1] - a[1]))
}

export function indexEntry (bp: Blueprint, library: LibraryKind, file: string): IndexEntry {
  const m = (bp.meta ?? {}) as Record<string, unknown>
  const tags = Array.isArray(m.tags) ? m.tags.map(String) : []
  const blocks = solidCells(bp.cells).length
  const materials = materialSummary(bp)
  const size: [number, number, number] = [bp.width, bp.depth, bp.height]
  const e: IndexEntry = {
    name: bp.name,
    library,
    file,
    description: bp.description,
    tags,
    size,
    blocks,
    materials,
    categories: categoriesOf(tags, m.category),
    sizeClass: sizeClass(blocks, size)
  }
  for (const k of ['author', 'source', 'created', 'notes', 'license'] as const) if (typeof m[k] === 'string') e[k] = m[k] as string
  if (typeof m.rating === 'number') e.rating = m.rating
  const style = typeof m.style === 'string' ? m.style.toLowerCase() : guessStyle(`${bp.name} ${tags.join(' ')}`, materials)
  if (style) e.style = style
  if (FEASIBILITY.includes(m.feasibility as Feasibility)) e.feasibility = m.feasibility as Feasibility
  if (m.uncraftable && typeof m.uncraftable === 'object') e.uncraftable = Object.values(m.uncraftable as Record<string, unknown>).reduce<number>((a, v) => a + (Number(v) || 0), 0)
  return e
}

// ------------------------------------------------------------------ categories, size, style, feasibility

/** The fixed categories every blueprint falls into (one or more), for browsing and search. */
export const CATEGORIES = ['house', 'farm', 'defence', 'castle', 'decoration', 'infrastructure'] as const
export type Category = typeof CATEGORIES[number]

/** Tag -> category. A tag that is a category counts as itself. */
const CATEGORY_OF: Record<string, Category> = {
  home: 'house', hut: 'house', cottage: 'house', cabin: 'house', shelter: 'house', manor: 'house', mansion: 'house', villa: 'house', tent: 'house', yurt: 'house',
  barn: 'farm', pen: 'farm', animals: 'farm', field: 'farm', crops: 'farm', stable: 'farm', greenhouse: 'farm',
  defense: 'defence', tower: 'defence', watchtower: 'defence', wall: 'defence', walls: 'defence', gate: 'defence', gatehouse: 'defence', outpost: 'defence', fort: 'defence', bastion: 'defence', barracks: 'defence',
  keep: 'castle', palace: 'castle', fortress: 'castle', citadel: 'castle', stronghold: 'castle',
  well: 'decoration', statue: 'decoration', fountain: 'decoration', garden: 'decoration', monument: 'decoration', shrine: 'decoration', temple: 'decoration', church: 'decoration', cathedral: 'decoration', pagoda: 'decoration', ruin: 'decoration',
  bridge: 'infrastructure', road: 'infrastructure', path: 'infrastructure', dock: 'infrastructure', harbour: 'infrastructure', mine: 'infrastructure', storage: 'infrastructure', workshop: 'infrastructure', platform: 'infrastructure', market: 'infrastructure', stall: 'infrastructure'
}

/** Categories from meta.category (a name or a list) and the tags, in CATEGORIES order. */
export function categoriesOf (tags: string[], explicit?: unknown): Category[] {
  const out = new Set<Category>()
  for (const t of [explicit ?? []].flat().map(String).concat(tags)) {
    const k = t.toLowerCase()
    if ((CATEGORIES as readonly string[]).includes(k)) out.add(k as Category)
    else if (CATEGORY_OF[k]) out.add(CATEGORY_OF[k]!)
  }
  return CATEGORIES.filter(c => out.has(c))
}

export const SIZE_CLASSES = ['small', 'medium', 'large', 'huge'] as const
export type SizeClass = typeof SIZE_CLASSES[number]

/**
 * small < 150 blocks, medium < 600, large < 3000, huge from 3000. A build 20 or more tall or
 * wide is at least large, 40 or more at least huge.
 */
export function sizeClass (blocks: number, size?: [number, number, number]): SizeClass {
  let i = blocks < 150 ? 0 : blocks < 600 ? 1 : blocks < 3000 ? 2 : 3
  const side = size ? size.reduce((a, b) => Math.max(a, b), -Infinity) : 0
  if (side >= 40) i = Math.max(i, 3)
  else if (side >= 20) i = Math.max(i, 2)
  return SIZE_CLASSES[i]!
}

/** Styles the guesser knows; meta.style may name any other. */
export const STYLES = ['medieval', 'nordic', 'asian', 'desert', 'ice', 'nether', 'rustic', 'jungle', 'modern'] as const

const STYLE_WORDS: Record<string, string> = {
  medieval: 'medieval', castle: 'medieval', keep: 'medieval', nordic: 'nordic', viking: 'nordic', taiga: 'nordic', asian: 'asian', chinese: 'asian', japanese: 'asian', pagoda: 'asian',
  hui: 'asian', ganlan: 'asian', yurt: 'asian', sunzi: 'asian', desert: 'desert', sandstone: 'desert', mesa: 'desert', badlands: 'desert', ice: 'ice', icy: 'ice', snowy: 'ice', igloo: 'ice',
  nether: 'nether', crimson: 'nether', warped: 'nether', jungle: 'jungle', modern: 'modern'
}

/** A style from words in the name and tags, else from what most of the blocks are. Undefined when nothing stands out. */
export function guessStyle (text: string, materials: Record<string, number>): string | undefined {
  for (const t of tokens(text)) if (STYLE_WORDS[t]) return STYLE_WORDS[t]
  const total = Object.values(materials).reduce((a, b) => a + b, 0) || 1
  const share = (re: RegExp) => Object.entries(materials).filter(([k]) => re.test(k)).reduce((a, [, v]) => a + v, 0) / total
  if (share(/(^|_)(ice|snow)/) > 0.15) return 'ice'
  if (share(/sandstone|^sand$|terracotta/) > 0.25) return 'desert'
  if (share(/nether|blackstone|basalt|crimson|warped/) > 0.25) return 'nether'
  if (share(/bamboo|jungle/) > 0.25) return 'jungle'
  if (share(/stone_brick|cobblestone|^stone$|andesite|deepslate_brick|tuff_brick/) > 0.35) return 'medieval'
  if (share(/spruce|dark_oak/) > 0.3) return 'nordic'
  if (share(/oak|birch|planks|_log$/) > 0.4) return 'rustic'
  return undefined
}

/**
 * What a survival bot makes of a blueprint: `survival` when every block can be placed in build
 * order, nothing floats and gather_materials makes every item; `mostly` when a few blocks (at
 * most a quarter, the decoration usually) need items it can't make or can't be placed; `creative`
 * otherwise. Written into meta by blueprint-survival.ts.
 */
export const FEASIBILITY = ['survival', 'mostly', 'creative'] as const
export type Feasibility = typeof FEASIBILITY[number]

export function feasibilityOf (blocks: number, uncraftable: number, unplaceable: number, floating: number): Feasibility {
  if (!uncraftable && !unplaceable && !floating) return 'survival'
  const stuck = unplaceable + floating
  return stuck <= Math.max(2, blocks * 0.02) && uncraftable <= blocks * 0.25 ? 'mostly' : 'creative'
}

let cache: { sig: string, lib: Library } | null = null
// the parsed library goes with this code generation (generationCache.ts)
onCachesGone(() => { cache = null })

/**
 * Loads every library (missing folders are fine) into an index plus the parsed blueprints.
 * Cached until a file changes, so searching is cheap. A learned blueprint with the name of a
 * shipped or user one is reported and skipped.
 */
export function loadLibrary (dirs: LibraryDir[]): Library {
  const files: { kind: LibraryKind, path: string, mtime: number }[] = []
  for (const { kind, dir } of dirs) {
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir).filter(isBlueprintFile).sort()) {
      const path = join(dir, f)
      try {
        const st = lstatSync(path)
        if (!st.isFile()) continue // no symlinks or folders
        files.push({ kind, path, mtime: st.mtimeMs })
      } catch {}
    }
  }
  const sig = files.map(f => `${f.kind}:${f.path}:${f.mtime}`).join('|')
  if (cache && cache.sig === sig) return cache.lib
  const blueprints = new Map<string, Blueprint>()
  const entries = new Map<string, IndexEntry>()
  const errors: string[] = []
  for (const f of files) {
    try {
      const bp = parseBlueprint(readFileSync(f.path, 'utf8'), basename(f.path))
      const prev = entries.get(bp.name)
      if (f.kind === 'learned' && prev && prev.library !== 'learned') { errors.push(`${basename(f.path)}: learned blueprint "${bp.name}" has the name of a ${prev.library} one, ignored`); continue }
      blueprints.set(bp.name, bp)
      entries.set(bp.name, indexEntry(bp, f.kind, f.path))
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  const lib = { entries: [...entries.values()], blueprints, errors }
  if (!cachesGone()) cache = { sig, lib }
  return lib
}

// ------------------------------------------------------------------ generated designs

/** One knob of a generated design: what it changes, its default and the values it takes. */
export interface Knob {
  description: string
  default: string | number | boolean
  /** The values it takes (a fixed list); else any value of the default's type. */
  values?: (string | number | boolean)[]
  min?: number
  max?: number
}

export interface GeneratedInfo {
  /** One line for blueprint_list and search ("a walled fortress sized to its site"). */
  description?: string
  tags?: string[]
  /** The knobs and their defaults. */
  knobs?: Record<string, Knob>
  /** Where an agent sets the knobs: settings.<key> (e.g. "fortress" for settings.fortress). */
  settings?: string
  /** The file that registers it, for blueprint_show. */
  source?: string
}

/** What a generator may read: the agent's settings, data folder and storage. */
export type GeneratorAgent = SettingsHolder & { storage?: unknown }
export type KnobValues = Record<string, string | number | boolean>
/** Makes the blueprint for an agent and the knob values (defaults, then settings.<settings>); null when it has nothing to offer right now. */
export type Generator = (agent: GeneratorAgent, knobs: KnobValues) => Blueprint | null

const generators = new Map<string, { make: Generator, info: GeneratedInfo }>()

/**
 * Registers a generated (parametric) design under a name: code that makes a blueprint for an
 * agent instead of a file. It shows up in blueprint_list, blueprint_search and blueprint_show with
 * its knobs, and build finds it by name. Generated designs come after every library and win by
 * name. Call it at module load of the generator (registering a name again replaces it).
 */
export function registerGenerated (name: string, make: Generator, info: GeneratedInfo = {}): void {
  const bad = checkName(name)
  if (bad) throw new Error(`registerGenerated: ${bad}`)
  generators.set(name, { make, info })
}

export function unregisterGenerated (name: string): boolean {
  return generators.delete(name)
}

/** The registered generated designs, by name. */
export function generatedDesigns (): { name: string, info: GeneratedInfo }[] {
  return [...generators].map(([name, g]) => ({ name, info: g.info }))
}

/** Runs one generated design with the given knob values (tools such as the viewer); undefined when no generator has that name. */
export function runGenerated (name: string, agent: GeneratorAgent, knobs: KnobValues): Blueprint | null | undefined {
  const g = generators.get(name)
  return g ? g.make(agent, knobs) : undefined
}

/** The knob values for an agent: each knob's default, overlaid with settings.<info.settings> and then `overrides`. */
export function knobValues (info: GeneratedInfo, agent?: Pick<SettingsHolder, 'settings'>, overrides: KnobValues = {}): KnobValues {
  const out: KnobValues = {}
  for (const [k, knob] of Object.entries(info.knobs ?? {})) out[k] = knob.default
  const set = info.settings && agent ? agent.settings[info.settings] : undefined
  if (set && typeof set === 'object') for (const [k, v] of Object.entries(set as Record<string, unknown>)) if (['string', 'number', 'boolean'].includes(typeof v)) out[k] = v as string | number | boolean
  return { ...out, ...overrides }
}

/** Every blueprint this agent can build: the libraries (cached until a file changes) plus the generated designs. */
export function agentLibrary (agent: GeneratorAgent): Library {
  holdCaches(agent)
  const lib = loadLibrary(libraryDirs(agent))
  if (!generators.size) return lib
  const blueprints = new Map(lib.blueprints)
  const entries = lib.entries.filter(e => !generators.has(e.name))
  const errors = [...lib.errors]
  for (const [name, { make, info }] of generators) {
    try {
      const bp = make(agent, knobValues(info, agent))
      if (!bp) continue
      blueprints.set(name, bp)
      const e = indexEntry(bp, 'shipped', `generated:${name}`)
      if (info.description) e.description = info.description
      if (info.tags?.length) { e.tags = [...new Set([...e.tags, ...info.tags])]; e.categories = categoriesOf(e.tags, (bp.meta as Record<string, unknown> | undefined)?.category) }
      if (!e.tags.includes('generated')) e.tags.push('generated')
      e.generated = info
      e.source ??= info.source ?? 'generated'
      entries.push(e)
    } catch (err) { errors.push(`generated ${name}: ${(err as Error).message}`) }
  }
  return { entries, blueprints, errors }
}

/** "levels=2 (1-4), walls=stone|wood" for a generated design. */
export function fmtKnobs (info: GeneratedInfo): string {
  return Object.entries(info.knobs ?? {}).map(([k, n]) => `${k}=${n.default}${n.values ? ` (${n.values.join('|')})` : n.min !== undefined || n.max !== undefined ? ` (${n.min ?? ''}-${n.max ?? ''})` : ''}`).join(', ')
}

/** One compact line per blueprint for chat and the LLM. */
export function fmtEntry (e: IndexEntry): string {
  const top = Object.entries(e.materials).slice(0, 3).map(([k, n]) => `${n} ${k}`).join(', ')
  const tags = e.tags.length ? ` [${e.tags.join(',')}]` : ''
  const lib = e.library === 'shipped' ? '' : ` (${e.library}${e.rating !== undefined ? `, ${e.rating}/5` : ''})`
  const kind = [e.sizeClass, e.style, e.feasibility && (e.feasibility === 'survival' ? 'survival' : e.feasibility === 'mostly' ? `mostly survival${e.uncraftable ? `, ${e.uncraftable} special` : ''}` : 'creative')].filter(Boolean).join(', ')
  const knobs = e.generated?.knobs && Object.keys(e.generated.knobs).length ? `; generated, knobs ${fmtKnobs(e.generated)}${e.generated.settings ? ` (settings.${e.generated.settings})` : ''}` : ''
  return `${e.name}${lib}: ${e.size[0]}x${e.size[1]}x${e.size[2]}, ${e.blocks} blocks, ${kind}${tags} - ${e.description}; ${top}${knobs}`
}

// ------------------------------------------------------------------ search

export interface SearchQuery {
  /** Free text: "small stone house", matched against name, tags, description, materials. */
  text?: string
  tags?: string[]
  /** An item the blueprint should use (cobblestone, spruce, glass). */
  material?: string
  /** Footprint limit: the larger of width and depth. */
  maxSize?: number
  maxHeight?: number
  maxBlocks?: number
  /** small (< 150 blocks), medium (< 600), large (< 3000), huge; see sizeClass. Scores, doesn't filter. */
  size?: SizeClass
  library?: LibraryKind
  /** Only blueprints in this category (house, farm, defence, castle, decoration, infrastructure). */
  category?: Category
  /** Only this style (medieval, nordic, asian, desert, ice...). */
  style?: string
  /** survival: only buildable as it is; mostly: also those needing a few special blocks; creative: anything. */
  feasibility?: Feasibility
}

const SYNONYMS: Record<string, string> = {
  home: 'house', hut: 'house', cottage: 'house', cabin: 'house', shelter: 'house', base: 'house',
  defense: 'defence', defensive: 'defence', fort: 'defence', fortress: 'defence', castle: 'defence', wall: 'defence', walls: 'defence', tower: 'defence', watchtower: 'defence',
  keep: 'castle', palace: 'castle', citadel: 'castle', castles: 'castle', bridge: 'infrastructure', road: 'infrastructure',
  farms: 'farm', field: 'farm', crops: 'farm', decor: 'decoration', decorative: 'decoration', statue: 'decoration', fountain: 'decoration'
}

const STOP = new Set(['a', 'an', 'the', 'of', 'with', 'and', 'for', 'to', 'me', 'us', 'build', 'make', 'please', 'some', 'nice', 'one', 'it', 'my', 'our'])

export const tokens = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 1 && !STOP.has(t))

export interface SearchHit { entry: IndexEntry, score: number, why: string[] }

/**
 * Ranks blueprints for a request. Size, height, block and library limits are hard filters;
 * tags, text and material add to the score (tags most). With a query, blueprints that match
 * nothing are left out. Ties go to the higher rating, then the bot's own library.
 */
export function searchLibrary (entries: IndexEntry[], q: SearchQuery): SearchHit[] {
  const qtags = (q.tags ?? []).map(t => SYNONYMS[t.toLowerCase()] ?? t.toLowerCase())
  const qtext = tokens(q.text ?? '')
  const material = q.material?.toLowerCase().replace(/^minecraft:/, '')
  const hasQuery = qtags.length > 0 || qtext.length > 0 || !!material || !!q.size
  // a category, style or feasibility alone is a filter: everything that passes it matches
  const hits: SearchHit[] = []
  for (const e of entries) {
    if (q.library && e.library !== q.library) continue
    if (q.maxSize && Math.max(e.size[0], e.size[1]) > q.maxSize) continue
    if (q.maxHeight && e.size[2] > q.maxHeight) continue
    if (q.maxBlocks && e.blocks > q.maxBlocks) continue
    if (q.category && !e.categories.includes(q.category)) continue
    if (q.style && e.style !== q.style.toLowerCase()) continue
    if (q.feasibility && q.feasibility !== 'creative' && !(e.feasibility === 'survival' || (q.feasibility === 'mostly' && e.feasibility === 'mostly'))) continue
    let score = 0
    const why: string[] = []
    const etags = e.tags.map(t => t.toLowerCase())
    const cats: string[] = e.categories
    for (const t of qtags) if (etags.includes(t)) { score += 5; why.push(`tag ${t}`) } else if (cats.includes(t) || cats.includes(CATEGORY_OF[t] ?? '')) { score += 4; why.push(`category ${cats.includes(t) ? t : CATEGORY_OF[t]}`) }
    const name = tokens(e.name)
    const desc = new Set(tokens(e.description))
    const mats = Object.keys(e.materials).join(' ')
    for (const t of qtext) {
      const syn = SYNONYMS[t]
      if (name.includes(t)) { score += 4; why.push(`name ${t}`) } else if (etags.includes(t) || (syn && etags.includes(syn))) { score += 3; why.push(`tag ${syn && !etags.includes(t) ? syn : t}`) } else if (cats.includes(t) || (syn && cats.includes(syn))) { score += 3; why.push(`category ${cats.includes(t) ? t : syn}`) } else if (desc.has(t)) { score += 1.5; why.push(`text ${t}`) } else if (mats.includes(t)) { score += 1; why.push(`uses ${t}`) }
    }
    if (material) {
      const n = Object.entries(e.materials).filter(([k]) => k.includes(material)).reduce((a, [, v]) => a + v, 0)
      if (n) { score += 3 + Math.min(2, n / Math.max(1, e.blocks) * 4); why.push(`uses ${material}`) }
    }
    if (q.size && e.sizeClass === q.size) { score += 2; why.push(q.size) }
    if (q.category) why.push(q.category)
    if (hasQuery && score === 0) continue
    // ties: the bot's own first, the fetched community library after the hand-made shipped set
    score += (e.rating ?? 2.5) * 0.1 + (e.library === 'learned' ? 0.2 : 0) - (e.file.startsWith(COMMUNITY_DIR) ? 0.15 : 0)
    hits.push({ entry: e, score: Math.round(score * 100) / 100, why })
  }
  return hits.sort((a, b) => b.score - a.score || a.entry.blocks - b.entry.blocks || a.entry.name.localeCompare(b.entry.name))
}

/** Tags guessed from a name, description and the blocks used, for imports and captures without tags. */
export function guessTags (text: string, blocks: string[]): string[] {
  const out = new Set<string>()
  for (const t of tokens(text)) {
    const s = SYNONYMS[t] ?? t
    if ((CATEGORIES as readonly string[]).includes(s)) out.add(s)
  }
  const has = (re: RegExp) => blocks.some(b => re.test(b))
  if (!out.size) {
    if (has(/_bed$/) || (has(/_door$/) && has(/_stairs$|_slab$/))) out.add('house')
    else if (has(/^farmland$|^(wheat|carrots|potatoes|beetroots)$/)) out.add('farm')
    else if (has(/_wall$/) && !has(/_door$/)) out.add('defence')
  }
  return [...out]
}

// ------------------------------------------------------------------ design checks

export interface DesignReport { problems: string[], warnings: string[] }

const where = (bp: Blueprint, c: { x: number, y: number, z: number, glyph?: string, role: string }) =>
  `layer ${c.y} row ${c.z} col ${c.x}${c.glyph ? ` "${c.glyph}"` : ''} (${bp.roles[c.role]?.default ?? c.role})`

/**
 * Cells that can't be placed in build order: nothing solid to click for their state, after
 * up to six passes (the same simulation the shipped-blueprint test runs). Layer 0 stands on
 * the ground.
 */
export function unplaceableCells (bp: Blueprint) {
  const roles = resolveRoles(bp, {})
  const order = orderCells(bp.cells, roles).filter(c => c.role !== 'air' && !c.passive)
  const solid = new Set<string>()
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`
  let deferred = order.slice()
  for (let round = 0; round < 6 && deferred.length; round++) {
    deferred = deferred.filter(c => {
      const e: PlaceEnv = {
        solid: d => { const v = DIR_VEC[d]; return c.y + v.y < 0 || solid.has(key(c.x + v.x, c.y + v.y, c.z + v.z)) },
        free: () => true
      }
      if (!planPlacement(roles[c.role]!.item, c.state, e).length) return true
      solid.add(key(c.x, c.y, c.z))
      return false
    })
  }
  return deferred
}

/** Blocks with no chain of touching blocks down to the bottom layer (they'd hang in the air). */
export function floatingCells (bp: Blueprint) {
  const solid = solidCells(bp.cells)
  if (!solid.length) return []
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`
  const byPos = new Map(solid.map(c => [key(c.x, c.y, c.z), c]))
  const bottom = solid.map(c => c.y).reduce((a, b) => Math.min(a, b), Infinity)
  const seen = new Set<string>()
  const queue = solid.filter(c => c.y === bottom)
  for (const c of queue) seen.add(key(c.x, c.y, c.z))
  while (queue.length) {
    const c = queue.pop()!
    for (const v of Object.values(DIR_VEC)) {
      const k = key(c.x + v.x, c.y + v.y, c.z + v.z)
      const n = byPos.get(k)
      if (n && !seen.has(k)) { seen.add(k); queue.push(n) }
    }
  }
  return solid.filter(c => !seen.has(key(c.x, c.y, c.z)))
}

const NAME_RE = /^[a-z0-9_]+(:[a-z0-9_./-]+)?$/

/**
 * Sanity checks for a blueprint someone (usually the LLM) designed: size and block limits,
 * real block or item names (`knownBlock`), every block placeable in build order, nothing floating. Problems are
 * worded so the model can fix the YAML and try again.
 */
export function checkDesign (bp: Blueprint, lim: { maxSize: number, maxBlocks: number }, knownBlock: (name: string) => boolean): DesignReport {
  const problems: string[] = []
  const warnings: string[] = []
  if (bp.width > lim.maxSize || bp.depth > lim.maxSize || bp.height > lim.maxSize) problems.push(`too big: ${bp.width}x${bp.depth}x${bp.height}, at most ${lim.maxSize} on each side`)
  const blocks = solidCells(bp.cells).length
  if (blocks > lim.maxBlocks) problems.push(`too many blocks: ${blocks}, at most ${lim.maxBlocks}`)
  for (const [name, r] of Object.entries(bp.roles)) {
    const item = r.default
    if (!NAME_RE.test(item)) { problems.push(`role ${name}: "${item}" is not a block id (lowercase, like oak_planks)`); continue }
    if (item.includes(':') && !item.startsWith('minecraft:')) warnings.push(`modded block ${item}: the bot can only place it if it carries one`)
    else if (!knownBlock(item.replace(/^minecraft:/, ''))) problems.push(`role ${name}: unknown block "${item}"${suggest(item, knownBlock)}`)
  }
  if (problems.length) return { problems, warnings }
  const stuck = unplaceableCells(bp)
  if (stuck.length) problems.push(`${stuck.length} block${stuck.length === 1 ? '' : 's'} can't be placed in build order (nothing to click for their state): ${stuck.slice(0, 5).map(c => where(bp, c) + (c.state ? ` [${Object.entries(c.state).map(([k, v]) => `${k}=${v}`).join(',')}]` : '')).join('; ')}`)
  const floating = floatingCells(bp)
  if (floating.length) problems.push(`${floating.length} block${floating.length === 1 ? '' : 's'} float with nothing under or beside them connecting to the ground: ${floating.slice(0, 5).map(c => where(bp, c)).join('; ')}`)
  const air = bp.cells.filter(c => c.role === 'air').length
  if (!air && bp.height > 2) warnings.push('no "." air cells: the inside is "don\'t care", so clutter in it stays')
  return { problems, warnings }
}

function suggest (item: string, known: (n: string) => boolean): string {
  const tries = [`${item}s`, item.replace(/s$/, ''), item.replace(/_planks?$/, '_planks'), item.replace(/^wood_/, 'oak_'), `oak_${item}`]
  const hit = tries.find(t => t !== item && known(t))
  return hit ? ` (did you mean ${hit}?)` : ''
}

// ------------------------------------------------------------------ policy

export type BuildingPolicy = 'library' | 'creative' | 'ask'
export const POLICIES: BuildingPolicy[] = ['library', 'creative', 'ask']

export function buildingPolicy (settings: Record<string, unknown>): BuildingPolicy {
  const v = settings.building
  return POLICIES.includes(v as BuildingPolicy) ? v as BuildingPolicy : 'library'
}

export interface PolicyDecision {
  mode: 'build' | 'design' | 'ask'
  /** build: the blueprint to use; design: the fallback if designing fails. */
  pick?: IndexEntry
  /** ask: the matches to offer. */
  options: IndexEntry[]
  message: string
}

/**
 * What to do for a build request under a policy:
 * - library: the best match; nothing matches: design one
 * - creative: design one, the best match as the fallback
 * - ask: owner online and something matches: offer up to 3 matches (or a new design); otherwise library
 */
export function decideBuilding (policy: BuildingPolicy, hits: SearchHit[], ownerOnline: boolean, owner?: string): PolicyDecision {
  const best = hits[0]?.entry
  const options = hits.slice(0, 3).map(h => h.entry)
  const byLibrary = (why: string): PolicyDecision => best
    ? { mode: 'build', pick: best, options, message: `${why}use ${best.name}: build template=${best.name}${options.length > 1 ? ` (other matches: ${options.slice(1).map(o => o.name).join(', ')})` : ''}` }
    : { mode: 'design', options: [], message: `${why}nothing in the library fits: design one with blueprint_design, then build it` }
  if (policy === 'creative') {
    return { mode: 'design', ...(best ? { pick: best } : {}), options, message: `policy creative: design a new blueprint for this with blueprint_design (look at blueprint_show ${best?.name ?? 'small_house'} for the format), then build it${best ? `; if the design keeps failing, build template=${best.name}` : ''}` }
  }
  if (policy === 'ask') {
    if (ownerOnline && options.length) {
      return { mode: 'ask', options, message: `policy ask: ask ${owner ?? 'the owner'} which they want: ${options.map(o => `${o.name} (${o.size[0]}x${o.size[1]}, ${o.description})`).join('; ')}; or a new design. Then call update_goal wait_for_owner=true` }
    }
    return byLibrary(ownerOnline ? 'policy ask, but nothing to offer: ' : 'policy ask, owner offline so from the library: ')
  }
  return byLibrary('policy library: ')
}

// ------------------------------------------------------------------ safe files

/**
 * `root/name` when it stays inside root: no absolute paths, no "..", no NUL, and no symlink
 * (the file, or any folder on the way) that leads out. The file itself may not exist yet.
 * Returns null when the path isn't safe.
 */
export function safeChild (root: string, name: string): string | null {
  if (!name || name.includes('\0') || isAbsolute(name) || name.split(/[\\/]/).includes('..')) return null
  const base = resolve(root)
  const target = resolve(base, name)
  if (!target.startsWith(base + sep)) return null
  if (!existsSync(base)) return target
  const realBase = realpathSync(base)
  // the deepest existing part of the path must resolve inside the real root
  let probe = target
  while (!existsSync(probe) && probe.startsWith(base + sep)) probe = resolve(probe, '..')
  const real = realpathSync(probe)
  if (real !== realBase && !real.startsWith(realBase + sep)) return null
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) return null
  return target
}

const BP_NAME = /^[a-z0-9_]{1,48}$/

export function checkName (name: string): string | null {
  return BP_NAME.test(name) ? null : `bad name "${name}": lowercase letters, digits and _ (at most 48)`
}

/** Writes a learned blueprint as <name>.yaml (atomically). Throws when the name or path isn't safe or it exists and overwrite is off. */
export function writeLearned (dir: string, name: string, yaml: string, overwrite = false): string {
  const bad = checkName(name)
  if (bad) throw new Error(bad)
  mkdirSync(dir, { recursive: true })
  const path = safeChild(dir, `${name}.yaml`)
  if (!path) throw new Error(`unsafe path for ${name}`)
  const existing = findLearnedFile(dir, name)
  if (existing && !overwrite) throw new Error(`a learned blueprint named ${name} already exists; pick another name or pass overwrite=true`)
  const tmp = `${path}.tmp`
  writeFileSync(tmp, yaml)
  renameSync(tmp, path)
  if (existing && existing !== path) unlinkSync(existing)
  return path
}

/** The file in the learned library that holds blueprint `name` (regular files only). */
export function findLearnedFile (dir: string, name: string): string | null {
  if (!existsSync(dir)) return null
  const direct = safeChild(dir, `${name}.yaml`)
  const files = readdirSync(dir).filter(f => /\.ya?ml$/.test(f)).map(f => safeChild(dir, f)).filter((f): f is string => !!f)
  const ordered = direct && files.includes(direct) ? [direct, ...files.filter(f => f !== direct)] : files
  for (const f of ordered) {
    try {
      if (!statSync(f).isFile() || lstatSync(f).isSymbolicLink()) continue
      const doc = YAML.parse(readFileSync(f, 'utf8')) as { name?: unknown } | null
      if (doc?.name === name) return f
    } catch {}
  }
  return null
}

export function deleteLearned (dir: string, name: string): string {
  const f = findLearnedFile(dir, name)
  if (!f) throw new Error(`no learned blueprint named ${name}`)
  unlinkSync(f)
  return f
}

/** Renames a learned blueprint: the name inside the file and the file itself. */
export function renameLearned (dir: string, from: string, to: string): string {
  const bad = checkName(to)
  if (bad) throw new Error(bad)
  const f = findLearnedFile(dir, from)
  if (!f) throw new Error(`no learned blueprint named ${from}`)
  if (findLearnedFile(dir, to)) throw new Error(`a learned blueprint named ${to} already exists`)
  const doc = YAML.parseDocument(readFileSync(f, 'utf8'))
  doc.set('name', to)
  const path = writeLearned(dir, to, doc.toString({ lineWidth: 100 }))
  if (path !== f) unlinkSync(f)
  return path
}

/**
 * Sets meta fields in blueprint YAML text (undefined leaves a field, null removes it). Only the
 * top-level `meta:` block is rewritten, one field per line in flow style; the rest of the file
 * (palette, layers, comments) stays exactly as written.
 */
export function withMeta (yaml: string, meta: Record<string, unknown>): string {
  // JSON or a flow-style document: write it out as block YAML first
  if (/^\s*[{[]/.test(yaml)) yaml = YAML.stringify(YAML.parse(yaml), { lineWidth: 0 })
  const doc = YAML.parseDocument(yaml)
  const cur = (doc.toJS() as { meta?: Record<string, unknown> } | null)?.meta ?? {}
  const next: Record<string, unknown> = { ...cur }
  for (const [k, v] of Object.entries(meta)) {
    if (v === null) delete next[k]
    else if (v !== undefined) next[k] = v
  }
  const block = Object.keys(next).length
    ? `meta:\n${Object.entries(next).map(([k, v]) => `  ${/^[A-Za-z0-9_]+$/.test(k) ? k : JSON.stringify(k)}: ${YAML.stringify(v, { collectionStyle: 'flow', lineWidth: 0 }).trim()}`).join('\n')}\n`
    : ''
  const re = /^meta:[^\n]*\n(?:(?:[ \t]+[^\n]*|[ \t]*)\n)*/m
  if (re.test(yaml)) return yaml.replace(re, () => block)
  // no meta yet: after the top-level description (with its continuation lines), else after name
  const at = /^description:[^\n]*\n(?:[ \t]+[^\n]*\n)*/m.exec(yaml) ?? /^name:[^\n]*\n/m.exec(yaml)
  if (!at) return `${yaml.endsWith('\n') ? yaml : `${yaml}\n`}${block}`
  const end = at.index + at[0].length
  return yaml.slice(0, end) + block + yaml.slice(end)
}

export const today = () => new Date().toISOString().slice(0, 10)

// ------------------------------------------------------------------ licenses (the shared library)

/**
 * Licenses a blueprint in blueprints/library/ may carry: they let us share a converted copy with
 * attribution. No non-commercial or no-derivatives variants, nothing unclear.
 */
export const ALLOWED_LICENSES = /^(MIT|MIT-0|Apache-2\.0|CC0-1\.0|CC-BY-(3\.0|4\.0)|CC-BY-SA-(3\.0|4\.0)|LGPL-(2\.1|3\.0)(-only|-or-later)?|BSD-(2|3)-Clause|Unlicense|0BSD|public domain)$/

export function licenseAllowed (license: string): boolean {
  return ALLOWED_LICENSES.test(license.trim())
}

/** Licenses whose text needn't ship with the file (no attribution or notice required). */
export const NO_TEXT_NEEDED = /^(CC0-1\.0|Unlicense|0BSD|public domain|MIT-0)$/

export interface LicenseRow { name: string, author: string, license: string, licenseFile?: string, source: string }

/** blueprints/library/LICENSES.md, from the library's own meta (so a hand-imported blueprint is listed like a fetched one). */
export function licensesMarkdown (rows: LicenseRow[]): string {
  const lines = ['# Blueprint library licenses', '',
    'Generated by `just blueprint-fetch` and `just blueprint-check --fix` from the `meta` of each blueprint here.',
    'Each blueprint is converted from the file at its source and stays under that file\'s license; the full',
    'texts are in `licenses/`. Contributing one: docs/guide/blueprints.md#contributing-a-blueprint.', '',
    '| blueprint | author | license | license text | source |', '|---|---|---|---|---|']
  const cell = (s: string) => s.replace(/\|/g, '\\|')
  for (const r of [...rows].sort((a, b) => a.name.localeCompare(b.name))) lines.push(`| ${r.name} | ${cell(r.author)} | ${cell(r.license)} | ${r.licenseFile ?? '-'} | ${r.source} |`)
  return lines.join('\n') + '\n'
}

/** The license rows of every blueprint in a folder (blueprints/library/ by default). */
export function licenseRows (dir = COMMUNITY_DIR): LicenseRow[] {
  const rows: LicenseRow[] = []
  const lib = loadLibrary([{ kind: 'shipped', dir }])
  for (const e of lib.entries) {
    const m = (lib.blueprints.get(e.name)?.meta ?? {}) as Record<string, unknown>
    rows.push({ name: e.name, author: e.author ?? '?', license: e.license ?? '?', ...(typeof m.license_file === 'string' ? { licenseFile: m.license_file } : {}), source: e.source ?? '?' })
  }
  return rows
}

/** Rewrites LICENSES.md in a library folder from its blueprints' meta. */
export function writeLicensesIndex (dir = COMMUNITY_DIR): string {
  const path = join(dir, 'LICENSES.md')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path, licensesMarkdown(licenseRows(dir)))
  return path
}
