// Where a big build may go: the pure part of scouting. Ring points around a start, the places to
// keep away from (world spawn, named places, other bots' homes, read from their stores), and the
// verdict on one sampled site (biome, flatness, water, trees, player-made blocks, protection,
// players near). palace.ts walks or flies to the points and samples the ground; nothing here
// touches the game. Unit tests: test/palace-site-plan.test.ts.
import { toggleSettings } from '../core/toggles.ts'

export interface XZ { x: number, z: number }
export interface Avoid extends XZ { name: string, radius: number }

export interface SiteRules {
  /** Side of the square the build needs, including a margin. */
  size: number
  /** Biome names (minecraft: prefix optional) a site may be in; most samples must be. */
  biomes: string[]
  /** Share of samples that must be in those biomes. */
  biomeShare: number
  /** Highest minus lowest ground in the square. */
  maxSpread: number
  /** Most ground below the median the footing may fill (deeper dips fail). */
  maxDip: number
  /** Share of water or ice samples allowed. */
  maxWater: number
  /** Logs allowed in the square (trees to clear). */
  maxLogs: number
  avoid: Avoid[]
  /** No other player within this many blocks of the centre. */
  playerRadius: number
}

export const SNOWY_BIOMES = ['snowy_plains', 'snowy_taiga', 'snowy_slopes', 'grove', 'ice_spikes', 'snowy_beach', 'frozen_river']

export const SITE_DEFAULTS: SiteRules = {
  size: 71,
  biomes: SNOWY_BIOMES,
  biomeShare: 0.8,
  maxSpread: 6,
  maxDip: 3,
  maxWater: 0.03,
  maxLogs: 8,
  avoid: [],
  playerRadius: 96
}

/**
 * Points on square rings around a start, nearest ring first, `step` apart (one point per step of
 * each ring's side), clockwise from north. Points in an avoided area are left out. Pure.
 */
export function ringPoints (start: XZ, step: number, rings: number, avoid: readonly Avoid[] = [], margin = 0): XZ[] {
  const out: XZ[] = []
  const s = Math.max(8, Math.round(step))
  for (let k = 0; k <= rings; k++) {
    const pts: XZ[] = []
    if (k === 0) pts.push({ x: start.x, z: start.z })
    else {
      for (let i = -k; i < k; i++) pts.push({ x: start.x + i * s, z: start.z - k * s }) // north side, west to east
      for (let i = -k; i < k; i++) pts.push({ x: start.x + k * s, z: start.z + i * s }) // east side
      for (let i = k; i > -k; i--) pts.push({ x: start.x + i * s, z: start.z + k * s }) // south side
      for (let i = k; i > -k; i--) pts.push({ x: start.x - k * s, z: start.z + i * s }) // west side
    }
    for (const p of pts) if (!avoidedBy(p, avoid, margin)) out.push({ x: Math.round(p.x), z: Math.round(p.z) })
  }
  return out
}

/** The avoided area a point (or a square of half side `margin` around it) reaches into. Pure. */
export function avoidedBy (p: XZ, avoid: readonly Avoid[], margin = 0): Avoid | null {
  return avoid.find(a => Math.hypot(p.x - a.x, p.z - a.z) < a.radius + margin * Math.SQRT2) ?? null
}

/**
 * Places to avoid from another bot's store.json (its `home` and saved `places`): its base area.
 * Malformed data gives nothing. Pure.
 */
export function avoidFromStore (store: unknown, name: string, radius: number): Avoid[] {
  if (!store || typeof store !== 'object') return []
  const s = store as Record<string, unknown>
  const out: Avoid[] = []
  const add = (label: string, v: unknown) => {
    const p = v as { x?: unknown, z?: unknown } | null
    if (p && typeof p.x === 'number' && typeof p.z === 'number' && Number.isFinite(p.x) && Number.isFinite(p.z)) out.push({ name: label, x: Math.round(p.x), z: Math.round(p.z), radius })
  }
  add(`${name} home`, s.home)
  const places = s.places
  if (places && typeof places === 'object') for (const [k, v] of Object.entries(places as Record<string, unknown>)) add(`${name} ${k}`, v)
  return out
}

/** One sampled column of a candidate site. */
export interface Sample {
  x: number
  z: number
  /** Top solid ground (y), null when not loaded. */
  y: number | null
  /** The top block's name. */
  top: string
  biome: string | null
}

export interface SiteFacts {
  center: XZ
  samples: Sample[]
  /** Logs and player-made blocks counted in the square. */
  logs: number
  built: number
  /** A sample point is in a protected area or a claim. */
  protected: boolean
  /** Other players (not the owner's own bots) within playerRadius. */
  players: number
}

export interface SiteVerdict {
  ok: boolean
  score: number
  why: string
  /** Median ground (the layer the build's footing tops out at), and the deepest dip below it. */
  ground: number | null
  dip: number
  spread: number
  biome: string | null
}

const bare = (b: string | null) => (b ?? '').replace(/^minecraft:/, '')
const WATER = /^(water|ice|packed_ice|blue_ice|frosted_ice|lava|bubble_column|seagrass|kelp)/

/**
 * Judges a sampled site against the rules: unknown or unloaded samples, other biomes, a spread
 * or dips the footing can't take, water, trees, player-made blocks, protection, players. A
 * better site scores lower (flatter, fewer trees, nearer the start). Pure.
 */
export function judgeSite (f: SiteFacts, r: SiteRules, start?: XZ): SiteVerdict {
  const known = f.samples.filter(s => s.y !== null) as (Sample & { y: number })[]
  const no: string[] = []
  const base = { ground: null as number | null, dip: 0, spread: 0, biome: null as string | null }
  if (!f.samples.length || known.length < f.samples.length * 0.9) return { ok: false, score: Infinity, why: 'not loaded', ...base }
  const ys = known.map(s => s.y).sort((a, b) => a - b)
  const ground = ys[Math.floor(ys.length / 2)]!
  const spread = ys[ys.length - 1]! - ys[0]!
  const dip = ground - ys[0]!
  const biomes = new Map<string, number>()
  for (const s of known) biomes.set(bare(s.biome), (biomes.get(bare(s.biome)) ?? 0) + 1)
  const main = [...biomes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  const allowed = new Set(r.biomes.map(bare))
  const inBiome = known.filter(s => allowed.has(bare(s.biome))).length / known.length
  const water = known.filter(s => WATER.test(s.top)).length / known.length
  const avoid = avoidedBy(f.center, r.avoid, r.size / 2)
  if (avoid) no.push(`too close to ${avoid.name}`)
  if (inBiome < r.biomeShare) no.push(`not snowy enough (${Math.round(inBiome * 100)}% ${[...allowed].slice(0, 2).join('/')}${main ? `, mostly ${main}` : ''})`)
  if (spread > r.maxSpread) no.push(`not flat (${spread} blocks up and down)`)
  if (dip > r.maxDip) no.push(`a dip ${dip} deep`)
  if (water > r.maxWater) no.push(`water or ice (${Math.round(water * 100)}%)`)
  if (f.logs > r.maxLogs) no.push(`${f.logs} logs (trees)`)
  if (f.built > 0) no.push(`${f.built} player-made blocks`)
  if (f.protected) no.push('protected or claimed')
  if (f.players > 0) no.push(`${f.players} player${f.players === 1 ? '' : 's'} nearby`)
  const far = start ? Math.hypot(f.center.x - start.x, f.center.z - start.z) : 0
  const score = spread * 10 + dip * 5 + f.logs * 3 + water * 100 + (1 - inBiome) * 50 + far / 50
  const facts = `${main?.replace(/_/g, ' ') ?? 'unknown biome'}, ground ${ground}, ${spread} up and down, ${f.logs} logs`
  return { ok: !no.length, score, why: no.length ? `${facts}: ${no.join(', ')}` : facts, ground, dip, spread, biome: main }
}

/** Sample points of a square of side `size` around a centre, every `step` blocks (edges included). Pure. */
export function samplePoints (center: XZ, size: number, step = 3): XZ[] {
  const half = Math.floor(size / 2)
  const out: XZ[] = []
  for (let dz = -half; dz <= half; dz += step) for (let dx = -half; dx <= half; dx += step) out.push({ x: center.x + dx, z: center.z + dz })
  if ((2 * half) % step) for (let d = -half; d <= half; d += step) { out.push({ x: center.x + half, z: center.z + d }); out.push({ x: center.x + d, z: center.z + half }) }
  return out
}

/** The site rules from settings.palace (defaults filled in, avoid points merged). Pure. */
export function siteRules (o: Partial<SiteRules> & { avoid?: Avoid[] } = {}): SiteRules {
  return { ...SITE_DEFAULTS, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)), avoid: o.avoid ?? [] } as SiteRules
}

// ------------------------------------------------------------------ settings

/** settings.palace (types, ranges and descriptions in the palace.* toggles, core/toggles.ts). */
export interface PalaceSettings {
  scale: number
  ringStep: number
  rings: number
  spawn: { x: number, z: number, radius?: number, name?: string }
  avoid: { x: number, z: number, radius?: number, name?: string }[]
  avoidStores: { name: string, file: string, radius: number }[]
  biomes: string[]
  maxSpread: number
  maxLogs: number
  playerRadius: number
  reportEveryPct: number
  reportMinMinutes: number
  sectionBlocks: number
}

export const PALACE_SETTINGS: PalaceSettings = {
  scale: 1,
  ringStep: 96,
  rings: 8,
  spawn: { x: 545, z: 45, radius: 300, name: 'world spawn' },
  avoid: [],
  avoidStores: [],
  biomes: SNOWY_BIOMES,
  maxSpread: 6,
  maxLogs: 8,
  playerRadius: 96,
  reportEveryPct: 10,
  reportMinMinutes: 10,
  sectionBlocks: 1400
}

/** settings.palace with per-key fallback to the defaults. Pure. */
export function palaceSettings (raw: unknown): PalaceSettings {
  return toggleSettings('palace', raw, PALACE_SETTINGS)
}

/** Every place to keep away from: spawn, the avoid list, other bots' stores (already read). Pure. */
export function avoidList (s: Pick<PalaceSettings, 'spawn' | 'avoid'>, fromStores: Avoid[] = []): Avoid[] {
  const pt = (a: { x: number, z: number, radius?: number, name?: string }, name: string, radius: number): Avoid => ({ name: a.name ?? name, x: a.x, z: a.z, radius: a.radius ?? radius })
  return [pt(s.spawn, 'world spawn', 300), ...s.avoid.map((a, i) => pt(a, `avoid ${i + 1}`, 200)), ...fromStores]
}

/**
 * An owner's answer to a proposed site, from the line without the bot's name: "yes", "ok, build
 * it", "no, next", "another one", "stop". Null when the line is something else. Pure.
 */
export function parseSiteAnswer (body: string): 'yes' | 'no' | 'stop' | null {
  const t = body.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!t || t.split(' ').length > 6) return null
  if (/^(stop|cancel|forget it|never mind|nevermind|abort)( scouting| it| the palace)?$/.test(t)) return 'stop'
  if (/^(no|nope|nah|not there|not this one)\b|^(next|another|another one|somewhere else|try another|skip)( one| spot| site)?$/.test(t)) return 'no'
  if (/^(yes|yep|yeah|yup|ok|okay|sure|go|go ahead|do it|build( it| there| here)?|approved?|looks good)\b/.test(t) && !/\b(not|no|don't|dont)\b/.test(t)) return 'yes'
  return null
}
