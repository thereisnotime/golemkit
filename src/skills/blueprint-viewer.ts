// The blueprint viewer: a small read-only HTTP server that lets a browser on the LAN browse the
// blueprint library and look at each blueprint in 3D (`just blueprint-viewer`, or
// `node src/cli.ts blueprints serve`). It serves the files in viewer/ (a fixed list, nothing else)
// and a JSON API; no endpoint writes anything.
//
//   GET /                         viewer/index.html (and /app.js, /style.css)
//   GET /api/blueprints           the index: every library entry plus the generated designs
//   GET /api/blueprints/:name     one blueprint: size, palette with colours, cells, meta (?facing=)
//   GET /api/generated/:name      a generated design made on the fly from knobs (?scale=0.5&facing=)
//
// Index entries never carry file paths. Generated designs come from registerGenerated; the ice
// palace is registered here (in the viewer process only) when nothing else registered it, so the
// viewer can show it without bots offering it. docs/guide/blueprints.md#viewing-the-library
// reload-ok-file: the viewer runs in its own process (cli `blueprints serve`), never in a bot, and owns the server it listens on
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FACINGS, resolveRoles, rotate, type Blueprint, type Facing } from './blueprint.ts'
import {
  loadLibrary, libraryDirs, generatedDesigns, registerGenerated, runGenerated, indexEntry, knobValues, categoriesOf, checkName,
  type IndexEntry, type GeneratedInfo, type KnobValues, type Knob, type LibraryDir, type Generator
} from './blueprint-library.ts'
import { designIcePalace, palaceBlueprint } from './icePalacePlan.ts'
import { generationCache, holdCaches } from './generationCache.ts'

export const VIEWER_DIR = fileURLToPath(new URL('../../viewer/', import.meta.url))

// ------------------------------------------------------------------ colours

/** How a block is drawn: colour, opacity (glass, ice), glow (lights) and a rough shape. */
export interface BlockLook {
  color: string
  opacity: number
  emissive?: boolean
  /** full cube, half slab, thin plate (carpet, pressure plate), post (fence, wall, pane), small (torch, lantern). */
  shape: 'full' | 'slab' | 'thin' | 'post' | 'small'
  /** False when no rule matched and the colour is a guess from the name. */
  known: boolean
}

const DYES: Record<string, string> = {
  white: '#e9ecec', orange: '#f07613', magenta: '#bd44b3', light_blue: '#3aafd9', yellow: '#f8c527', lime: '#70b919',
  pink: '#ed8dac', gray: '#3e4447', light_gray: '#8e8e86', cyan: '#158991', purple: '#792aac', blue: '#35399d',
  brown: '#724728', green: '#546d1b', red: '#a12722', black: '#141519'
}

/** Planks colour and bark colour per wood. */
const WOOD: Record<string, [string, string]> = {
  oak: ['#b8945f', '#6b5333'], spruce: ['#7a5a34', '#3b2a17'], birch: ['#d7c185', '#e3ddd2'], jungle: ['#b88764', '#56471d'],
  acacia: ['#ba6337', '#68625a'], dark_oak: ['#4f3218', '#3c2f1d'], mangrove: ['#773636', '#544229'], cherry: ['#e4b4a5', '#3a1f27'],
  pale_oak: ['#e6dcd4', '#6e6560'], bamboo: ['#c9b45a', '#7d8c2c'], crimson: ['#6a344b', '#5c1d1e'], warped: ['#2b6963', '#3a3a4d']
}

/** Base materials after the shape suffix (_stairs, _slab, ...) and prefixes (polished_, smooth_...) are taken off. */
const BASE: Record<string, string> = {
  stone: '#7d7d7d', cobblestone: '#7a7a7a', mossy_cobblestone: '#6e7a5e', stone_brick: '#7a7a7a', mossy_stone_brick: '#6f7863',
  andesite: '#888888', diorite: '#bcbcbc', granite: '#9a6b58', deepslate: '#4d4d50', cobbled_deepslate: '#505053', deepslate_brick: '#464648', deepslate_tile: '#36363a',
  tuff: '#6c6d66', tuff_brick: '#62655c', calcite: '#dfe0dc', blackstone: '#2c272c', blackstone_brick: '#302a30', basalt: '#575757',
  sandstone: '#d8cb9b', red_sandstone: '#b5621f', quartz: '#ece6df', quartz_block: '#ece6df', quartz_pillar: '#e8e2d9', quartz_brick: '#e9e3da',
  prismarine: '#63a89a', prismarine_brick: '#63ab9e', dark_prismarine: '#345c4c', nether_brick: '#2c1519', red_nether_brick: '#460709',
  end_stone: '#dbde9e', end_stone_brick: '#dbe0a2', obsidian: '#0f0b19', crying_obsidian: '#200a3c', brick: '#966253', mud_brick: '#89684f', netherrack: '#6e3534',
  dirt: '#866043', coarse_dirt: '#77553b', grass_block: '#5f9f35', podzol: '#5b3d1c', mud: '#3c3a3d', clay: '#a0a6b3', gravel: '#837f7e', sand: '#dbcfa3', red_sand: '#be6621',
  snow: '#f4fbfb', snow_block: '#f4fbfb', packed_ice: '#8db4fa', blue_ice: '#74a8fd', terracotta: '#985e43',
  iron_bar: '#8a8c8b', iron_block: '#dcdcdc', iron: '#c8c8c8', gold_block: '#f6d03d', lapis_block: '#1e438c', diamond_block: '#62ede4', emerald_block: '#2acb57',
  diamond_ore: '#7d8e8d', coal_block: '#101010', redstone_block: '#a61a0c', magma_block: '#8e3f1f', hay_block: '#a68b0c', nether_wart_block: '#730302',
  copper: '#c06c50', exposed_copper: '#a17e68', weathered_copper: '#6c9a73', oxidized_copper: '#52a283',
  bamboo_mosaic: '#c9b45a', petrified_oak: '#b8945f', scaffolding: '#aa8448', ladder: '#9c7a46', chain: '#3b4048', bell: '#f2c94c',
  anvil: '#444444', chipped_anvil: '#444444', damaged_anvil: '#444444', chest: '#a26e2e', trapped_chest: '#a26e2e', barrel: '#8c6a3c',
  bookshelf: '#75603d', chiseled_bookshelf: '#7d6440', crafting_table: '#8a5f36', furnace: '#6e6e6e', blast_furnace: '#5e5e62', smoker: '#6b5a48',
  brewing_stand: '#7a6c5a', cauldron: '#4a4a4a', water_cauldron: '#3f5f9e', lava_cauldron: '#a04d1e', composter: '#7a5530', lectern: '#a5814c',
  loom: '#c3a37a', grindstone: '#8c8c8c', smithing_table: '#3a3a48', stonecutter: '#7b7b7b', cartography_table: '#6f5440', fletching_table: '#c9b47c',
  hopper: '#4a4a4a', observer: '#5f5f5f', dispenser: '#6e6e6e', dropper: '#6e6e6e', piston: '#9d8a5e', beehive: '#c79a51', bee_nest: '#c9a24b',
  flower_pot: '#7c4535', decorated_pot: '#8c4f3a', lever: '#6e6e6e', tripwire: '#d8d8d8', tripwire_hook: '#8c8c8c', redstone_wire: '#b01010',
  fire_coral: '#a62c2b', horn_coral: '#d8c840', tube_coral: '#3157cf', brain_coral: '#cf5b9f', bubble_coral: '#a118a0',
  big_dripleaf_stem: '#5b8a2c', sponge: '#c3c04a', wet_sponge: '#aba84a', creeper_head: '#5cb04a', skeleton_skull: '#c8c8c8', player_head: '#6b4a32',
  candle: '#e5d8a8', glowstone: '#f9d49c', shroomlight: '#f19646', jack_o_lantern: '#e3901d', pumpkin: '#c6761c', melon: '#7e9c22',
  honey_block: '#f9bc3a', slime_block: '#6fc05b', target: '#e3cfc0', note_block: '#583a28', jukebox: '#583a28', tnt: '#c1352a'
}

/** Translucent blocks: base name to opacity. */
const TRANSLUCENT: Record<string, number> = {
  glass: 0.3, ice: 0.65, honey_block: 0.8, slime_block: 0.75, water: 0.5, iron_bar: 0.9, scaffolding: 0.9
}
const GLASS = '#c8e6f0'
const ICE = '#91b7fd'
/** Blocks that give light: drawn glowing. */
const LIGHT = /(^|_)(torch|lantern|campfire|froglight|glowstone|shroomlight|jack_o_lantern|sea_lantern|end_rod|candle|redstone_lamp|beacon|lava)/

/** Shape suffixes, longest first; what is left is the material. */
const SUFFIXES = ['_wall_hanging_sign', '_hanging_sign', '_wall_sign', '_sign', '_wall_banner', '_banner', '_fence_gate', '_fence', '_pressure_plate',
  '_trapdoor', '_door', '_button', '_stairs', '_slab', '_wall', '_pane', '_carpet', '_bed', '_candle', '_grate', '_tile', '_tiles', '_bricks']
const PREFIXES = ['waxed_', 'infested_', 'polished_', 'smooth_', 'cut_', 'chiseled_', 'cracked_', 'stripped_']

function shapeOf (n: string): BlockLook['shape'] {
  if (/_slab$/.test(n)) return 'slab'
  if (/_carpet$|_pressure_plate$|^redstone_wire$|^tripwire$|rail$|^snow$|_trapdoor$/.test(n)) return 'thin'
  if (/_fence$|_fence_gate$|_wall$|_pane$|^iron_bars$|^chain$|_banner$|_sign$|^ladder$/.test(n)) return 'post'
  if (/torch$|lantern$|_button$|^lever$|^tripwire_hook$|^flower_pot$|candle$|_head$|_skull$|^bell$|_coral$|_coral_fan$|^end_rod$/.test(n) && n !== 'sea_lantern' && n !== 'jack_o_lantern') return 'small'
  return 'full'
}

function hashColor (n: string): string {
  let h = 0
  for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const v = 0x60 + (h % 0x50)
  const tint = (h >> 8) % 0x30
  return `#${[v + tint, v, v - tint / 2].map(c => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('')}`
}

const mix = (a: string, b: string, t: number) => `#${[1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('')}`

function baseColor (n: string): { color: string, opacity?: number } | null {
  if (TRANSLUCENT[n] !== undefined) return { color: n === 'ice' ? ICE : n === 'glass' ? GLASS : BASE[n] ?? GLASS, opacity: TRANSLUCENT[n] }
  if (BASE[n]) return { color: BASE[n]! }
  if (n.endsWith('s') && BASE[n.slice(0, -1)]) return { color: BASE[n.slice(0, -1)]! }
  if (BASE[`${n}s`]) return { color: BASE[`${n}s`]! }
  return null
}

/** Colour, opacity and shape for a block name (namespaced or not, with or without a [state]). Pure. */
export function blockLook (block: string): BlockLook {
  const n = block.replace(/^[a-z0-9_.-]+:/, '').replace(/\[.*$/, '')
  const shape = shapeOf(n)
  const look = (color: string, opacity = 1, known = true): BlockLook => {
    const out: BlockLook = { color, opacity, shape, known }
    if (LIGHT.test(n)) out.emissive = true
    return out
  }
  if (n === 'air' || n === 'cave_air' || n === 'void_air') return { color: '#000000', opacity: 0, shape: 'full', known: true }
  if (n === 'sea_lantern') return look('#acc8be')
  if (/froglight$/.test(n)) return look(n.startsWith('pearlescent') ? '#f0dcda' : n.startsWith('verdant') ? '#d6ebc6' : '#f7e9a7')
  if (/^(soul_)?(wall_)?torch$|^redstone_(wall_)?torch$/.test(n)) return look(n.startsWith('soul') ? '#6fe0e6' : n.startsWith('redstone') ? '#ff3a1a' : '#ffd36b')
  if (/^(soul_)?lantern$/.test(n)) return look(n.startsWith('soul') ? '#4fb6c0' : '#e9a84b')
  if (/^(soul_)?campfire$/.test(n)) return look('#8a6232')
  // dyed blocks
  const dye = Object.keys(DYES).sort((a, b) => b.length - a.length).find(d => n.startsWith(`${d}_`))
  if (dye) {
    const rest = n.slice(dye.length + 1)
    const c = DYES[dye]!
    if (/^stained_glass(_pane)?$/.test(rest)) return look(c, 0.45)
    if (rest === 'terracotta') return look(mix(c, '#985e43', 0.55))
    if (rest === 'glazed_terracotta') return look(mix(c, '#ffffff', 0.2))
    if (rest === 'concrete_powder') return look(mix(c, '#ffffff', 0.15))
    if (/^(wool|carpet|bed|banner|wall_banner|candle|concrete|shulker_box)$/.test(rest)) return look(c)
  }
  // wood
  const woodMatch = /^(stripped_)?(oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|pale_oak|bamboo|crimson|warped)_(.+)$/.exec(n)
  if (woodMatch && !/^(dark_prismarine)/.test(n)) {
    const [planks, bark] = WOOD[woodMatch[2]!]!
    const kind = woodMatch[3]!
    if (/^(log|wood|stem|hyphae|block)$/.test(kind)) return look(woodMatch[1] ? mix(planks, '#000000', 0.08) : bark)
    if (kind === 'leaves') return look('#3f7a2a', 0.9)
    return look(planks)
  }
  if (/glass(_pane)?$/.test(n) || n === 'tinted_glass') return look(n === 'tinted_glass' ? '#2c2731' : GLASS, n === 'tinted_glass' ? 0.7 : 0.3)
  if (/^dead_.*coral/.test(n)) return look('#847c78')
  if (/_wall_torch$/.test(n)) return look('#ffd36b')
  // take shape suffixes and decorative prefixes off until a material matches
  const tries = new Set<string>([n])
  let cur = n
  for (let changed = true; changed;) {
    changed = false
    for (const s of SUFFIXES) if (cur.endsWith(s) && cur.length > s.length) { cur = cur.slice(0, -s.length); tries.add(cur); changed = true; break }
  }
  for (const t of [...tries]) {
    let p = t
    for (let changed = true; changed;) {
      changed = false
      for (const pre of PREFIXES) if (p.startsWith(pre)) { p = p.slice(pre.length); tries.add(p); changed = true }
    }
    // the same words in the middle too (waxed_exposed_chiseled_copper)
    tries.add(PREFIXES.reduce((acc, pre) => acc.split(pre).join(''), t))
  }
  for (const t of tries) {
    const b = baseColor(t)
    if (b) return look(b.color, b.opacity ?? 1)
  }
  return look(hashColor(n), 1, false)
}

// ------------------------------------------------------------------ the API

export interface ViewerOptions {
  /** A bot whose learned library (data/bots/<bot>/blueprints/) is listed too. */
  bot?: string
  /** Extra read-only blueprint folders (the user library). */
  dirs?: string[]
  /** The folder the bot data lives in (default data/bots). */
  botsDir?: string
}

export interface ApiResponse { status: number, type: string, body: string | Buffer, headers?: Record<string, string> }

const BOT_NAME = /^[A-Za-z0-9_]{1,32}$/
/** The viewer files, by URL path: nothing outside this list is ever served. */
export const STATIC_FILES: Record<string, { file: string, type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' }
}

/** The ice palace as a generated design with its scale and ice-window knobs (registered in the viewer process only). */
export const ICE_PALACE_INFO: GeneratedInfo = {
  description: 'a fairy-tale ice palace: terrace, translucent walls, corner towers with spires, a frozen courtyard and a tiered keep',
  tags: ['castle', 'palace', 'ice'],
  settings: 'icePalace',
  knobs: {
    scale: { description: 'every size and height, from the 61x61 default', default: 1, min: 0.35, max: 1.5 },
    useIce: { description: 'plain ice in tower windows where no light can melt it', default: true, values: [true, false] }
  },
  source: 'src/skills/icePalacePlan.ts'
}

// emptied when this code generation goes (generationCache.ts)
const icePalaceCache = generationCache<string, Blueprint>(6)
const icePalace: Generator = (agent, knobs) => {
  holdCaches(agent)
  const key = `${knobs.scale}|${knobs.useIce}`
  let bp = icePalaceCache.get(key)
  if (!bp) {
    bp = palaceBlueprint(designIcePalace({ scale: Number(knobs.scale), useIce: knobs.useIce !== false && knobs.useIce !== 'false' }))
    icePalaceCache.set(key, bp)
  }
  return bp
}

/** Registers the generated designs the viewer shows that a bot process may not have loaded. Call once per viewer process. */
export async function registerViewerDesigns (): Promise<void> {
  if (!generatedDesigns().some(g => g.name === 'ice_palace')) registerGenerated('ice_palace', icePalace, ICE_PALACE_INFO)
  // generators that live in their own module register at load; a missing one is fine
  for (const mod of ['./fortressDesign.ts', './stockFortress.ts', './colosseum.ts', './brasiliaCathedral.ts', './cologneCathedral.ts', './rollercoaster.ts']) {
    try { await import(mod) } catch {}
  }
}

/** Knob values from a query string, checked against the knobs (unknown keys ignored, numbers clamped, lists enforced). */
export function parseKnobs (knobs: Record<string, Knob>, query: URLSearchParams): { values: KnobValues, problems: string[] } {
  const values: KnobValues = {}
  const problems: string[] = []
  for (const [k, knob] of Object.entries(knobs)) {
    const raw = query.get(k)
    if (raw === null || raw === '') continue
    let v: string | number | boolean
    if (typeof knob.default === 'number') {
      const n = Number(raw)
      if (!Number.isFinite(n)) { problems.push(`${k}: not a number`); continue }
      v = Math.min(knob.max ?? Infinity, Math.max(knob.min ?? -Infinity, n))
    } else if (typeof knob.default === 'boolean') {
      if (!/^(true|false|1|0|yes|no|on|off)$/.test(raw)) { problems.push(`${k}: true or false`); continue }
      v = /^(true|1|yes|on)$/.test(raw)
    } else {
      v = raw.slice(0, 64)
    }
    if (knob.values && !knob.values.some(x => String(x) === String(v))) { problems.push(`${k}: one of ${knob.values.join(', ')}`); continue }
    values[k] = v
  }
  return { values, problems }
}

/** An index entry without the file path (the API never says where files live). */
function publicEntry (e: IndexEntry): Omit<IndexEntry, 'file'> & { link?: string } {
  const { file: _file, ...rest } = e
  const out: Omit<IndexEntry, 'file'> & { link?: string } = rest
  if (rest.source && /^https:\/\//.test(rest.source)) out.link = rest.source
  return out
}

/** One drawn kind of cell: a block with its state, how it looks and how many cells use it. */
export interface PaletteEntry extends BlockLook { block: string, state?: Record<string, string>, count: number, role: string, passive?: boolean }

/** The blueprint as the viewer draws it: palette (block, state, colour, count) and cells as flat [x, y, z, palette index] numbers. */
export function viewModel (bp: Blueprint, facing?: Facing): Record<string, unknown> {
  const turned = facing && facing !== bp.facing ? rotate(bp, facing) : bp
  const roles = resolveRoles(turned, {})
  const palette: PaletteEntry[] = []
  const keys = new Map<string, number>()
  const cells: number[] = []
  let air = 0
  for (const c of turned.cells) {
    if (c.role === 'air') { air++; continue }
    const block = c.role.startsWith('block:') ? c.role.slice(6) : roles[c.role]?.item ?? c.role
    const state = c.state && Object.keys(c.state).length ? c.state : undefined
    const key = `${block}${state ? JSON.stringify(state) : ''}${c.passive ? '+' : ''}`
    let i = keys.get(key)
    if (i === undefined) {
      i = palette.length
      keys.set(key, i)
      const entry: PaletteEntry = { block, count: 0, role: c.role, ...blockLook(block) }
      if (state) entry.state = state
      if (c.passive) entry.passive = true
      palette.push(entry)
    }
    palette[i]!.count++
    cells.push(c.x, c.y, c.z, i)
  }
  const materials: Record<string, number> = {}
  for (const p of palette) if (!p.passive) materials[p.block] = (materials[p.block] ?? 0) + p.count
  return {
    name: turned.name,
    description: turned.description,
    facing: turned.facing,
    originalFacing: bp.facing,
    size: [turned.width, turned.depth, turned.height],
    blocks: cells.length / 4,
    air,
    materials: Object.fromEntries(Object.entries(materials).sort((a, b) => b[1] - a[1])),
    palette,
    cells,
    meta: turned.meta ?? {}
  }
}

const json = (status: number, body: unknown): ApiResponse => ({ status, type: 'application/json; charset=utf-8', body: JSON.stringify(body), headers: { 'cache-control': 'no-store' } })
const notFound = (what = 'not found') => json(404, { error: what })

/**
 * The viewer's request handler, without the HTTP plumbing (tests call it directly). GET and HEAD
 * only; paths outside the API and the fixed viewer files are 404.
 */
export function viewerHandler (opts: ViewerOptions = {}): (method: string, rawUrl: string) => ApiResponse {
  if (opts.bot !== undefined && !BOT_NAME.test(opts.bot)) throw new Error(`bad bot name "${opts.bot}"`)
  const dirs = (): LibraryDir[] => {
    const out = libraryDirs()
    for (const d of opts.dirs ?? []) out.push({ kind: 'user', dir: resolve(d) })
    if (opts.bot) out.push({ kind: 'learned', dir: join(resolve(opts.botsDir ?? join('data', 'bots')), opts.bot, 'blueprints') })
    return out
  }
  const agent = (settings: Record<string, unknown> = {}) => ({ settings, dataDir: opts.bot ? join(resolve(opts.botsDir ?? join('data', 'bots')), opts.bot) : resolve('data', 'viewer-none') })
  const generated = new Map<string, Blueprint>()

  function makeGenerated (name: string, overrides: KnobValues): { bp: Blueprint, info: GeneratedInfo, knobs: KnobValues } | { error: string } {
    const g = generatedDesigns().find(x => x.name === name)
    if (!g) return { error: 'no such generated design' }
    const knobs = knobValues(g.info, undefined, overrides)
    const key = `${name}:${JSON.stringify(knobs)}`
    let bp = generated.get(key)
    if (!bp) {
      // the knobs reach the generator directly and through settings.<settings>, as for a bot
      const settings = g.info.settings ? { [g.info.settings]: knobs } : {}
      const fresh = runGenerated(name, agent(settings), knobs)
      if (!fresh) return { error: `${name} has nothing to show right now` }
      bp = fresh
      if (generated.size >= 8) generated.delete(generated.keys().next().value!)
      generated.set(key, bp)
    }
    return { bp, info: g.info, knobs }
  }

  return (method, rawUrl) => {
    if (method !== 'GET' && method !== 'HEAD') return { ...json(405, { error: 'read only' }), headers: { allow: 'GET, HEAD' } }
    let url: URL
    try { url = new URL(rawUrl, 'http://viewer') } catch { return json(400, { error: 'bad url' }) }
    const path = url.pathname
    if (path.includes('\0') || path.includes('..') || path.includes('\\')) return notFound()
    const page = STATIC_FILES[path]
    if (page) {
      try { return { status: 200, type: page.type, body: readFileSync(join(VIEWER_DIR, page.file)), headers: { 'cache-control': 'no-cache' } } } catch { return notFound() }
    }
    if (path === '/api/blueprints' || path === '/api/blueprints/') {
      const lib = loadLibrary(dirs())
      const designs = generatedDesigns().map(({ name, info }) => {
        const out: Record<string, unknown> = { name, description: info.description ?? '', tags: [...new Set([...(info.tags ?? []), 'generated'])], categories: categoriesOf(info.tags ?? []), knobs: info.knobs ?? {}, source: info.source ?? 'generated' }
        if (info.settings) out.settings = info.settings
        return out
      })
      return json(200, { entries: lib.entries.map(publicEntry), generated: designs, bot: opts.bot ?? null, errors: lib.errors.length })
    }
    const m = /^\/api\/(blueprints|generated)\/([^/]+)$/.exec(path)
    if (!m) return notFound()
    let name: string
    try { name = decodeURIComponent(m[2]!) } catch { return notFound() }
    if (checkName(name)) return notFound('no such blueprint')
    const facingRaw = url.searchParams.get('facing')
    if (facingRaw && !FACINGS.includes(facingRaw as Facing)) return json(400, { error: `facing: one of ${FACINGS.join(', ')}` })
    const facing = (facingRaw || undefined) as Facing | undefined
    if (m[1] === 'blueprints') {
      const lib = loadLibrary(dirs())
      const bp = lib.blueprints.get(name)
      const entry = lib.entries.find(e => e.name === name)
      if (!bp || !entry) return notFound('no such blueprint')
      return json(200, { ...viewModel(bp, facing), entry: publicEntry(entry) })
    }
    const g = generatedDesigns().find(x => x.name === name)
    if (!g) return notFound('no such generated design')
    const { values, problems } = parseKnobs(g.info.knobs ?? {}, url.searchParams)
    if (problems.length) return json(400, { error: problems.join('; ') })
    try {
      const r = makeGenerated(name, values)
      if ('error' in r) return notFound(r.error)
      const entry = indexEntry(r.bp, 'shipped', `generated:${name}`)
      if (r.info.description) entry.description = r.info.description
      entry.generated = r.info
      return json(200, { ...viewModel(r.bp, facing), entry: publicEntry(entry), knobs: r.knobs })
    } catch (e) {
      return json(500, { error: `generating ${name} failed: ${(e as Error).message}` })
    }
  }
}

// ------------------------------------------------------------------ the server

/** The URLs a browser can use: localhost, or every IPv4 address when bound to all interfaces. */
export function viewerUrls (host: string, port: number): string[] {
  if (host === '0.0.0.0' || host === '::') {
    const out = [`http://127.0.0.1:${port}/`]
    for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}/`)
    return out
  }
  return [`http://${host.includes(':') ? `[${host}]` : host}:${port}/`]
}

/** Starts the viewer on host:port (default 127.0.0.1:8787). Resolves once it listens. */
export async function serveViewer (o: ViewerOptions & { host?: string, port?: number } = {}): Promise<{ server: Server, urls: string[] }> {
  await registerViewerDesigns()
  const handle = viewerHandler(o)
  const host = o.host ?? '127.0.0.1'
  const port = o.port ?? 8787
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let r: ApiResponse
    try { r = handle(req.method ?? 'GET', req.url ?? '/') } catch (e) { r = json(500, { error: (e as Error).message }) }
    res.writeHead(r.status, {
      'content-type': r.type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      ...r.headers
    })
    res.end(req.method === 'HEAD' ? undefined : r.body)
  })
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(port, host, () => ok()) })
  return { server, urls: viewerUrls(host, port) }
}
