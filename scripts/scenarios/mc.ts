// Minecraft scenario data and pure setup helpers (docs/guide/scenarios.md). A generator turns a
// seed into a McScenario: the commands that build the terrain, where the bot starts and with what,
// what it is asked to do, and the goal. Nothing here talks to a server.
import type { Category, Rng, ScenarioSpec } from '../../src/core/scenarios/index.ts'
import { deriveSeed, seededRng } from '../../src/core/scenarios/index.ts'
import { TESTSERVER } from './config.ts'

export interface P3 { x: number, y: number, z: number }
export interface Box { x1: number, y1: number, z1: number, x2: number, y2: number, z2: number }

export interface McSetup {
  /** Centre of the scenario's cell; the ground is at y TESTSERVER.groundY. */
  origin: { x: number, z: number }
  /** Force-loaded while it runs, entities (mobs, items) killed in it before and after. */
  area: Box
  /** Terrain commands, run before the bot joins: put the ground back (resetGround), then build. */
  build: string[]
  bot: {
    pos: P3
    /** Item lines for /give: "stone_sword", "bread 8". */
    inventory: string[]
    /** Armour to put on (item_replace into armor.*). */
    armor?: Partial<Record<'head' | 'chest' | 'legs' | 'feet' | 'offhand', string>>
    /** Health to leave it at (1-20); full by default. */
    health?: number
    /** Food to leave it at (0-20); full by default. */
    food?: number
    /** Respawn point; the start by default. */
    spawnpoint?: P3
    /** Its remembered home (navigation's home); none by default. */
    home?: P3
    /** The home is far outside the area on purpose (home_far: thousands of blocks off); the run ends on its goal or the time limit long before it gets there. */
    homeOutside?: boolean
  }
  /** Time of day in ticks when the bot joins (1000 morning, 6000 noon, 13000 dusk, 18000 midnight). */
  time: number
  /**
   * Gamerules for this run only, set on the local test server after the time (doDaylightCycle
   * false: a night that never ends). Only the rules in SCENARIO_GAMERULES; put back when it stops.
   */
  gamerules?: Partial<Record<ScenarioGamerule, boolean>>
  /** Settings blocks merged over the bot's for this run (`{ safety: { frozenHoldMinutes: 1 } }`), so a cap fits the time limit. */
  settings?: Record<string, Record<string, unknown>>
  /** Run once the bot is in (mobs, ...). */
  afterSpawn: string[]
  /** What the bot is asked to do, as an owner would (an action with player priority); none = its own behaviours. */
  task?: { action: string, params: Record<string, unknown> }
  /**
   * Ground the bot must not dig in. 'told': in its protected-area memory from the start, digging
   * there is a violation. 'server': the world spawn is moved here so the server's spawn
   * protection really refuses digs and placements.
   */
  protectedZone?: { box: Box, mode: 'told' | 'server', spawnAt?: { x: number, z: number } }
  /**
   * Zones already in its protected-area memory when it joins (an old refusal it remembers), as
   * confirmed refusals; with world.spawnProtection that is how the spawn square gets inferred.
   */
  knownZones?: P3[]
  /**
   * The owner's side of a "help me" run: a message from the bot (whisper to the owner or chat)
   * matching `match` is an ask. `expect` true: it must ask within `withinS` seconds, at most
   * `maxAsks` times, and `afterS` seconds after the first ask `commands` run (the owner breaking
   * a block next to it); at most `maxActions` actions may start between the ask and the help (it
   * waits instead of retrying). `expect` false: any ask fails the run (it could get out alone).
   */
  help?: { match: string, expect: boolean, withinS?: number, maxAsks?: number, afterS?: number, commands?: string[], maxActions?: number }
  /** Entities tagged with this belong to the scenario (summoned mobs). */
  tag: string
  /** An action started more often than this fails the scenario at once (a loop): `{ flee: 3 }`. */
  maxActions?: Record<string, number>
  /** Burning or a feet or head cell in lava fails the scenario at once (lava_fight, lava_flee). */
  noFire?: boolean
}

/** Gamerules a scenario may change, with the test server's value to put back afterwards. */
export const SCENARIO_GAMERULES = { doDaylightCycle: true } as const
export type ScenarioGamerule = keyof typeof SCENARIO_GAMERULES

export type McGoal =
  | { type: 'reach', pos: P3, radius: number, maxDy?: number }
  | { type: 'items', all: string[][] }
  | { type: 'food', atLeast: number }
  | { type: 'tagGone', tag: string }
  | { type: 'bed', near: P3, radius: number }
  | { type: 'never' }
  /** Under a solid roof within 3 blocks, walled in at the feet and head, within `radius` of `near`. */
  | { type: 'sheltered', near: P3, radius: number }
  | { type: 'all', of: McGoal[] }
  /** The goal does not hold (say, no longer sheltered). */
  | { type: 'not', of: McGoal }
  | { type: 'any', of: McGoal[] }
  /** Running an action other than these (its work, not a safety action) for at least `minS` seconds. */
  | { type: 'acting', except: string[], minS: number }
  /** At least `dist` blocks (straight line) from `from`: out of the pocket it started in. */
  | { type: 'away', from: P3, dist: number }

export type McScenario = ScenarioSpec<McSetup, McGoal>

/** One generator: a seed in, a scenario out. */
export interface Generator {
  kind: string
  category: Category
  /** What the generator varies, for the docs and the listing. */
  description: string
  make (rng: Rng, origin: { x: number, z: number }, seed: number): Omit<McScenario, 'id' | 'category' | 'kind' | 'seed'>
}

export const G = TESTSERVER.groundY

// ------------------------------------------------------------------ commands

const MAX_FILL = 32768

/** /fill commands for a box, split into pieces the server accepts (32768 blocks each). */
export function fill (b: Box, block: string, mode = ''): string[] {
  const x1 = Math.min(b.x1, b.x2); const x2 = Math.max(b.x1, b.x2)
  const y1 = Math.min(b.y1, b.y2); const y2 = Math.max(b.y1, b.y2)
  const z1 = Math.min(b.z1, b.z2); const z2 = Math.max(b.z1, b.z2)
  const dx = x2 - x1 + 1; const dz = z2 - z1 + 1
  const layer = dx * dz
  const out: string[] = []
  const suffix = mode ? ` ${mode}` : ''
  if (layer <= MAX_FILL) {
    const per = Math.max(1, Math.floor(MAX_FILL / layer))
    for (let y = y1; y <= y2; y += per) out.push(`fill ${x1} ${y} ${z1} ${x2} ${Math.min(y2, y + per - 1)} ${z2} ${block}${suffix}`)
    return out
  }
  // a layer too big: strips along x
  const rows = Math.max(1, Math.floor(MAX_FILL / dz))
  for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x += rows) out.push(`fill ${x} ${y} ${z1} ${Math.min(x2, x + rows - 1)} ${y} ${z2} ${block}${suffix}`)
  return out
}

export const setblock = (p: P3, block: string): string => `setblock ${p.x} ${p.y} ${p.z} ${block}`

/** The flat world's ground under a box, put back: grass, three dirt, stone down to `depth` below the ground; air above up to `height`. */
export function resetGround (a: Box, depth = 24, height = 40): string[] {
  return [
    ...fill({ ...a, y1: G + 1, y2: G + height }, 'air'),
    ...fill({ ...a, y1: G - depth, y2: G - 4 }, 'stone'),
    ...fill({ ...a, y1: G - 3, y2: G - 1 }, 'dirt'),
    ...fill({ ...a, y1: G, y2: G }, 'grass_block')
  ]
}

/** A box around a centre. */
export const around = (c: { x: number, z: number }, r: number, y1 = G - 24, y2 = G + 40): Box => ({ x1: c.x - r, y1, z1: c.z - r, x2: c.x + r, y2, z2: c.z + r })

/** The chunk range of a box for /forceload. */
export const forceloadArgs = (a: Box): string => `${a.x1} ${a.z1} ${a.x2} ${a.z2}`

/** An entity selector for everything but players inside a box. */
export const inBox = (a: Box, extra = 'type=!player'): string =>
  `@e[${extra},x=${a.x1},y=${a.y1 - 8},z=${a.z1},dx=${a.x2 - a.x1},dy=${a.y2 - a.y1 + 16},dz=${a.z2 - a.z1}]`

/** /summon for a scenario mob: tagged, never despawning, optional armour (helmets keep zombies and skeletons from burning by day). */
export function summon (mob: string, p: P3, tag: string, opts: { helmet?: boolean, extraNbt?: string } = {}): string {
  const nbt = [`Tags:["${tag}"]`, 'PersistenceRequired:1b']
  if (opts.helmet) nbt.push('ArmorItems:[{},{},{},{id:"minecraft:leather_helmet",count:1}]')
  if (opts.extraNbt) nbt.push(opts.extraNbt)
  return `summon ${mob} ${p.x + 0.5} ${p.y} ${p.z + 0.5} {${nbt.join(',')}}`
}

// ------------------------------------------------------------------ trees

export const TREE_SPECIES = ['oak', 'birch', 'spruce', 'jungle', 'acacia', 'dark_oak'] as const
export type Species = typeof TREE_SPECIES[number]

/** A simple tree: a trunk and a leaf canopy (persistent leaves, so they don't decay mid-run). Returns the commands and the top. */
export function tree (base: P3, species: Species, height: number, canopy = 2): { cmds: string[], top: P3 } {
  const log = `${species}_log`
  const leaves = `${species}_leaves[persistent=true]`
  const topY = base.y + height - 1
  const cmds = [...fill({ x1: base.x - canopy, y1: topY - 1, z1: base.z - canopy, x2: base.x + canopy, y2: topY, z2: base.z + canopy }, leaves)]
  cmds.push(...fill({ x1: base.x - 1, y1: topY + 1, z1: base.z - 1, x2: base.x + 1, y2: topY + 1, z2: base.z + 1 }, leaves))
  cmds.push(...fill({ x1: base.x, y1: base.y, z1: base.z, x2: base.x, y2: topY, z2: base.z }, log))
  return { cmds, top: { x: base.x, y: topY + 2, z: base.z } }
}

// ------------------------------------------------------------------ scenarios

/** Where scenario `seed` is built: a cell 160 blocks wide, 1280+ blocks from the world spawn. */
export function cellOrigin (seed: number): { x: number, z: number } {
  const cx = 8 + (seed % 61)
  const cz = 8 + (Math.floor(seed / 61) % 61)
  const sx = (seed >>> 20) & 1 ? 1 : -1
  const sz = (seed >>> 21) & 1 ? 1 : -1
  return { x: sx * cx * 160, z: sz * cz * 160 }
}

/** A point `dist` blocks from `from` in a random horizontal direction (one of 8). */
export function offset (rng: Rng, from: { x: number, z: number }, dist: number): { x: number, z: number } {
  const dirs = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]] as const
  const [dx, dz] = rng.pick(dirs)
  const f = dx && dz ? Math.SQRT1_2 : 1
  return { x: Math.round(from.x + dx * dist * f), z: Math.round(from.z + dz * dist * f) }
}

export function buildScenario (gen: Generator, seed: number): McScenario {
  const origin = cellOrigin(seed)
  const rng = seededRng(seed)
  const s = gen.make(rng, origin, seed)
  return { ...s, id: `${gen.category}/${gen.kind}#${seed}`, category: gen.category, kind: gen.kind, seed }
}

/** The scenarios of a run: `runs` per category, cycling through the category's generators in a seeded order. */
export function planScenarios (gens: readonly Generator[], categories: readonly Category[], runs: number, master: number, only?: string): McScenario[] {
  const out: McScenario[] = []
  for (const c of categories) {
    const mine = gens.filter(g => g.category === c && (!only || g.kind === only))
    if (!mine.length) continue
    const order = seededRng(deriveSeed(master, c, -1)).shuffle(mine)
    for (let i = 0; i < runs; i++) out.push(buildScenario(order[i % order.length]!, deriveSeed(master, c, i)))
  }
  return out
}

/** A scenario by id (`movement/tree_top#12345`), to replay one. */
export function scenarioById (gens: readonly Generator[], id: string): McScenario | null {
  const m = /^(\w+)\/(\w+)#(\d+)$/.exec(id)
  if (!m) return null
  const g = gens.find(x => x.category === m[1] && x.kind === m[2])
  return g ? buildScenario(g, Number(m[3])) : null
}

// ------------------------------------------------------------------ goals

/** What a goal check can look at (the driver fills it from the bot and RCON). */
export interface GoalView {
  pos: P3
  /** Item names it holds. */
  items: string[]
  food: number
  /** A bed block within `radius` of `p`? */
  bedNear (p: P3, radius: number): boolean
  /** Living entities with this tag. */
  tagCount (tag: string): Promise<number>
  /** Closed in where it stands: a roof within 3 and no open side at the feet or head. */
  sheltered? (): boolean
  /** The action running now and for how long, seconds; null with none. */
  action? (): { name: string, forS: number } | null
}

export async function goalHolds (g: McGoal, v: GoalView): Promise<boolean> {
  switch (g.type) {
    case 'reach': {
      const d = Math.hypot(v.pos.x - (g.pos.x + 0.5), v.pos.z - (g.pos.z + 0.5))
      return d <= g.radius + 0.5 && (g.maxDy === undefined || Math.abs(v.pos.y - g.pos.y) <= g.maxDy)
    }
    case 'items': return g.all.every(alts => v.items.some(name => alts.some(re => new RegExp(re).test(name))))
    case 'food': return v.food >= g.atLeast
    case 'tagGone': return await v.tagCount(g.tag) === 0
    case 'bed': return v.items.some(n => /_bed$/.test(n)) || v.bedNear(g.near, g.radius)
    case 'never': return false
    case 'sheltered': return Math.hypot(v.pos.x - (g.near.x + 0.5), v.pos.z - (g.near.z + 0.5)) <= g.radius && !!v.sheltered?.()
    case 'not': return !await goalHolds(g.of, v)
    case 'all': { for (const x of g.of) if (!await goalHolds(x, v)) return false; return true }
    case 'any': { for (const x of g.of) if (await goalHolds(x, v)) return true; return false }
    case 'acting': { const a = v.action?.(); return !!a && !g.except.includes(a.name) && a.forS >= g.minS }
    case 'away': return Math.hypot(v.pos.x - (g.from.x + 0.5), v.pos.y - g.from.y, v.pos.z - (g.from.z + 0.5)) >= g.dist
  }
}

/** The first action over its limit (setup.maxActions), as a violation, else null. Pure. */
export function actionLimitBroken (counts: Record<string, number>, limits: Record<string, number> | undefined): string | null {
  for (const [name, max] of Object.entries(limits ?? {})) if ((counts[name] ?? 0) > max) return `${name} started ${counts[name]} times (at most ${max}): a loop`
  return null
}

/** Does a box hold this block position? */
export const boxHas = (b: Box, p: P3): boolean =>
  p.x >= Math.min(b.x1, b.x2) && p.x <= Math.max(b.x1, b.x2) && p.y >= Math.min(b.y1, b.y2) && p.y <= Math.max(b.y1, b.y2) && p.z >= Math.min(b.z1, b.z2) && p.z <= Math.max(b.z1, b.z2)

/** Server answers to setup commands that mean the command did nothing useful (not "no blocks were filled": that is fine). */
export function commandError (answer: string): string | null {
  if (/no blocks were filled|^$/i.test(answer.trim())) return null
  return /unknown|incorrect|expected|invalid|not loaded|too many blocks|could not|cannot|^unable|no entity was found|error/i.test(answer) ? answer.slice(0, 200) : null
}
