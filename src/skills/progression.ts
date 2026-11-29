// Tool progression: wood -> stone -> iron -> diamond, the way a quick player does it.
// upgradeGoals() is the order (pure, unit tested): a wooden pickaxe, a sword, stone tools, the
// iron chain (pickaxe, bucket, shield, armour, the other tools), diamond. How to get each one
// (wood, cobblestone, a table, a furnace, ore, fuel, charcoal, its chests) is the requirements
// planner's (requirePlan.ts), the same planner every other "missing X" goes through.
// gather_materials, collect and big chops call autoUpgrade() first, which only does the cheap
// steps (stone tools cost 3 cobblestone and 2 sticks once a wooden pickaxe exists).
import type { ActionContext, ActionResult } from '../core/index.ts'
import { defineSkill, defineAction, z, ok, fail, checkAborted, needsSurvival, goals } from '../core/index.ts'
import { TOOL_SHAPE, toolTier, inventoryCounts, plankUnits, type ToolKind, type Tier } from './toolkit.ts'
import { smeltItem } from './crafting.ts'
import { equipGear } from './gear.ts'
import { mineStone, miningState, type MiningState } from './mining.ts'
import { notReadyText, shieldWouldDo } from './minePlan.ts'
import { creativeGet } from './mods.ts'
import { loadBlueprints } from './blueprint.ts'
import { chooseWallMaterial, PLANKS_PER_TREE } from './efficiency.ts'
import { actionTrip, isTurnBack } from './trip.ts'
import { digMineAction } from './stairMine.ts'
import { getPlaces, setPlace, getHome, sameDimension } from './navigation.ts'
import { gotoWithin, vec } from './world.ts'
import { baseAnchored } from '../core/baseAnchored.ts'
import { toolsOf, article, nextRequirement, describeStep, type Goal, type PlanOptions, type ReqWorld, type Knowledge, type NextRequirement, type ReqPlan, type ReqStep } from './requirePlan.ts'
import { meetRequirements, inlineRunner, obtainAction, type ActRunner } from './requirements.ts'
import { TIER_RANK as TIERS_BY_RANK } from './tiers.ts'

export type UpTo = 'stone' | 'iron' | 'diamond'
const TIER_RANK: Record<string, number> = { none: 0, ...TIERS_BY_RANK }
const STONE_HEADS = ['cobblestone', 'cobbled_deepslate', 'blackstone']
export const ARMOUR: Record<string, number> = { iron_helmet: 5, iron_chestplate: 8, iron_leggings: 7, iron_boots: 4 }
/** The order iron armour is made in: the most protection per ingot first. */
export const ARMOUR_ORDER = ['iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots'] as const
const GOOD_ARMOUR = /^(iron|diamond|netherite)_(helmet|chestplate|leggings|boots)$/

export interface UpgradeOptions {
  /** Highest tier to aim for. Default iron. */
  upTo?: UpTo
  /** Tool kinds to keep upgraded, in order. Default pickaxe, sword, axe, shovel. */
  kinds?: ToolKind[]
  /** Also make iron armour (chestplate, leggings, helmet, boots). Default false. */
  armour?: boolean
  /** A bucket right after the iron pickaxe (water for a farm, the water clutch). Default false. */
  bucket?: boolean
  /** Something wants the bucket now (the blackboard need `bucket`): it goes first. Default false. */
  bucketFirst?: boolean
  /** A shield after the bucket. Default false. */
  shield?: boolean
  /** No iron ore in sight: dig a staircase and strip to look for some. Default false. */
  prospect?: boolean
  /** Safe mining readiness (settings.mining): not ready means no prospecting and no deep ore; shieldFirst turns the first iron ingot into a shield. */
  mining?: { ready: boolean, shieldFirst?: boolean }
}

// the sword right after the pickaxe: combat (techniques, defend, bodyguard) assumes one
const DEFAULT_KINDS: ToolKind[] = ['pickaxe', 'sword', 'axe', 'shovel']

/** Best tier held for a kind ('none' if no tool). */
export function heldTier (inv: Record<string, number>, kind: ToolKind): Tier | 'none' {
  let best = 0
  for (const [k, v] of Object.entries(inv)) if (v > 0) best = Math.max(best, toolTier(k, kind))
  return (Object.keys(TIER_RANK).find(t => TIER_RANK[t] === best) ?? 'none') as Tier | 'none'
}

const count = (inv: Record<string, number>, names: string[]) => names.reduce((n, k) => n + (inv[k] ?? 0), 0)
const fuelItems = (inv: Record<string, number>) => (inv.coal ?? 0) + (inv.charcoal ?? 0)
const logCount = (inv: Record<string, number>) => Object.entries(inv).reduce((n, [k, v]) => n + (/_(log|wood|stem|hyphae)$/.test(k) && !k.startsWith('stripped_') ? v : 0), 0)

const tierGoal = (kind: ToolKind, tier: Tier): Goal => ({ name: `${tier}_${kind}`, needs: [{ anyOf: toolsOf(kind, tier), label: `${article(tier)} ${tier} ${kind} or better` }] })
const SHIELD: Goal = { name: 'shield', needs: [{ item: 'shield' }] }
const BUCKETS = ['bucket', 'water_bucket', 'lava_bucket', 'powder_snow_bucket']

/**
 * The tool and gear goals still ahead, in order. Pure. A wooden pickaxe first (everything else
 * needs one); a wooden sword while there is no cobblestone for a stone one (fighting with fists
 * is what the bot did live); stone for every kind below stone; under safe mining a shield first
 * when it closes the gear gap; the iron chain (ironChain); diamond tools when aiming that high.
 * In creative and spectator there is nothing to plan.
 */
export function upgradeGoals (inv: Record<string, number>, opts: UpgradeOptions = {}): Goal[] {
  const upTo = opts.upTo ?? 'iron'
  const kinds = opts.kinds ?? DEFAULT_KINDS
  const rank = (k: ToolKind) => TIER_RANK[heldTier(inv, k)]!
  const out: Goal[] = []
  if (rank('pickaxe') === 0) out.push(tierGoal('pickaxe', 'wooden'))
  if (kinds.includes('sword') && rank('sword') === 0 && count(inv, STONE_HEADS) < TOOL_SHAPE.sword.head) out.push(tierGoal('sword', 'wooden'))
  for (const k of kinds) if (rank(k) < 2) out.push(tierGoal(k, 'stone'))
  if (upTo === 'stone') return out
  if (opts.mining?.shieldFirst && !inv.shield) out.push(SHIELD)
  for (const w of ironChain(inv, kinds, opts)) {
    if (w.kind === 'armour') {
      const slot = w.item.split('_')[1]!
      out.push({ name: w.item, needs: [{ anyOf: ['iron', 'diamond', 'netherite'].map(t => `${t}_${slot}`), label: `an iron ${slot} or better` }] })
    } else if (w.item === 'bucket') out.push({ name: 'bucket', needs: [{ anyOf: BUCKETS, label: 'a bucket' }] })
    else if (w.item === 'shield') { if (!out.includes(SHIELD)) out.push(SHIELD) } else out.push(tierGoal(w.kind as ToolKind, 'iron'))
  }
  if (upTo === 'diamond') for (const k of kinds) if (rank(k) < 4) out.push(tierGoal(k, 'diamond'))
  return out
}

/** Planner options for upgrades: diamonds only from ore in sight or diamonds held, never dug for. */
export const UPGRADE_PLAN: PlanOptions = { searchCost: { 'ore:diamond': -1 } }

/** The next upgrade goal and its plan from a world snapshot. Pure. */
export function nextUpgrade (w: ReqWorld, kb: Knowledge, opts: UpgradeOptions = {}): NextRequirement {
  return nextRequirement(upgradeGoals(w.inv, opts), w, kb, UPGRADE_PLAN)
}

/** A plan of cheap steps only: crafting, and a few cobblestone (autoUpgrade). */
export function cheapPlan (p: ReqPlan): boolean {
  return p.steps.every(s => s.do === 'craft' || (s.do === 'mine' && /^(stone|deepslate)$/.test(s.block) && s.blocks <= 20))
}

/** One thing the iron chain still wants: what, the ingots it takes, and how it is crafted. */
export interface IronWant { item: string, ingots: number, kind: ToolKind | 'armour' | 'item' }

/** Whether an armour slot is covered by an iron-or-better piece held or worn. */
function slotCovered (inv: Record<string, number>, piece: string): boolean {
  const slot = piece.split('_')[1]!
  return Object.keys(inv).some(k => (inv[k] ?? 0) > 0 && GOOD_ARMOUR.test(k) && k.endsWith(`_${slot}`))
}

/**
 * What the iron tier still wants, in the order it is made. Pure. The iron pickaxe first (it
 * mines diamonds and is the tool the mine wears out), then a bucket (water for a farm where the
 * water froze, the water clutch), a shield, armour by protection per ingot (chestplate, leggings,
 * helmet, boots), then the other tool kinds (sword, axe, shovel). With `bucketFirst` (something
 * needs water now) the bucket goes before the pickaxe. Items held or worn are left out; a water
 * or lava bucket counts as a bucket, any iron-or-better piece counts for its slot.
 */
export function ironChain (inv: Record<string, number>, kinds: readonly ToolKind[] = DEFAULT_KINDS, opts: Pick<UpgradeOptions, 'armour' | 'bucket' | 'bucketFirst' | 'shield'> = {}): IronWant[] {
  const below = kinds.filter(k => TIER_RANK[heldTier(inv, k)]! < 3)
  const out: IronWant[] = []
  const tool = (k: ToolKind): IronWant => ({ item: `iron_${k}`, ingots: TOOL_SHAPE[k].head, kind: k })
  const hasBucket = (inv.bucket ?? 0) + (inv.water_bucket ?? 0) + (inv.lava_bucket ?? 0) + (inv.powder_snow_bucket ?? 0) > 0
  const bucket: IronWant | null = (opts.bucket || opts.bucketFirst) && !hasBucket ? { item: 'bucket', ingots: 3, kind: 'item' } : null
  if (bucket && opts.bucketFirst) out.push(bucket)
  if (below.includes('pickaxe')) out.push(tool('pickaxe'))
  if (bucket && !opts.bucketFirst) out.push(bucket)
  if (opts.shield && !inv.shield) out.push({ item: 'shield', ingots: 1, kind: 'item' })
  if (opts.armour) for (const a of ARMOUR_ORDER) if (!slotCovered(inv, a)) out.push({ item: a, ingots: ARMOUR[a]!, kind: 'armour' })
  for (const k of below) if (k !== 'pickaxe') out.push(tool(k))
  return out
}

/** Iron ingots the rest of the chain takes. */
export function chainIngots (chain: readonly IronWant[]): number {
  return chain.reduce((n, w) => n + w.ingots, 0)
}

type Ctx = Pick<ActionContext, 'bot' | 'agent' | 'signal' | 'log'>

/** The place name of the furnace it put down (navigation places), used again for smelting. */
export const FURNACE_PLACE = 'furnace'
// its furnace is at the base
baseAnchored({ places: [FURNACE_PLACE] })
const FURNACE_NEAR = 32
const FURNACE_WALK = 128

/**
 * Before smelting with no furnace within 32 blocks: walk to the furnace it remembers (within 128
 * blocks, and still there when loaded), else home when it is within 128, so a new furnace goes
 * down by home instead of at the bottom of a mine. Quiet on failure: smelting then works with
 * what is here.
 */
async function toFurnace (ctx: Ctx): Promise<void> {
  const { bot, agent, signal } = ctx
  const id = bot.registry.blocksByName.furnace?.id
  if (id === undefined || bot.findBlock({ matching: id, maxDistance: FURNACE_NEAR })) return
  const pos = bot.entity.position
  const near = (p: { x: number, y: number, z: number, dimension?: string }) => sameDimension(bot, p) && Math.hypot(p.x - pos.x, p.y - pos.y, p.z - pos.z) <= FURNACE_WALK
  const known = getPlaces(agent)[FURNACE_PLACE]
  const home = getHome(agent)
  const target = known && near(known) ? known : home && near(home) && Math.hypot(home.x - pos.x, home.z - pos.z) > 8 ? home : null
  if (!target) return
  await gotoWithin(bot, new goals.GoalNear(target.x, target.y, target.z, 3), signal, 60_000).catch(e => { checkAborted(signal); ctx.log.debug('smelt: could not walk to the furnace', { error: (e as Error).message }) })
  if (known && target === known) {
    const b = bot.blockAt(vec(bot, known.x, known.y, known.z))
    if (b && b.name !== 'furnace' && b.name !== 'lit_furnace') setPlace(agent, FURNACE_PLACE, null)
  }
}

/** The planner's view of safe mining: ready, and whether a shield would close the gear gap. Ready when safe mining is off. */
export function miningGate (m: MiningState, safe = true): { ready: boolean, shieldFirst: boolean } {
  if (!safe || !m.s.safe) return { ready: true, shieldFirst: false }
  return { ready: m.readiness.ready, shieldFirst: shieldWouldDo(m.kit, m.s) }
}

export interface UpgradeRun extends UpgradeOptions {
  /** Apply safe mining (settings.mining). Default true. */
  safe?: boolean
  /** Only cheap steps (see isCheapStep). */
  cheapOnly?: boolean
  /** Most steps in one go. Default 12. */
  maxSteps?: number
  /** Before going for ore (an ore trip): pantry top-up, weapon, health, and the trip budget (skills/trip.ts). Null = go, else why not. */
  beginTrip? (): Promise<string | null>
}

/** Bots inside upgradeTools now (the steps it runs call autoUpgrade again: collect, chop_tree). */
const upgrading = new WeakSet<object>()

/** Runs planned steps inline; smelting goes to the furnace by home first and remembers one it puts down. */
function upgradeRunner (ctx: Ctx): ActRunner {
  const inline = inlineRunner(ctx as ActionContext)
  return async (name, p) => {
    if (name !== 'smelt') return inline(name, p)
    const { bot, signal, log } = ctx
    await toFurnace(ctx)
    const r = await smeltItem(bot, signal, log, String(p.item), Number(p.count ?? 1), typeof p.fuel === 'string' ? p.fuel : undefined)
    const placed = (r.data as { placed?: { x: number, y: number, z: number } } | undefined)?.placed
    if (placed) setPlace(ctx.agent, FURNACE_PLACE, { ...placed, ...(bot.game?.dimension ? { dimension: bot.game.dimension } : {}) })
    return r
  }
}

const isOreStep = (s: ReqStep) => s.do === 'mine' && /_ore$/.test(s.block)

/**
 * Works through upgradeGoals with the requirements planner: plan, run a step, plan again, until
 * nothing is left, a step fails or makes no progress. Before going for ore it starts the ore
 * trip (beginTrip). Not fit to go underground (safe mining) it says so and what to fix instead of
 * "nothing to do". Reports every step truthfully.
 */
export async function upgradeTools (ctx: Ctx, opts: UpgradeRun = {}): Promise<ActionResult> {
  const { bot, agent } = ctx
  const kinds = opts.kinds ?? DEFAULT_KINDS
  const upTo = opts.upTo ?? 'iron'
  if (bot.game?.gameMode === 'spectator') return ok('nothing to upgrade in spectator mode')
  if (bot.game?.gameMode === 'creative') {
    const took: string[] = []
    for (const kind of kinds) {
      if (TIER_RANK[heldTier(inventoryCounts(bot), kind)]! >= TIER_RANK[upTo]!) continue
      const r = await creativeGet.run(ctx as ActionContext, { item: `${upTo}_${kind}`, count: 1 })
      if (r && typeof r === 'object' && r.ok) took.push(`${upTo}_${kind}`)
    }
    return ok(took.length ? `took ${took.join(', ')} from the creative menu` : 'nothing to upgrade right now')
  }
  const before = toolSummary(inventoryCounts(bot), kinds)
  const safe = opts.safe !== false
  let tripTried = false
  let tripRefused: string | null = null
  const run = () => meetRequirements(bot, agent, upgradeRunner(ctx), w => upgradeGoals(w.inv, { ...opts, mining: miningGate(miningState(bot, agent.settings), safe) }), {
    maxSteps: opts.maxSteps ?? 12,
    log: ctx.log,
    world: { safe, prospect: opts.prospect !== false },
    plan: UPGRADE_PLAN,
    before: async (step, plan) => {
      if (opts.cheapOnly && !cheapPlan(plan)) return `next would be to ${describeStep(step)}`
      if (isOreStep(step) && opts.beginTrip && !tripTried) {
        tripTried = true
        const why = await opts.beginTrip()
        if (why) { tripRefused = why; return `would ${describeStep(step)}, but ${why}` }
      }
      return null
    }
  })
  upgrading.add(bot)
  let r: ActionResult
  try {
    r = await run()
    // short of food for the mine: the trip preparation tops up from the pantry, then once more
    const m = miningState(bot, agent.settings)
    const notReadyNow = () => safe && m.s.safe && !m.readiness.ready && ((r.data as { skipped?: { why: string }[] } | undefined)?.skipped ?? []).some(k => /not ready to mine/.test(k.why))
    if (notReadyNow() && m.readiness.need === 'food' && opts.beginTrip && !tripTried) {
      tripTried = true
      if (!await opts.beginTrip()) r = await run()
    }
  } finally {
    upgrading.delete(bot)
  }
  const d = (r.data ?? {}) as { done?: number, need?: string, skipped?: { why: string }[] }
  const m = miningState(bot, agent.settings)
  const notReady = !!tripRefused || (safe && m.s.safe && !m.readiness.ready && (d.skipped ?? []).some(k => /not ready to mine/.test(k.why)))
  if (d.done) await equipGear(bot).catch(() => [])
  const after = toolSummary(inventoryCounts(bot), kinds)
  const changed = after !== before
  const note = notReady && !tripRefused ? `${notReadyText(m.readiness)}; ` : ''
  const msg = `${note}${r.message}; tools: ${after}`
  const need = d.need ?? (notReady ? m.readiness.need : undefined)
  const data = { changed, tools: after, ...(notReady ? { notReady: true } : {}), ...(need ? { need } : {}) }
  if (notReady && !d.done) return fail(msg, data)
  return r.ok ? ok(msg, data) : fail(msg, data)
}

export function toolSummary (inv: Record<string, number>, kinds: ToolKind[] = DEFAULT_KINDS): string {
  return kinds.map(k => `${heldTier(inv, k)} ${k}`).join(', ')
}

/**
 * Called before long gathers: does only the cheap upgrades (stone tools from a few cobblestone
 * once a wooden pickaxe exists). Returns a short note for the caller's report, '' if nothing changed.
 */
export async function autoUpgrade (ctx: Ctx, opts: UpgradeRun = {}): Promise<string> {
  if (!needsSurvival(ctx.bot) || !ctx.agent.canDig || upgrading.has(ctx.bot)) return ''
  const inv = inventoryCounts(ctx.bot)
  if (TIER_RANK[heldTier(inv, 'pickaxe')]! === 0) return '' // nothing cheap before the first pickaxe
  // stone always (a few cobblestone); iron only when the iron is already in hand
  const upTo: UpTo = inv.iron_ingot || inv.raw_iron ? 'iron' : 'stone'
  const r = await upgradeTools(ctx, { upTo, ...opts, cheapOnly: true, prospect: false, maxSteps: 8 }).catch(e => { checkAborted(ctx.signal); return fail((e as Error).message) })
  return (r.data as { changed?: boolean } | undefined)?.changed ? `upgraded tools (${(r.data as { tools: string }).tools}), ` : ''
}

const upgradeAction = defineAction({
  name: 'upgrade_tools',
  description: 'Upgrade tools as far as possible right now: wooden pickaxe -> stone tools (mines the cobblestone) -> furnace from 8 cobblestone -> ' +
    'smelt iron (coal, or charcoal made from logs) -> iron tools -> diamond tools if it has diamonds. Covers pickaxe, sword, axe and shovel, armour optionally. ' +
    'Stops at the best tier it can reach and says what is missing (e.g. no iron ore seen). Safe mining: without a weapon, food (and a shield or armour if mining.gear asks) ' +
    'it only takes ore near the surface and says "not ready to mine: ..." instead of going into caves. In creative it just takes the tools.',
  params: z.object({
    up_to: z.enum(['stone', 'iron', 'diamond']).default('iron').describe('highest tier to aim for'),
    armour: z.boolean().default(false).describe('also make iron armour (chestplate, leggings, helmet, boots) after the iron pickaxe'),
    bucket: z.boolean().default(false).describe('also make a bucket right after the iron pickaxe'),
    shield: z.boolean().default(false).describe('also make a shield (1 iron ingot, 6 planks) after the bucket'),
    kinds: z.array(z.enum(['pickaxe', 'axe', 'shovel', 'sword', 'hoe'])).optional().describe('tool kinds to upgrade; default pickaxe, sword, axe, shovel'),
    prospect: z.boolean().default(true).describe('when no iron ore is in sight, dig a staircase and strip mine to look for some'),
    safe: z.boolean().default(true).describe('safe mining (settings.mining): only go deeper than mining.safeDepth with a weapon, food and the gear it asks for; avoid caves, light tunnels, climb out when losing underground')
  }),
  longRunning: true,
  async run (ctx, { up_to, armour, bucket, shield, kinds, prospect, safe }) {
    // going for ore is a trip: pantry food, a weapon and health first, home when food or daylight runs short
    const trip = actionTrip(ctx, { purpose: 'an ore trip', kind: 'ore' })
    try {
      return await trip.finish(await upgradeTools(ctx, { upTo: up_to, armour, bucket, shield, kinds, prospect, safe, maxSteps: 30, beginTrip: () => trip.begin() }))
    } catch (e) {
      if (isTurnBack(e)) return trip.finish(fail(e.message))
      throw e
    } finally {
      trip.end()
    }
  }
})

export const progressionSkill = () => defineSkill({
  name: 'progression',
  capabilities: ['move', 'dig', 'craft'],
  description: 'Tool progression: stone, iron and diamond tools.',
  actions: [upgradeAction, digMineAction, obtainAction],
  observe: (_agent, bot) => ({ tools: toolSummary(inventoryCounts(bot)) })
})

// ------------------------------------------------------------------ stone and build material

/**
 * Gets `n` cobblestone the quick way: with only a wooden pickaxe it mines just enough for
 * stone tools first, upgrades, then strip-mines the rest with the stone pickaxe.
 */
export async function gatherStone (ctx: Ctx, n: number): Promise<ActionResult> {
  const notes: string[] = []
  const start = inventoryCounts(ctx.bot).cobblestone ?? 0
  if (TIER_RANK[heldTier(inventoryCounts(ctx.bot), 'pickaxe')]! < 2 && needsSurvival(ctx.bot)) {
    const first = await mineStone(ctx, Math.min(n, 3), { returnUp: false })
    notes.push(first.message)
    if (!first.ok) return fail(first.message)
    const up = await autoUpgrade(ctx)
    if (up) notes.push(up.replace(/, $/, ''))
  }
  const left = n - ((inventoryCounts(ctx.bot).cobblestone ?? 0) - start)
  if (left > 0) {
    const r = await mineStone(ctx, left)
    notes.push(r.message)
  }
  const got = (inventoryCounts(ctx.bot).cobblestone ?? 0) - start
  return got > 0 || n <= 0 ? ok(notes.join('; '), { got }) : fail(notes.join('; '))
}

/**
 * For a template whose material role takes both planks and cobblestone (fortress walls),
 * picks the cheaper one here. Returns null when the template has no such role. Planks come
 * back as `material: undefined` (any planks count).
 */
export function pickBuildMaterial (ctx: Pick<ActionContext, 'bot'>, template: string): { material: string | undefined, why: string } | null {
  const bp = loadBlueprints().blueprints.get(template)
  if (!bp) return null
  const role = Object.entries(bp.roles).find(([, r]) => r.material)
  if (!role) return null
  const accept = new RegExp(role[1].accept ?? `^${role[1].default}$`)
  if (!accept.test('cobblestone') || !accept.test('oak_planks')) return null
  const need = bp.cells.filter(c => c.role === role[0]).length
  const { bot } = ctx
  const inv = inventoryCounts(bot)
  const logIds = Object.values(bot.registry.blocksByName).filter(b => /_log$/.test(b.name) && !b.name.startsWith('stripped_')).map(b => b.id)
  // distinct trunks within 32 blocks (one log per column)
  const trunks = new Set(bot.findBlocks({ matching: logIds, maxDistance: 32, count: 600 }).map(p => `${p.x},${p.z}`)).size
  const stoneIds = ['stone', 'deepslate'].map(n => bot.registry.blocksByName[n]?.id).filter((x): x is number => x !== undefined)
  const w = {
    need,
    planks: plankUnits(inv),
    cobble: count(inv, STONE_HEADS),
    trees: trunks,
    stone: bot.findBlocks({ matching: stoneIds, maxDistance: 32, count: 1 }).length > 0,
    pickaxe: heldTier(inv, 'pickaxe') !== 'none' || plankUnits(inv) >= 5
  }
  const m = chooseWallMaterial(w)
  const why = m === 'cobblestone'
    ? `cobblestone ${role[0]}s: ${w.cobble >= need ? 'already have it' : w.trees * PLANKS_PER_TREE < need ? `only ${w.trees} trees around` : 'quicker to strip-mine than to fell trees'}`
    : `planks ${role[0]}s: ${w.planks >= need ? 'already have them' : !w.stone ? 'no stone around' : !w.pickaxe ? 'no pickaxe yet' : 'plenty of trees'}`
  return { material: m === 'cobblestone' ? 'cobblestone' : undefined, why }
}
