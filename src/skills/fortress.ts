// The fortress run, Minecraft glue for fortressPlan.ts: reads the ground and the place for a site,
// settles there (home, the projects' base anchor, the old base dropped, the stages approved for
// the owner who set it up), reports the base projects' progress, and the `fortress` action
// (status, start, cancel). The fortress behaviour (adapters/minecraft-java/behaviors/fortress.ts)
// drives the run; base projects build it. docs/guide/fortress.md
import type { Bot } from 'mineflayer'
import type { Agent, ActionResult } from '../core/index.ts'
import { defineSkill, defineAction, z, ok, fail, fmtPos, baseAnchoredKeys, baseAnchoredPlaces } from '../core/index.ts'
import { vec } from './world.ts'
import { rotate, placeCells, facingToward, type Blueprint, type Facing, type WorldCell } from './blueprint.ts'
import {
  fortressSettings, footprint, flatness, floorLevel, fortressSiteVerdict, scoutTargets, gateKind, difficultyOf, FORTRESS_TEMPLATE,
  type FortressSettings, type FortressState, type FortressSite, type FortressSiteFacts, type Terrain
} from './fortressPlan.ts'
import { FORTRESS_KEY, fortressStateOf, fortressModelFor } from './fortressDesign.ts'
import { abandonedState } from './startOverPlan.ts'
import { startOverConfig, lookAround } from './startOver.ts'
import { spawnOf, offLimits } from './food.ts'
import { getHome, setHome, clearHomeAway, setPlace } from './navigation.ts'
import { planBase, approveProjects } from './projects.ts'
import { tellOwners } from './pvp-actions.ts'
import { inventoryCounts } from './toolkit.ts'
import { chestView, chestTotals } from './containers.ts'

export const fortressConfig = (agent: Pick<Agent, 'settings'>): FortressSettings => fortressSettings((agent.settings as { fortress?: unknown }).fortress)
export const fortressState = (agent: Agent): FortressState | null => fortressStateOf(agent)
export const saveFortress = (agent: Agent, st: FortressState): void => agent.storage.set(FORTRESS_KEY, st)

/** A journal event and a log line for a step of the run. */
export function noteFortress (agent: Agent, bot: Bot | null, step: string, text: string, data: Record<string, unknown> = {}): void {
  agent.log?.info?.(`fortress: ${text}`)
  try {
    const p = bot?.entity?.position
    agent.journal?.record('fortress', { step, text, ...data }, p ? { pos: { x: p.x, y: p.y, z: p.z } } : {})
  } catch {}
}

/** Tells the owners online (rate limited by the chat queue), when settings.fortress.tell is on. */
export function tellFortress (agent: Agent, text: string): void {
  if (fortressConfig(agent).tell && agent.owners.length) tellOwners(agent, text)
}

/** A run is under way (scouting, settling or building). */
export function fortressUnderWay (agent: Agent): boolean {
  const st = fortressState(agent)
  return !!st && (st.phase === 'scouting' || st.phase === 'settling' || st.phase === 'building')
}

/** Starts a run: scouting the rings round spawn from where it stands. False when one is under way. */
export function beginFortress (agent: Agent, bot: Bot, by: string, run = ''): boolean {
  if (fortressUnderWay(agent)) return false
  const s = fortressConfig(agent)
  const p = bot.entity.position
  const here = { x: Math.floor(p.x), z: Math.floor(p.z) }
  const spawn = s.scoutFrom === 'here' ? here : spawnOf(bot) ?? here
  const st: FortressState = { phase: 'scouting', run, startedAt: Date.now(), targets: scoutTargets(spawn, p, s), looked: 0, failed: 0, best: null }
  saveFortress(agent, st)
  noteFortress(agent, bot, 'start', `fortress run started by ${by}: ${st.targets!.length} places to look at round ${s.scoutFrom === 'here' ? 'here' : 'spawn'} ${spawn.x} ${spawn.z}`, { by, run })
  return true
}

// ------------------------------------------------------------------ the ground

const SKIP = /_leaves$|_log$|_wood$|^(mushroom_stem|brown_mushroom_block|red_mushroom_block|bamboo|cactus|snow)$/

/** Top solid ground y at a column, skipping trees and plants; null for water, lava or not loaded. */
function groundAt (bot: Bot, x: number, z: number, fromY: number): { y: number | null, wet: boolean } {
  for (let y = fromY + 24; y > fromY - 32; y--) {
    const b = bot.blockAt(vec(bot, x, y, z))
    if (!b) return { y: null, wet: false }
    if (b.name === 'water' || b.name === 'lava' || /^(ice|packed_ice|blue_ice)$/.test(b.name)) return { y: null, wet: true }
    if (b.boundingBox !== 'block' || SKIP.test(b.name)) continue
    return { y, wet: false }
  }
  return { y: null, wet: false }
}

/** World columns of the footprint, in the local frame of the design (index [z][x]), for a centre and gate side. */
export function footprintColumns (s: Pick<FortressSettings, 'width' | 'depth'>, centre: { x: number, z: number }, facing: Facing): WorldCell[][] {
  const { w, d } = footprint(s)
  const cells: { x: number, y: number, z: number, role: string }[] = []
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) cells.push({ x, y: 0, z, role: 'c' })
  const bp: Blueprint = { name: 'footprint', description: 'footprint', facing: 'south', site: 'near', roles: {}, width: w, depth: d, height: 1, cells }
  const placed = placeCells(rotate(bp, facing), { x: centre.x, y: 0, z: centre.z })
  const out: WorldCell[][] = []
  for (let z = 0; z < d; z++) out.push(placed.slice(z * w, (z + 1) * w))
  return out
}

/** The ground under the footprint (world heights per local column) and how much of it is water. */
export function readTerrain (bot: Bot, s: FortressSettings, centre: { x: number, z: number }, facing: Facing): Terrain {
  const fromY = Math.floor(bot.entity.position.y)
  let wet = 0
  const heights = footprintColumns(s, centre, facing).map(row => row.map(c => { const g = groundAt(bot, c.x, c.z, fromY); if (g.wet) wet++; return g.y }))
  return { heights, wet }
}

/** Looks at the place it stands for a fortress: the start-over facts, flatness, distance from spawn, protection on the footprint. */
export function lookSite (agent: Agent, bot: Bot, s: FortressSettings): { site: FortressSite, facts: FortressSiteFacts, terrain: Terrain } {
  const p = bot.entity.position
  const centre = { x: Math.floor(p.x), z: Math.floor(p.z) }
  const spawn = spawnOf(bot)
  // the gate faces spawn: the walk back after a death ends at the door
  const facing: Facing = spawn ? facingToward(centre, spawn) : 'south'
  const terrain = readTerrain(bot, s, centre, facing)
  const flat = flatness(terrain)
  const cols = footprintColumns(s, centre, facing).flat()
  const y = flat?.floor ?? Math.floor(p.y) - 1
  const protectedFootprint = cols.some((c, i) => i % 3 === 0 && offLimits(agent, bot, { x: c.x, y: y + 1, z: c.z }, Math.min(s.spawnMin, 48)))
  const facts: FortressSiteFacts = {
    site: lookAround(agent, bot, startOverConfig(agent)),
    flat,
    spawnDist: spawn ? Math.hypot(centre.x - spawn.x, centre.z - spawn.z) : null,
    protectedFootprint
  }
  return { site: { x: centre.x, y, z: centre.z, facing, why: '', score: 0 }, facts, terrain }
}

/** The verdict for a look. */
export function siteVerdictFor (agent: Agent, facts: FortressSiteFacts) {
  return fortressSiteVerdict(facts, fortressConfig(agent), startOverConfig(agent))
}

// ------------------------------------------------------------------ the gate

/**
 * The gate for the run from the game's difficulty now (bot.game.difficulty) and the iron it has
 * (carried and in its chests): gateKind. Returns the state with gate, difficulty and why; once
 * iron it stays iron.
 */
export function decideGate (agent: Agent, bot: Bot, st: FortressState): FortressState {
  const inv = inventoryCounts(bot)
  let stored: Record<string, number> = {}
  try { stored = chestTotals(chestView(agent, bot)).has } catch {}
  const n = (k: string) => (inv[k] ?? 0) + (stored[k] ?? 0)
  const difficulty = difficultyOf((bot.game as { difficulty?: unknown } | undefined)?.difficulty)
  const g = gateKind(fortressConfig(agent).gate, difficulty, {
    ironDoors: n('iron_door'),
    ironIngots: n('iron_ingot'),
    ironPickaxe: ['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'].some(k => n(k) > 0)
  }, st.gate)
  return { ...st, gate: g.kind, difficulty, gateWhy: g.why }
}

// ------------------------------------------------------------------ settling

/** Ground offsets from the yard floor ([z][x], null where unknown) for the stored design. */
export function groundOffsets (t: Terrain): (number | null)[][] {
  const floor = floorLevel(t) ?? 0
  return t.heights.map(row => row.map(h => h === null ? null : h - floor))
}

/** Where the blueprint's cells of a role go in the world, for the stored site. */
export function siteCells (agent: Agent, st: FortressState): WorldCell[] {
  if (!st.site) return []
  const { bp } = fortressModelFor(agent)
  const layer = Number(bp.meta?.floorLayer ?? 0)
  return placeCells(rotate(bp, st.site.facing), { x: st.site.x, y: st.site.y - layer, z: st.site.z })
}

/**
 * Makes the chosen site home: drops what belonged to the old home (its base keys and places within
 * half the way there), sets home in the middle of the yard, anchors base projects to the design
 * and approves its stages for whoever set the run up. Returns notes.
 */
export function settleSite (agent: Agent, bot: Bot, st: FortressState, by: string): string[] {
  const site = st.site!
  const notes: string[] = []
  const old = getHome(agent)
  if (old) {
    const away = Math.hypot(old.x - site.x, old.z - site.z)
    if (away > 48) {
      const so = startOverConfig(agent)
      const r = abandonedState(k => agent.storage.get(k), { x: old.x, y: old.y, z: old.z }, Math.min(so.oldBaseRadius, Math.floor(away / 2)), { keys: [...baseAnchoredKeys(), ...so.dropKeys], places: [...baseAnchoredPlaces(), ...so.dropPlaces] })
      for (const k of r.del) agent.storage.delete(k)
      for (const [k, v] of Object.entries(r.set)) agent.storage.set(k, v)
      notes.push(`left the old home ${fmtPos(old)} (${r.del.length} base keys dropped)`)
    }
  }
  const { bp } = fortressModelFor(agent)
  const layer = Number(bp.meta?.floorLayer ?? 0)
  const origin = { x: site.x, y: site.y - layer, z: site.z }
  const dim = bot.game?.dimension
  setHome(agent, { x: site.x, y: site.y + 1, z: site.z, ...(dim ? { dimension: dim } : {}) })
  clearHomeAway(agent)
  setPlace(agent, 'fortress', { x: site.x, y: site.y + 1, z: site.z, ...(dim ? { dimension: String(dim).replace('minecraft:', '') } : {}) })
  agent.storage.set('projects.spots', { anchor: { origin, facing: site.facing, source: 'the fortress site' } })
  const stages = ((bp.meta?.stages ?? []) as { name: string }[]).map(x => x.name)
  // gate_upgrade too: an iron gate decided later (Hard now, or the iron at hand) goes ahead without asking
  const approved = approveProjects(agent, [...new Set([...stages, 'gate_upgrade', 'integrity', 'lighting', 'farm_plot', 'storage', 'workshop'])], by)
  notes.push(`home and the ${FORTRESS_TEMPLATE} at ${fmtPos(site)}, gate ${site.facing}${approved.length ? `; ${approved.join(', ')} approved` : ''}`)
  return notes
}

// ------------------------------------------------------------------ progress

/** The fortress's projects with their blocks left and total (base projects' survey), or null when there's no plan. */
export function fortressProgress (agent: Agent, bot: Bot): Record<string, { left: number, total: number }> | null {
  const p = planBase(agent, bot)
  if (typeof p === 'string' || p.survey.base.bp.name !== FORTRESS_TEMPLATE) return null
  const out: Record<string, { left: number, total: number }> = {}
  for (const x of p.survey.projects) out[x.info.name] = { left: x.info.left, total: x.info.total }
  return out
}

/** One line on the run. */
export function fortressText (st: FortressState | null): string {
  if (!st) return 'no fortress run'
  switch (st.phase) {
    case 'scouting': return `scouting for a site: ${st.looked ?? 0} looked at, ${st.failed ?? 0} out of reach${st.best ? `; best so far ${fmtPos(st.best)} (${st.best.why})` : ''}`
    case 'settling': return `settling at ${st.site ? fmtPos(st.site) : '?'}: bed ${st.bed ? 'down' : 'not yet'}, spawn ${st.spawn ? 'set' : 'not yet'}, chest ${st.chest ? 'down' : 'not yet'}`
    case 'building': return `building at ${st.site ? fmtPos(st.site) : '?'}${st.gate ? `, ${st.gate} gate (${st.gateWhy ?? ''})` : ''}${st.told?.length ? `; done: ${st.told.join(', ')}` : ''}`
    case 'done': return `done at ${st.site ? fmtPos(st.site) : '?'}`
    case 'failed': return `stopped: ${st.note ?? 'unknown'}`
  }
}

const fortressAction = defineAction({
  name: 'fortress',
  capabilities: ['move', 'place'],
  description: 'A walled fortress home: picks a flat site with food and wood near spawn (outside spawn protection), puts its bed and a chest there, ' +
    'then base projects build stone walls with an overhang spiders cannot climb, a gate, lights everywhere inside, a farm and a house. ' +
    'status=true says how far it got, cancel=true stops the run. The fortress behaviour carries it out.',
  params: z.object({
    status: z.boolean().default(false),
    cancel: z.boolean().default(false)
  }),
  exclusive: false,
  async run ({ agent, bot: client, caller }, p): Promise<ActionResult> {
    const bot = client as Bot
    const st = fortressState(agent)
    if (p.status) {
      const prog = st?.phase === 'building' ? fortressProgress(agent, bot) : null
      return ok(`${fortressText(st)}${prog ? `; ${Object.entries(prog).filter(([, v]) => v.total > 0).map(([n, v]) => `${n} ${v.total - v.left}/${v.total}`).join(', ')}` : ''}`)
    }
    const by = caller.kind === 'player' ? caller.name : caller.kind
    if (caller.kind === 'player' && !agent.isOwner(caller.name)) return fail('only my owners can start or stop a fortress')
    if (p.cancel) {
      if (!st || !fortressUnderWay(agent)) return ok('no fortress run under way')
      saveFortress(agent, { ...st, phase: 'failed', note: `cancelled by ${by}` })
      return ok(`stopped the fortress run (${fortressText(st)})`)
    }
    if (!beginFortress(agent, bot, by)) return ok(`already on it: ${fortressText(st)}`)
    return ok('looking for a fortress site round spawn')
  }
})

export const fortress = () => defineSkill({
  name: 'fortress',
  description: 'A walled fortress home: the site, the bed first, then base projects build walls, lip, gate, lights, farm and house.',
  actions: [fortressAction]
})
