// The requirements driver (Minecraft side of requirePlan.ts): a world snapshot for the planner,
// one executor that runs a planned step through the existing actions (withdraw, craft, smelt,
// chop_tree, collect, dig_mine, gather_seeds, forage, hunt, attack, shear, fish, harvest,
// tend_farm/start_farm, find_food, find_target, goto, start_over), and the loop that plans, runs a
// step and plans again. The starving clock (settings.starve) lives here too: the snapshot says how
// long the bot has been starving at home, and the planner widens the search or starts over. Behaviours and
// actions that used to refuse ("no weapon", "no wool") hand their missing items here instead.
//
// The loop runs both from behaviours (steps through ctx.act, so the action lock decides) and from
// inside an action (steps run inline: agent.act there would preempt the caller).
import type { Bot } from 'mineflayer'
import { defineAction, z, ok, fail, checkAborted, type ActionContext, type ActionResult, type Agent } from '../core/index.ts'
import { toggleSettings } from '../core/toggles.ts'
import {
  knowledgeFor, nextRequirement, reservedFor, goalBand, goalNamed, describeStep, DEFAULT_GOALS, searchKey, starveClock, STARVE_RULES,
  type Knowledge, type ReqWorld, type ReqStep, type ReqPlan, type ReqPlace, type Sighting, type RegistryLike, type NextRequirement, type Goal, type PlanOptions, type StarveClock, type GoalOptions
} from './requirePlan.ts'
import { getFarms, getFoodSpots, farmStatus, villageCrops, forgetEmptySpot } from './food.ts'
import { rankSpots } from './foodPlan.ts'
import { inDangerZone } from './food-danger.ts'
import { getHome, sameDimension } from './navigation.ts'
import { heldCounts } from './gear.ts'
import { chestView } from './containers.ts'
import { isUnreachableTree, treeReachSettings, type UnreachableTree } from './treePlan.ts'
import { miningState, depthOk } from './mining.ts'
import { miningGate } from './progression.ts'
import { HUNTABLE } from './combat.ts'
import { runInline } from './escape.ts'
import { clockStopped } from './daylight.ts'

/** settings.requirements. Type, range and description of every key live in the requirements.* toggles. */
export interface RequirementSettings {
  enabled: boolean
  /** Goals in priority order (requirePlan.goalNamed names). */
  goals: string[]
  /** Food points to carry for the food goal. */
  foodPoints: number
  /** Blocks to keep for a quick shelter. */
  shelterBlocks: number
  /** How far the snapshot looks for blocks and mobs. */
  radius: number
  /** Look for things out of sight at night too. */
  searchAtNight: boolean
  /** A source whose step failed is skipped this long, so the next plan takes another (another tree). */
  avoidMinutes: number
  /** Steps one run (an obtain, a trip's preparation) takes at most. */
  maxSteps: number
  /** meet_needs scores by band: weapon, food, bed, pickaxe, shelter; tool tiers; shield and armour. */
  survivalScore: number
  toolsScore: number
  gearScore: number
}

export const REQUIREMENT_DEFAULTS: RequirementSettings = {
  enabled: true,
  goals: [...DEFAULT_GOALS],
  foodPoints: 20,
  shelterBlocks: 16,
  radius: 48,
  searchAtNight: false,
  avoidMinutes: 10,
  maxSteps: 12,
  survivalScore: 33,
  toolsScore: 27,
  gearScore: 22
}

export function requirementSettings (raw: unknown): RequirementSettings {
  return toggleSettings('requirements', raw, REQUIREMENT_DEFAULTS)
}

export const requirementConfig = (agent: Agent): RequirementSettings =>
  requirementSettings((agent.settings as { requirements?: unknown } | undefined)?.requirements)

/** settings.starve. Type, range and description of every key live in the starve.* toggles. */
export interface StarveSettings {
  enabled: boolean
  /** Food at or below this counts as starving for the clock. */
  food: number
  /** Starving at home this long with no food plan: search out to wideRadius, at night too. */
  widenMinutes: number
  wideRadius: number
  /** Start over somewhere else after relocateMinutes. */
  relocate: boolean
  relocateMinutes: number
  /** At most one starvation start-over in this many hours. */
  relocateCooldownHours: number
  /** Within this many blocks of home counts as at home. */
  homeRadius: number
}

export const STARVE_DEFAULTS: StarveSettings = {
  enabled: true,
  food: 2,
  widenMinutes: STARVE_RULES.widenAfter,
  wideRadius: STARVE_RULES.wideRadius,
  relocate: true,
  relocateMinutes: STARVE_RULES.relocateAfter,
  relocateCooldownHours: 24,
  homeRadius: 64
}

export function starveSettings (raw: unknown): StarveSettings {
  return toggleSettings('starve', raw, STARVE_DEFAULTS)
}
const starveConfig = (agent: Agent) => starveSettings((agent.settings as { starve?: unknown } | undefined)?.starve)

const STARVE_KEY = 'requirements.starve'
const clockOf = (agent: Agent): StarveClock => agent.storage?.get<StarveClock>(STARVE_KEY, {}) ?? {}

function atHome (agent: Agent, bot: Bot, radius: number): boolean {
  const home = getHome(agent)
  if (!home || !sameDimension(bot, home)) return false
  return Math.hypot(home.x - bot.entity.position.x, home.z - bot.entity.position.z) <= radius
}

/**
 * Moves the starving clock after a try at getting food: it runs while food is at or below
 * starve.food at home and no food plan came up (`planned`), and stops otherwise.
 */
export function noteStarving (agent: Agent, bot: Bot, planned: boolean, now = Date.now()): void {
  const s = starveConfig(agent)
  const st = starveClock(clockOf(agent), { now, starving: s.enabled && bot.food <= s.food, atHome: atHome(agent, bot, s.homeRadius), planned })
  try { agent.storage?.set(STARVE_KEY, st) } catch {}
}

/** Notes a starvation start-over (its cooldown) and stops the clock. */
export function noteRelocated (agent: Agent, now = Date.now()): void {
  try { agent.storage?.set(STARVE_KEY, { relocatedAt: now }) } catch {}
}

/** How long it has been starving at home, and whether a start-over may be the answer (`relocate`: one can be carried out). */
function starvingNow (agent: Agent, bot: Bot, relocate: boolean, now: number): ReqWorld['starving'] {
  const s = starveConfig(agent)
  const st = clockOf(agent)
  if (!s.enabled || st.since === undefined) return undefined
  const cooled = st.relocatedAt === undefined || now - st.relocatedAt >= s.relocateCooldownHours * 3_600_000
  let growing = false
  try { growing = getFarms(agent).some(f => (farmStatus(bot, f)?.growing ?? 0) > 0) } catch {}
  return { minutes: (now - st.since) / 60_000, canRelocate: s.relocate && relocate && cooled && !growing }
}

/** The planner's starving rules from settings.starve. */
export function starveRules (agent: Agent): PlanOptions['starve'] {
  const s = starveConfig(agent)
  return { widenAfter: s.widenMinutes, relocateAfter: s.relocateMinutes, wideRadius: s.wideRadius }
}

// ------------------------------------------------------------------ known places

const CROP_ITEM: Record<string, string> = { wheat: 'wheat', carrots: 'carrot', potatoes: 'potato', beetroots: 'beetroot', carrot: 'carrot', potato: 'potato', beetroot: 'beetroot' }
const VILLAGE_CROPS = ['wheat', 'carrot', 'potato', 'beetroot']
/** A farm out of sight counts as ripe once it was last tended this long ago. */
const FARM_DUE_MS = 20 * 60_000

/** Places with animals or ripe crops it knows of: its farms, remembered food spots, village farms in sight. Outside danger zones. */
export function rememberedFoodPlaces (agent: Agent, bot: Bot, radius: number, now = Date.now()): ReqPlace[] {
  const me = bot.entity.position
  const dim = bot.game?.dimension
  const out: ReqPlace[] = []
  const add = (kind: ReqPlace['kind'], name: string, at: { x: number, y: number, z: number }, label?: string) => {
    if (inDangerZone(agent, at)) return
    out.push({ kind, name, at: { x: at.x, y: at.y, z: at.z }, dist: Math.hypot(at.x - me.x, at.z - me.z), ...(label ? { label } : {}) })
  }
  for (const f of getFarms(agent)) {
    if (f.dim && dim && f.dim !== dim) continue
    const crop = CROP_ITEM[f.crop] ?? 'wheat'
    const st = farmStatus(bot, f)
    // in sight: ripe crops there; out of sight: due after a while
    if (st ? st.ripe > 0 : now - (f.tended ?? f.created) >= FARM_DUE_MS) add('crops', crop, { x: f.x, y: f.y + 1, z: f.z }, f.name)
  }
  for (const sp of rankSpots(getFoodSpots(agent), ['animals', 'village_farm'], now, me, dim)) {
    const label = `the ${sp.kind === 'animals' ? 'animal spot' : 'village farm'} at ${Math.round(sp.x)} ${Math.round(sp.z)}`
    if (sp.kind === 'animals') for (const a of sp.animals ?? []) add('mob', a, sp, label)
    else for (const c of VILLAGE_CROPS) add('crops', c, sp, label)
  }
  try {
    const crops = villageCrops(bot, me, radius)
    if (crops.length) for (const c of VILLAGE_CROPS) add('crops', c, crops[0]!, 'the village farm')
  } catch {}
  return out
}

/** The planner's knowledge for this bot's game version (built once per registry). */
export const knowledge = (bot: Bot): Knowledge => knowledgeFor(bot.registry as unknown as RegistryLike)

// ------------------------------------------------------------------ avoided sources

const AVOID_KEY = 'requirements.avoid'
interface Avoid { key: string, until: number }

function avoidList (agent: Agent, now = Date.now()): string[] {
  return (agent.storage?.get<Avoid[]>(AVOID_KEY, []) ?? []).filter(a => a.until > now).map(a => a.key)
}

/** The source a step used, as the planner's avoid key, or null (crafting, chests). */
export function stepSource (s: ReqStep): string | null {
  switch (s.do) {
    case 'mine': return `block:${s.block}`
    case 'hunt': return s.place ? `place:${s.place}` : `mob:${s.mob}`
    case 'shear': return s.place ? `place:${s.place}` : `shear:${s.mob}`
    case 'fish': return 'fish'
    case 'farm': return s.place ? `place:${s.place}` : 'farm'
    default: return null
  }
}

function avoid (agent: Agent, key: string, minutes: number, now = Date.now()): void {
  const list = (agent.storage?.get<Avoid[]>(AVOID_KEY, []) ?? []).filter(a => a.until > now && a.key !== key)
  agent.storage?.set(AVOID_KEY, [...list, { key, until: now + minutes * 60_000 }].slice(-32))
}

// ------------------------------------------------------------------ the snapshot

const ORE_NAMES = ['coal', 'iron', 'copper', 'gold', 'redstone', 'lapis', 'diamond'].flatMap(o => [`${o}_ore`, `deepslate_${o}_ore`])
const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const

export interface WorldOptions {
  /** Apply safe mining (settings.mining): deep ore only when ready. Default true. */
  safe?: boolean
  /** Dig for ore out of sight (dig_mine). Default true when ready. */
  prospect?: boolean
  /** More known places (keep_fed's foodPlaces), on top of its farms and remembered food spots. */
  places?: readonly ReqPlace[]
  /** A start-over can be carried out (the start_over behaviour is armed, none under way): starving long enough, the planner may start over. */
  relocate?: boolean
  /** Methods switched off on top of the missing actions (keep_fed's hunt: false, ...). */
  can?: ReqWorld['can']
  /** Sources never to use (`mob:pig`), on top of the ones that failed lately. */
  avoid?: readonly string[]
}

/** What the planner needs to know about the world around the bot, now. */
export function requireWorld (bot: Bot, agent: Agent, s = requirementConfig(agent), wo: WorldOptions = {}): ReqWorld {
  const me = bot.entity.position
  const reg = bot.registry
  const now = Date.now()
  const ids = (names: readonly string[]) => names.map(n => reg.blocksByName[n]?.id).filter((x): x is number => x !== undefined)
  const blocks: Record<string, Sighting> = {}
  const protectedAt = (p: { x: number, y: number, z: number }) => !!agent.protectedAreas?.isProtected?.(p as never)
  const reach = treeReachSettings((agent.settings as { woodcutting?: unknown } | undefined)?.woodcutting)
  const badTrees = agent.storage?.get<UnreachableTree[]>('woodcutting.unreachable', []) ?? []
  let mining: ReturnType<typeof miningState> | null = null
  try { mining = miningState(bot, wo.safe === false ? { ...agent.settings, mining: { ...(agent.settings.mining as object | undefined), safe: false } } : agent.settings) } catch {}
  const exposed = (p: { x: number, y: number, z: number, offset: (x: number, y: number, z: number) => unknown }) =>
    FACES.some(([dx, dy, dz]) => /^(air|cave_air|water)$/.test(bot.blockAt(p.offset(dx, dy, dz) as never)?.name ?? ''))
  const scan = (names: readonly string[], count: number, ok: (name: string, p: any) => boolean = () => true) => {
    const found = bot.findBlocks({ matching: ids(names), maxDistance: s.radius, count })
    for (const p of found) {
      const name = bot.blockAt(p)?.name
      if (!name) continue
      const reachable = !protectedAt(p) && ok(name, p)
      const prev = blocks[name]
      const d = p.distanceTo(me)
      if (!prev || (reachable && (prev.reachable === false || d < prev.dist))) blocks[name] = { dist: d, reachable, at: { x: p.x, y: p.y, z: p.z }, count: (prev?.count ?? 0) + 1 }
      else prev.count = (prev.count ?? 0) + 1
    }
  }
  const logs = Object.keys(reg.blocksByName).filter(n => /_(log|stem)$/.test(n) && !n.startsWith('stripped_'))
  try {
    scan(logs, 48, (_n, p) => !isUnreachableTree(badTrees, p, now, reach.ttlMs))
    scan(['stone', 'deepslate', 'dirt', 'grass_block'], 8)
    scan(ORE_NAMES, 48, (_n, p) => exposed(p) && (!mining || depthOk(bot, mining, p)))
    scan(['short_grass', 'tall_grass', 'sand', 'gravel', 'clay', 'cobweb', 'sweet_berry_bush', 'kelp', 'kelp_plant'], 16, (n, p) => n !== 'sweet_berry_bush' || Number((bot.blockAt(p) as any)?.getProperties?.().age ?? 0) >= 2)
  } catch {}
  const mobs: Record<string, Sighting> = {}
  let hostiles = 0
  for (const e of Object.values(bot.entities ?? {})) {
    if (!e?.name || e === bot.entity || e.type === 'player') continue
    const d = e.position.distanceTo(me)
    if (d > s.radius) continue
    if (e.type === 'hostile' && d < 16) hostiles++
    if (protectedAt(e.position)) continue
    const prev = mobs[e.name]
    if (!prev || d < prev.dist) mobs[e.name] = { dist: d, count: (prev?.count ?? 0) + 1, id: e.id }
    else prev.count = (prev.count ?? 0) + 1
  }
  const near = (name: string, r: number) => { try { return !!bot.findBlock({ matching: ids([name]), maxDistance: r }) } catch { return false } }
  let water: Sighting | null = null
  try {
    const w = bot.findBlock({ matching: ids(['water']), maxDistance: s.radius })
    if (w) water = { dist: w.position.distanceTo(me) }
  } catch {}
  const t = bot.time?.timeOfDay ?? 6000
  const has = (n: string) => !!agent.getAction(n)
  return {
    inv: heldCounts(bot),
    chests: chestView(agent, bot).filter(c => c.contents).map(c => ({ at: { x: c.x, y: c.y, z: c.z }, dist: Math.hypot(c.x - me.x, c.y - me.y, c.z - me.z), contents: c.contents ?? {} })),
    blocks,
    mobs,
    stations: { crafting_table: near('crafting_table', 16), furnace: near('furnace', 16) || near('lit_furnace', 16) },
    water,
    // a night with the clock stopped never ends: searching waits for no morning (the danger still costs)
    night: t >= 12_542 && t <= 23_459 && !clockStopped(bot, agent),
    danger: Math.min(1, hostiles / 4),
    can: {
      dig: agent.canDig,
      craft: has('craft'),
      smelt: has('smelt'),
      hunt: has('hunt'),
      fight: has('attack'),
      shear: has('shear'),
      fish: has('fish'),
      farm: has('start_farm') && has('tend_farm'),
      harvest: has('harvest'),
      withdraw: has('withdraw'),
      search: has('chop_tree') || has('find_target'),
      prospect: wo.prospect !== false && has('dig_mine') && (!mining || miningGate(mining).ready),
      trade: false,
      ...wo.can
    },
    avoid: [...avoidList(agent, now), ...(wo.avoid ?? [])],
    places: [...(() => { try { return rememberedFoodPlaces(agent, bot, s.radius, now) } catch { return [] } })(), ...(wo.places ?? [])],
    starving: starvingNow(agent, bot, !!wo.relocate, now),
    snowy: near('snow', 6) || near('snow_block', 6) || near('powder_snow', 6)
  }
}

// ------------------------------------------------------------------ running a step

/** Runs an action by name: ctx.act from a behaviour, inline from inside an action. */
export type ActRunner = (name: string, params: Record<string, unknown>) => Promise<ActionResult>

/** An ActRunner for code inside an action (the steps run in its lock). */
export function inlineRunner (ctx: ActionContext): ActRunner {
  return async (name, params) => {
    checkAborted(ctx.signal)
    const r = await runInline(ctx, name, params)
    return r ?? fail(`I can't ${name.replace(/_/g, ' ')}`)
  }
}

const huntable = (mob: string) => (HUNTABLE as readonly string[]).includes(mob)

/** A search for animals: find_food out to the step's radius (160 by default), at night when the step says so. */
const findAnimals = (run: ActRunner, step: { mob: string, radius?: number, night?: true }) => {
  const radius = step.radius ?? 160
  return run('find_food', { animals: [step.mob], from: 'here', radius, maxMinutes: Math.min(30, Math.max(5, Math.round(radius / 25))), ...(step.night ? { atNight: true } : {}) })
}

/** Walks to a known place first. */
const goTo = (run: ActRunner, at: { x: number, y: number, z: number } | undefined) => at ? run('goto', { x: at.x, y: at.y, z: at.z }) : Promise.resolve(ok('here'))

/** Runs one planned step through the existing actions. */
export async function runReqStep (run: ActRunner, step: ReqStep): Promise<ActionResult> {
  switch (step.do) {
    case 'withdraw':
      return run('withdraw', { item: step.item, count: step.count, ...(step.at ?? {}) })
    case 'craft':
      return run('craft', { item: step.item, count: step.count })
    case 'smelt':
      return run('smelt', { item: step.input, count: Math.min(64, step.count), fuel: step.fuel })
    case 'mine': {
      const key = searchKey(step.block)
      if (key === 'logs') return run('chop_tree', { radius: 32, ...(step.search ? { rings: [32, 64, 128, 250] } : { rings: [32, 64] }) })
      if (key === 'short_grass' || key === 'tall_grass') return run('gather_seeds', { count: step.count, radius: 48 })
      // berries are picked (the bush stays), kelp cut at the shore
      if (key === 'sweet_berry_bush') return run('forage', { radius: 64, kinds: ['berries'] })
      if (key === 'kelp' || key === 'kelp_plant') return run('forage', { radius: 32, kinds: ['kelp'] })
      if (key.startsWith('ore:') && step.search) return run('dig_mine', { ore: key.slice(4), count: step.count })
      if (step.search && key !== 'stone' && key !== 'dirt') {
        const found = await run('find_target', { target: step.block, go: true, max_minutes: 5 })
        if (!found.ok) return found
      }
      return run('collect', { block: step.block, count: Math.min(64, step.blocks) })
    }
    case 'hunt': {
      if (step.hostile) return run('attack', { ...(step.id !== undefined ? { entityId: step.id } : {}), radius: 24 })
      if (!huntable(step.mob)) return fail(`I don't hunt ${step.mob}`)
      const there = step.search ? await findAnimals(run, step) : await goTo(run, step.at)
      if (!there.ok) return there
      // a herd to breed from stays
      return run('hunt', { animal: step.mob, count: Math.min(8, step.kills), radius: 48, keepAtLeast: 2 })
    }
    case 'shear': {
      const there = step.search ? await findAnimals(run, step) : await goTo(run, step.at)
      if (!there.ok) return there
      return run('shear', { count: Math.min(16, step.sheep), radius: 48 })
    }
    case 'fish':
      return run('fish', { count: Math.min(32, step.count) })
    case 'farm': {
      if (step.at) {
        // ripe crops at a known place: walk there, harvest and replant
        const there = await goTo(run, step.at)
        if (!there.ok) return there
        return run('harvest', { radius: 32, max: 96, x: step.at.x, y: step.at.y, z: step.at.z })
      }
      const tend = await run('tend_farm', {})
      return tend.ok ? tend : run('start_farm', {})
    }
    case 'trade':
      return fail('trading is not wired up yet')
    case 'relocate':
      return run('start_over', {})
  }
}

// ------------------------------------------------------------------ the loop

/** Goals by name or as Goal objects; a function gets the world first (a list that depends on what it holds). */
export type GoalList = readonly (string | Goal)[] | ((w: ReqWorld) => readonly (string | Goal)[])

export interface MeetOptions {
  maxSteps?: number
  settings?: RequirementSettings
  log?: { debug: (m: string, f?: Record<string, unknown>) => void }
  world?: WorldOptions
  plan?: PlanOptions
  /** Before a step: a reason to stop instead (a trip that isn't ready, a step too costly for a quick upgrade). */
  before? (step: ReqStep, plan: ReqPlan): Promise<string | null> | string | null
}

/** The next goal and its plan from the bot's world now. */
export function planNext (bot: Bot, agent: Agent, goals: GoalList, s = requirementConfig(agent), o: Pick<MeetOptions, 'world' | 'plan'> = {}): NextRequirement {
  const w = requireWorld(bot, agent, s, o.world)
  const list = typeof goals === 'function' ? goals(w) : goals
  const kb = knowledge(bot)
  const po = { searchAtNight: s.searchAtNight, foodPoints: s.foodPoints, shelterBlocks: s.shelterBlocks, starve: starveRules(agent), ...o.plan }
  const reserved = reservedFor(goalsAbove(s.goals, list, po), resolveGoals(list, po), w, kb, po)
  return nextRequirement(list, w, kb, Object.keys(reserved).length ? { ...po, reserved } : po)
}

const resolveGoals = (list: readonly (string | Goal)[], o: GoalOptions): Goal[] =>
  list.map(g => typeof g === 'string' ? goalNamed(g, o) : g).filter((g): g is Goal => !!g)

/**
 * The goals in requirements.goals that come before the first of `list` (all the survival ones
 * when it isn't in that list, like a tool tier for upgrade_tools), and aren't in `list`. Pure.
 */
export function goalsAbove (order: readonly string[], list: readonly (string | Goal)[], o: GoalOptions = {}): Goal[] {
  const names = list.map(g => typeof g === 'string' ? g : g.name)
  const first = names.length ? order.indexOf(names[0]!) : -1
  const above = first >= 0 ? order.slice(0, first) : order.filter(g => goalBand(g) === 'survival')
  return resolveGoals(above.filter(g => !names.includes(g)), o)
}

const goalNames = (goals: GoalList) => typeof goals === 'function' ? 'my goals' : goals.map(g => typeof g === 'string' ? g : g.name).join(', ')

/**
 * Works through goals in order: plan from the world as it is, run the first step, plan again.
 * A step that fails puts its source (a tree, a cow) on the avoid list, so the next plan takes
 * another one. Ends when every goal is met, nothing can be planned, a step makes no progress, a
 * `before` hook says stop, or after maxSteps. data: done, failed, met, next, skipped, need
 * (a failed step's data.need), stopped (the hook's reason).
 */
export async function meetRequirements (bot: Bot, agent: Agent, run: ActRunner, goals: GoalList, o: MeetOptions = {}): Promise<ActionResult> {
  const s = o.settings ?? requirementConfig(agent)
  const max = o.maxSteps ?? s.maxSteps
  const done: string[] = []
  const failed: string[] = []
  let need: string | undefined
  let stopped: string | undefined
  let lastKey = ''
  for (let i = 0; i < max; i++) {
    const next = planNext(bot, agent, goals, s, o)
    if (!next.goal || !next.plan || !next.plan.steps.length) break
    const step = next.plan.steps[0]!
    const key = JSON.stringify(step) + JSON.stringify(heldCounts(bot))
    if (key === lastKey) { failed.push(`no progress on: ${describeStep(step)}`); break }
    lastKey = key
    const stop = await o.before?.(step, next.plan)
    if (stop) { stopped = stop; break }
    o.log?.debug('requirement step', { goal: next.goal, step: describeStep(step), plan: next.plan.text })
    const r = await runReqStep(run, step)
    if (r.ok) { if (step.do === 'relocate') noteRelocated(agent); done.push(r.message); continue }
    failed.push(`${describeStep(step)} failed: ${r.message}`)
    need = (r.data as { need?: string } | undefined)?.need ?? need
    // a remembered animal spot with nothing there: forget it
    if (step.do === 'hunt' && step.at && step.place?.startsWith('the animal spot')) { try { forgetEmptySpot(agent, 'animals', step.at as never) } catch {} }
    const src = stepSource(step)
    if (src) avoid(agent, src, s.avoidMinutes)
    if (!src || failed.length >= 3) break
  }
  const after = planNext(bot, agent, goals, s, o)
  const met = !after.goal && !after.skipped.length
  const skipped = after.skipped.map(k => `${k.goal}: ${k.why}`)
  const summary = [
    done.length ? done.join('; ') : '',
    failed.length ? failed.join('; ') : '',
    stopped ?? '',
    after.goal && after.plan ? `next for ${after.goal}: ${describeStep(after.plan.steps[0]!)}` : '',
    skipped.length ? `can't now: ${skipped.join('; ')}` : ''
  ].filter(Boolean).join('; ')
  const data = { done: done.length, failed: failed.length, met, next: after.goal, skipped: after.skipped, steps: after.plan?.steps ?? [], ...(need ? { need } : {}), ...(stopped ? { stopped } : {}) }
  if (met) return ok(summary || `${goalNames(goals)}: already there`, data)
  return done.length ? ok(summary, data) : fail(summary || `nothing I can do for ${goalNames(goals)} now`, data)
}

export const obtainAction = defineAction({
  name: 'obtain',
  description: 'Get something by working out what it takes from what is around and doing the steps: my chests, crafting (with the table and ' +
    'sticks it needs), chopping, mining (making the pickaxe first), smelting (furnace and fuel), hunting, shearing, fishing or a farm. ' +
    'Takes an item (iron_pickaxe, white_bed, bread) or a goal: weapon, food, bed, pickaxe, shelter, stone_tools, iron_pickaxe, iron_tools, ' +
    'shield, iron_armour, bucket. When something is missing it says what and why; plan_only explains the plan without doing it.',
  params: z.object({
    goal: z.string().min(1).max(40).describe('an item name or a goal (weapon, food, bed, shield, ...)'),
    plan_only: z.boolean().default(false).describe('only say the plan'),
    max_steps: z.number().int().min(1).max(60).optional().describe('steps at most (default requirements.maxSteps)')
  }),
  capabilities: ['craft'],
  longRunning: true,
  async run (ctx, p) {
    const { bot, agent } = ctx
    if (!goalNamed(p.goal)) return fail(`I don't know "${p.goal}"`)
    if (p.plan_only) {
      const n = planNext(bot, agent, [p.goal])
      if (!n.goal) return n.skipped.length ? fail(`can't: ${n.skipped.map(k => k.why).join('; ')}`, { skipped: n.skipped }) : ok(`${p.goal}: already there`)
      return ok(n.plan!.text, { steps: n.plan!.steps, cost: n.plan!.cost })
    }
    return meetRequirements(bot, agent, inlineRunner(ctx), [p.goal], { ...(p.max_steps ? { maxSteps: p.max_steps } : {}), log: ctx.log })
  }
})
