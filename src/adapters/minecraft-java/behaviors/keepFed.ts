// keep_fed: when hungry (or hurt and too hungry to heal) it eats what it carries, cooks raw food
// first when it can, and with nothing to eat asks the requirements planner for food (goal `food`:
// its chests, baking, ripe crops at its farm or a village, remembered animal spots and the
// profile's food places, hunting, fishing, berries and kelp, a farm; searching wider and starting
// over when it has been starving at home a while, see requirePlan.ts). Between meals it does the
// farm chores (farmChore: tend and grow its farm, gather seeds, start a farm, breed near home).
import { needsSurvival } from '../../../core/index.ts'
import type { Bot } from 'mineflayer'
import { z, type Agent, type ActionResult } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { getHome, getPlaces, sameDimension } from '../../../skills/navigation.ts'
import type { BehaviorContext } from '../../../brains/npc/index.ts'
import { bestFood } from '../../../skills/survival.ts'
import { HUNTABLE } from '../../../skills/combat.ts'
import { animalsAround, getFarms, nearestFarm, farmWorkFor, breakableGrass, type Farm } from '../../../skills/food.ts'
import { seedCount, breedPlan, foodDanger, farmChore, chorePause, BREED_FOOD, type FoodChore, type ChoreWorld } from '../../../skills/foodPlan.ts'
import { farmWorkCount, type FarmWork } from '../../../skills/farmPlan.ts'
import { inDangerZone } from '../../../skills/food-danger.ts'
import { rangedSituation } from '../../../skills/ranged.ts'
import { safetyNow } from '../../../skills/safety.ts'
import { chestView, chestTotals } from '../../../skills/containers.ts'
import { hostilesNear } from './util.ts'
import { helpDesk } from '../../../brains/npc/help.ts'
import { tripRun } from './trip.ts'
import { meetRequirements, planNext, noteStarving, type ActRunner, type WorldOptions } from '../../../skills/requirements.ts'
import { SMELT, type Goal, type ReqPlace } from '../../../skills/requirePlan.ts'
import { runtimeFor } from '../../../brains/behaviors/actions.ts'
import { startingOver } from '../../../skills/startOver.ts'
import { nightThatEnds } from '../../../skills/daylight.ts'

/** Raw foods that are fine to eat uncooked in a pinch (raw chicken can poison). */
const SAFE_RAW = new Set(['beef', 'porkchop', 'mutton', 'rabbit', 'cod', 'salmon', 'potato'])
/** Raw food -> what cooking makes of it. */
const COOKED: Record<string, string> = Object.fromEntries(Object.entries(SMELT).filter(([out]) => /^(cooked_|baked_|dried_)/.test(out)).map(([out, [raw]]) => [raw!, out]))
const BAD = new Set(['rotten_flesh', 'spider_eye', 'poisonous_potato', 'pufferfish', 'suspicious_stew', 'chorus_fruit'])

/** keep_fed's score while starving between tries: above chores (chop_wood_loop 38, stay_safe's hold 40), below stay_safe's night trip home (48+). */
export const STARVING_HOLD_SCORE = 45

/** Starving (food at or below 6): keep_fed holds the body between tries instead of chores. */
export function starvingHold (food: number, health: number, o: { below: number, healBelow: number }): boolean {
  return food <= 6 && isHungry(food, health, o)
}

/** Whether keep_fed wants to run at this food/health level. */
export function isHungry (food: number, health: number, o: { below: number, healBelow: number }): boolean {
  return food < o.below || (health < o.healBelow && food < 18)
}

function isFood (bot: Bot, name: string): boolean {
  const foods = (bot.registry as any).foodsByName ?? {}
  return !!foods[name] && !BAD.has(name)
}

/** What it carries: ready food to eat, only raw food (cook it, or eat it raw), or nothing. Pure. */
export function carriedFood (inv: Record<string, number>, isEdible: (n: string) => boolean): 'eat' | 'cook' | null {
  const have = Object.keys(inv).filter(n => (inv[n] ?? 0) > 0 && isEdible(n))
  if (have.some(n => !COOKED[n])) return 'eat'
  return have.length ? 'cook' : null
}

const options = z.object({
  below: z.number().min(1).max(20).default(14).describe('look for food when the food bar is below this (reflexes eat at 15 when food is carried)'),
  healBelow: z.number().min(0).max(20).default(14).describe('also look for food when health is below this and food is too low to heal (<18)'),
  until: z.number().min(1).max(20).default(18).describe('keep eating until the food bar reaches this'),
  chests: z.boolean().default(true).describe('take food from its own chests'),
  harvest: z.boolean().default(true).describe('harvest ripe crops on its own farms, village farms and the food places below'),
  hunt: z.boolean().default(true).describe('hunt passive animals (adults only, sparing 2 of each kind; never pets, named, tamed or leashed animals)'),
  animals: z.array(z.enum(HUNTABLE)).default([...HUNTABLE]).describe('animals it may hunt'),
  cook: z.boolean().default(true).describe('cook raw meat and potatoes when a furnace and fuel are around or can be made'),
  eatRaw: z.boolean().default(true).describe('eat raw meat when cooking is not possible (never raw chicken)'),
  fish: z.boolean().default(true).describe('fish at open water when it has a fishing rod or can make one'),
  scout: z.boolean().default(true).describe('search out of sight for animals (find_food) when nothing is closer'),
  searchRadius: z.number().min(32).max(1024).default(250).describe('how far a search for animals goes, blocks (starving at home a while: settings starve.wideRadius)'),
  foodPoints: z.number().min(1).max(40).default(8).describe('food points to get beyond what eating up to `until` takes, so the next meal is carried'),
  foodPlaces: z.array(z.object({
    name: z.string().optional().describe('label for logs and chat'),
    place: z.string().optional().describe('a remembered place name (e.g. farm:1) instead of coordinates'),
    x: z.number().optional(),
    y: z.number().optional(),
    z: z.number().optional(),
    dim: z.string().optional(),
    crops: z.array(z.string()).optional().describe('what grows there (wheat, carrots, potatoes)'),
    animals: z.array(z.string()).optional().describe('animals kept there (cow, sheep, pig, chicken)')
  })).default([]).describe('known farms, villages and pens to go to for food; walked to by day as a trip'),
  startFarm: z.boolean().default(true).describe('start a farm near home between meals once it has the seeds (gathered from grass or its chests)'),
  minSeeds: z.number().int().min(1).max(64).default(8).describe('seeds to have before starting a farm'),
  growFarm: z.boolean().default(true).describe('between meals (and when food is not urgent) start, tend and grow its farm: replant, re-till, add cells'),
  farmSize: z.number().int().min(3).max(9).default(9).describe('side of the square its farm grows towards around the water block'),
  seedReserve: z.number().int().min(0).max(32).default(4).describe('seeds kept for replanting: the farm only grows with seeds beyond these'),
  farmAbove: z.number().min(1).max(20).default(14).describe('food at or above this is not urgent: farm chores may run'),
  seedRange: z.number().min(8).max(128).default(96).describe('how far to look for grass to break for seeds (it works outwards patch by patch)'),
  seedMinutes: z.number().min(1).max(10).default(4).describe('how long one seed-gathering run may break grass before it stops'),
  breed: z.boolean().default(true).describe('breed animals near home between meals when it has their food (wheat: cows, sheep; seeds: chickens; carrots: pigs)'),
  eatRottenAt: z.number().min(0).max(20).default(6).describe('food at or below this with nothing better to get: eat rotten flesh (0 = never)'),
  report: z.boolean().default(true).describe('when food is critical (6 or less) and nothing can be planned, tell the owner why and what would help (through the help desk, at most hourly)')
})

type O = z.infer<typeof options>

/** Night, or a thunderstorm (mobs spawn): the same test stay_safe uses. */
/** Night or thunder; a night with the clock stopped does not count (it never ends, so its chores would wait forever). */
const isNightTime = (bot: Bot, agent?: Agent) => (bot as { thunderState?: number }).thunderState! > 0 || nightThatEnds(bot, agent)

const CROP_ITEM: Record<string, string> = { wheat: 'wheat', carrots: 'carrot', carrot: 'carrot', potatoes: 'potato', potato: 'potato', beetroots: 'beetroot', beetroot: 'beetroot' }

/** The profile's food places as places the planner knows (ripe crops, animals). A place with neither listed counts as a village farm. */
export function configuredFoodPlaces (agent: Agent, o: Pick<O, 'foodPlaces'>, from: { x: number, z: number }, dim?: string): ReqPlace[] {
  const places = getPlaces(agent)
  const out: ReqPlace[] = []
  for (const f of o.foodPlaces ?? []) {
    const named = f.place ? places[f.place.toLowerCase()] ?? places[f.place] : undefined
    const x = f.x ?? named?.x
    const z = f.z ?? named?.z
    if (x === undefined || z === undefined) continue
    const d = f.dim ?? named?.dimension
    if (d && dim && d !== dim) continue
    const at = { x, y: f.y ?? named?.y ?? 64, z }
    const label = f.name ?? f.place ?? `the food place at ${x} ${z}`
    const dist = Math.hypot(x - from.x, z - from.z)
    const crops = f.crops ?? (f.animals ? [] : ['wheat', 'carrots', 'potatoes'])
    for (const c of crops) if (CROP_ITEM[c]) out.push({ kind: 'crops', name: CROP_ITEM[c]!, at, dist, label })
    for (const a of f.animals ?? []) out.push({ kind: 'mob', name: a, at, dist, label })
  }
  return out
}

/** The shared danger signals (the safety planner taking cover from shooters, surrounded, hurt with mobs near, a remembered danger zone), or null. */
export function senseDanger (agent: Agent, bot: Bot): string | null {
  const pos = bot.entity.position
  const health = typeof bot.health === 'number' ? bot.health : 20
  let ranged = false
  try { ranged = rangedSituation(bot).active.length > 0 && safetyNow(bot, agent).option === 'cover' } catch {}
  return foodDanger({ ranged, close: hostilesNear(bot, pos, 6).length, near: hostilesNear(bot, pos, 10).length, health, inZone: inDangerZone(agent, pos) })
}

/** Its nearest farm's work when the farm is loaded and within `range`. */
function nearFarmWork (agent: Agent, bot: Bot, o: O, range: number): { farm: Farm, work: FarmWork } | null {
  const farm = nearestFarm(agent, bot)
  if (!farm) return null
  const pos = bot.entity.position
  if (Math.hypot(farm.x - pos.x, farm.z - pos.z) > range) return null
  const work = farmWorkFor(agent, bot, farm, { targetSize: o.farmSize, seedReserve: o.seedReserve })
  return work ? { farm, work } : null
}

/** Seeds it saw in its own and configured chests near home (0 without gather_seeds, which takes them). */
export function chestSeedCount (agent: Agent, bot: Bot): number {
  if (!agent.getAction('gather_seeds')) return 0
  try {
    const t = chestTotals(chestView(agent, bot))
    return Object.entries(t.has).filter(([k]) => /_seeds$/.test(k)).reduce((n, [, v]) => n + v, 0)
  } catch { return 0 }
}

/** Breeding is worth it here: near home (or no home), a pair, and their food (seeds kept back). */
function breedHere (agent: Agent, bot: Bot, inv: Record<string, number>, keepSeeds: number): boolean {
  if (!agent.getAction('breed')) return false
  const home = getHome(agent)
  const pos = bot.entity.position
  if (home && Math.hypot(home.x - pos.x, home.z - pos.z) > 64) return false
  return !!breedPlan(animalsAround(agent, bot, pos, 24, Object.keys(BREED_FOOD)).adults, inv, { keepSeeds })
}

function invOf (bot: Bot): Record<string, number> {
  const inv: Record<string, number> = {}
  for (const i of bot.inventory.items()) inv[i.name] = (inv[i.name] ?? 0) + i.count
  return inv
}

/** What keep_fed remembers between runs: when each chore may run again. */
const MEMORY_KEY = 'keepFed.chores'
type Paused = Partial<Record<FoodChore, number>>
const pausedOf = (agent: Agent): Paused => agent.storage?.get<Paused>(MEMORY_KEY, {}) ?? {}

/** Reads what the between-meals chores need into a ChoreWorld. */
export function senseChores (agent: Agent, bot: Bot, o: O): ChoreWorld {
  const pos = bot.entity.position
  const inv = invOf(bot)
  const farm = nearestFarm(agent, bot)
  const near = farm && agent.getAction('tend_farm') ? nearFarmWork(agent, bot, o, 128) : null
  // grass it may break near the bot: around a worked base the closest grass is often further than 32 blocks, and often protected
  const grass = !!agent.canDig && !!agent.getAction('gather_seeds') && !!bot.findBlocks && breakableGrass(agent, bot, o.seedRange ?? 96).length > 0
  return {
    food: typeof bot.food === 'number' ? bot.food : 20,
    night: isNightTime(bot, agent),
    danger: !!senseDanger(agent, bot),
    hasFarm: getFarms(agent).some(f => !f.dim || f.dim === bot.game?.dimension),
    canStartFarm: !!agent.getAction('start_farm') && !!agent.canDig,
    seeds: seedCount(inv),
    grass,
    chestSeeds: chestSeedCount(agent, bot),
    farmDistance: farm ? Math.round(Math.hypot(farm.x - pos.x, farm.z - pos.z)) : null,
    farmWork: near ? farmWorkCount(near.work) : 0,
    farmSeedsWanted: near?.work.seedsWanted ?? 0,
    farmSize: near?.work.size ?? farm?.size ?? 0,
    farmTarget: o.farmSize,
    canBreed: o.breed && breedHere(agent, bot, inv, o.minSeeds),
    paused: pausedOf(agent),
    now: Date.now()
  }
}

async function doChore (ctx: BehaviorContext, chore: FoodChore, o: O): Promise<ActionResult> {
  const { bot, agent } = ctx
  switch (chore) {
    case 'tend_farm': {
      const farm = nearestFarm(agent, bot)
      if (!farm) return { ok: false, message: 'no farm of my own' }
      return ctx.act('tend_farm', { farm: farm.name, size: o.farmSize, seedReserve: o.seedReserve })
    }
    case 'start_farm':
      return ctx.act('start_farm', { seeds: o.minSeeds })
    case 'seeds': {
      const farm = nearestFarm(agent, bot)
      const work = farm ? nearFarmWork(agent, bot, o, 128)?.work : undefined
      const want = work ? work.seedsWanted : o.minSeeds - seedCount(invOf(bot))
      return ctx.act('gather_seeds', { count: Math.max(2, Math.min(32, want)), radius: Math.min(128, o.seedRange ?? 96), maxMinutes: o.seedMinutes })
    }
    case 'breed':
      return ctx.act('breed', { keepSeeds: o.minSeeds })
  }
}

/** A rough fingerprint of the food-related inventory: when it changes, a wait is cut short. */
function foodStock (bot: Bot): string {
  return bot.inventory.items().filter(i => isFood(bot, i.name) || i.name === 'wheat' || i.name.endsWith('_seeds') || i.name === 'coal' || i.name === 'charcoal')
    .map(i => `${i.name}:${i.count}`).sort().join(',')
}

/** The start_over behaviour is armed and no start-over is under way, so one would be carried out. */
function canStartOver (agent: Agent): boolean {
  try { return !!agent.getAction('start_over') && !!runtimeFor(agent)?.store.isArmed('start_over') && !startingOver(agent) } catch { return false }
}

/** Walks of this many blocks or more (a search, a far food place) go as a trip: prepared, turned back when food or daylight run short. */
const TRIP_FROM = 64

/** Runs the planner's actions through ctx.act; far walks as trips. */
function foodRunner (ctx: BehaviorContext): ActRunner {
  return (name, p) => {
    const me = ctx.bot.entity.position
    const far = name === 'find_food' ? Number(p.radius ?? 160) : name === 'goto' ? Math.hypot(Number(p.x) - me.x, Number(p.z) - me.z) : 0
    if (far < TRIP_FROM) return ctx.act(name, p)
    const purpose = name === 'find_food' ? `searching ${Math.round(far)} blocks out for food` : `a food trip ${Math.round(far)} blocks away`
    return tripRun(ctx, { purpose, kind: 'food', distance: far }, () => ctx.act(name, p))
  }
}

export const keepFed = defineBehavior({
  name: 'keep_fed',
  capabilities: ['eat'],
  category: 'survival',
  description: 'Looks after food on its own when hungry (or hurt and too hungry to heal): eats what it carries (cooking raw food first when it can); ' +
    'with nothing to eat it gets food the cheapest way the requirements planner finds: its chests, baking, ripe crops at its farm, a village or a known food place, ' +
    'remembered animal spots, hunting (sparing breeders), fishing, berries and kelp, searching further out, a farm; starving at home a while it searches wider and at night, ' +
    'and in the end starts over somewhere with food. When starving with nothing to get it tells the owner and stays safe. ' +
    'Between meals it starts, replants, re-tills and grows its farm and breeds animals near home. Arm it so you never starve between turns.',
  options,
  requires: ['eat'],
  uses: ['eat', 'smelt', 'craft', 'withdraw', 'harvest', 'hunt', 'fish', 'forage', 'goto', 'find_food', 'start_farm', 'tend_farm', 'plant', 'gather_seeds', 'breed', 'start_over'],
  priority: 'behavior',
  create (o, { agent }) {
    const choreOpts = { growFarm: o.growFarm, startFarm: o.startFarm, breed: o.breed, minSeeds: o.minSeeds, farmAbove: o.farmAbove, tendRange: 128, seedReserve: o.seedReserve }
    // after a try that left it hungry: wait this long, unless what it carries changes
    let retryAt = 0
    let stockAtFail = ''
    // between meals: the chore found by the last check (sensing a farm is not free, so at most every 30 s)
    let chore: { chore: FoodChore, reason: string } | null = null
    let choreCheckedAt = 0
    let idleLoggedAt = 0
    let choreRunning = false
    let holding = false
    const checkChore = (bot: Bot) => {
      if (Date.now() - choreCheckedAt < 30_000) return chore
      choreCheckedAt = Date.now()
      let sensed: ChoreWorld | null = null
      try { sensed = (o.growFarm || o.breed) ? senseChores(agent, bot, o) : null; chore = sensed ? farmChore(sensed, choreOpts) : null } catch { chore = null }
      // say why it is idle between meals, at most every 5 minutes, so an idle bot is explainable from the log
      if (!chore && sensed && Date.now() - idleLoggedAt > 300_000) {
        idleLoggedAt = Date.now()
        agent.log.child('behaviors').debug(`keep_fed chores: nothing to do (${sensed.night ? 'night' : 'day'}, food ${sensed.food}, seeds ${sensed.seeds}${sensed.chestSeeds ? ` (+${sensed.chestSeeds} in my chests)` : ''}, grass in reach ${sensed.grass}, farm ${sensed.hasFarm ? `${sensed.farmSize}x${sensed.farmSize}, ${sensed.farmWork} cells of work` : 'none'}, breeding ${sensed.canBreed}${sensed.danger ? ', danger' : ''})`)
      }
      return chore
    }
    // what the planner may use, from the options
    const world = (bot: Bot): WorldOptions => ({
      places: configuredFoodPlaces(agent, o, bot.entity.position, bot.game?.dimension),
      relocate: canStartOver(agent),
      avoid: HUNTABLE.filter(a => !o.animals.includes(a)).map(a => `mob:${a}`),
      can: { ...(o.chests ? {} : { withdraw: false }), ...(o.hunt ? {} : { hunt: false }), ...(o.cook ? {} : { smelt: false }), ...(o.fish ? {} : { fish: false }), ...(o.scout ? {} : { search: false }), ...(o.harvest ? {} : { harvest: false }) }
    })
    const foodGoal = (bot: Bot): Goal => ({ name: 'food', needs: [{ food: Math.max(1, o.until - bot.food) + o.foodPoints }] })
    return {
      failureCooldownMs: 10_000,
      maxFailureCooldownMs: 10_000,
      goal: 'keep myself fed',
      // with `report` on, keep_fed's own starving report asks (through the same help desk)
      help: () => o.report ? null : 'some food in my chest, seeds or 2 animals',
      score ({ bot, bb, current }) {
        if (!needsSurvival(bot)) return 0 // creative/spectator: no hunger
        const food = typeof bot.food === 'number' ? bot.food : 20
        const health = typeof bot.health === 'number' ? bot.health : 20
        const hungry = isHungry(food, health, o)
        if (current === 'keep_fed' && holding) return STARVING_HOLD_SCORE // waiting it out: stay_safe may still take it home
        if (current === 'keep_fed' && choreRunning && !hungry) return 22 // a chore keeps its low score; hunger takes over below
        if (current === 'keep_fed' && food < o.until && !choreRunning) return 60 + bb.needs.hunger * 30
        if (!hungry) {
          // between meals: farm work and breeding at the level of farm_setup, below following the owner's orders
          const c = checkChore(bot)
          return c ? (c.chore === 'tend_farm' || c.chore === 'start_farm' ? 22 : 21) : 0
        }
        if (Date.now() < retryAt && foodStock(bot) === stockAtFail) {
          // starving and waiting for a source (day, crops): hold the body near home instead of letting chores
          // take turns with stay_safe (chop_wood_loop 30-38, stay_safe's hold 40; its night trip home, 48+, still wins)
          return starvingHold(food, health, o) ? STARVING_HOLD_SCORE : 0
        }
        return 55 + bb.needs.hunger * 35
      },
      async run (ctx) {
        const bot = ctx.bot
        if (Date.now() < retryAt && foodStock(bot) === stockAtFail && starvingHold(bot.food, bot.health, o)) {
          // waiting it out at home, where its farm and chests are; it tries again when the wait is over
          holding = true
          try {
            const home = getHome(agent)
            const pos = bot.entity.position
            if (home && sameDimension(bot, home) && Math.hypot(home.x - pos.x, home.z - pos.z) > 16 && agent.getAction('go_home') && !isNightTime(bot, agent)) {
              const r = await ctx.act('go_home', { range: 4 })
              return { ok: true, message: `starving (food ${bot.food}/20), back home to wait for food: ${r.message}` }
            }
            await ctx.wait(Math.min(15_000, Math.max(1000, retryAt - Date.now())))
            return { ok: true, message: `starving (food ${bot.food}/20), waiting for food near home` }
          } finally { holding = false }
        }
        if (!isHungry(bot.food, bot.health, o)) {
          choreCheckedAt = 0
          const c = checkChore(bot)
          chore = null
          if (!c) return { ok: true, message: 'fed, nothing to do on the farm' }
          ctx.log.debug(`keep_fed chore: ${c.chore} (${c.reason})`, { chore: c.chore, food: bot.food })
          choreRunning = true
          let r: ActionResult
          try { r = await doChore(ctx, c.chore, o) } finally { choreRunning = false }
          // a seeds run that came back short with grass still around is bad luck, not a dead end: try again soon
          const grassLeft = (r.data as { grassLeft?: boolean } | undefined)?.grassLeft
          try { agent.storage?.set(MEMORY_KEY, { ...pausedOf(agent), [c.chore]: Date.now() + chorePause(c.chore, r.ok, { grassLeft }) }) } catch {}
          ctx.log.debug(`keep_fed chore ${c.chore}: ${r.message}`, { chore: c.chore, ok: r.ok })
          // a chore that didn't work is paused on its own; it is not a keep_fed failure
          return { ok: true, message: `${c.chore}: ${r.message}` }
        }
        const done: string[] = []
        const notes: string[] = []
        const run = foodRunner(ctx)
        for (let i = 0; i < 8 && bot.food < o.until; i++) {
          const inv = invOf(bot)
          const has = carriedFood(inv, n => isFood(bot, n))
          if (has === 'eat') {
            const r = await ctx.act('eat')
            if (!r.ok) break
            done.push('ate')
            continue
          }
          if (has === 'cook' && o.cook) {
            // raw food carried: cooked versions of it, the planner finds the furnace and fuel
            const raw = Object.keys(inv).filter(n => COOKED[n] && isFood(bot, n))
            const want = raw.map(n => COOKED[n]!)
            const r = await meetRequirements(bot, agent, run, [{ name: 'cooked food', needs: [{ anyOf: want, count: Math.min(8, raw.reduce((a, n) => a + (inv[n] ?? 0), 0)) }] }], { maxSteps: 4, log: ctx.log, world: world(bot) })
            if (r.ok && (r.data as { done?: number } | undefined)?.done) { done.push('cooked'); continue }
            notes.push(`couldn't cook: ${r.message}`)
          }
          if (has && o.eatRaw && Object.keys(inv).some(n => SAFE_RAW.has(n) && (inv[n] ?? 0) > 0)) {
            const best = bestFood(bot)
            const r = best?.name === 'chicken' ? await ctx.act('eat', { item: Object.keys(inv).find(n => SAFE_RAW.has(n) && (inv[n] ?? 0) > 0) }) : await ctx.act('eat')
            if (r.ok) { done.push('ate raw'); continue }
          }
          // nothing to eat: the requirements planner's food goal
          const r = await meetRequirements(bot, agent, run, [foodGoal(bot)], { maxSteps: 4, log: ctx.log, world: world(bot), plan: { searchRadius: o.searchRadius } })
          ctx.log.debug(`keep_fed food: ${r.message}`, { ok: r.ok, food: bot.food })
          notes.push(r.message)
          if (!(r.data as { done?: number } | undefined)?.done) {
            // nothing worked: rotten flesh before nothing at all
            if (bot.food <= o.eatRottenAt && (inv.rotten_flesh ?? 0) > 0 && (await ctx.act('eat', { item: 'rotten_flesh' })).ok) { done.push('ate rotten flesh'); continue }
            break
          }
          done.push('got food')
        }
        const food = bot.food
        const note = notes.length ? `; ${notes.join('; ')}` : ''
        if (food >= o.until || (done.length && !isHungry(food, bot.health, o))) {
          retryAt = 0
          noteStarving(agent, bot, true)
          return { ok: true, message: `fed, food ${food}/20 (${done.join(', ')})${note}` }
        }
        // still hungry: is there a plan for later (a search by day, crops ripening), or nothing at all?
        const next = planNext(bot, agent, [foodGoal(bot)], undefined, { world: world(bot), plan: { searchRadius: o.searchRadius } })
        const planned = !!next.goal
        noteStarving(agent, bot, planned)
        const why = next.skipped.map(k => k.why).join('; ')
        if (!planned && o.report && food <= 6) {
          // through the shared help desk (settings.askHelp): same hourly limits and journal as the other behaviours' help requests
          const text = `I'm starving (food ${food}/20) and can't get food here: ${why || 'nothing to eat around'}. Food, seeds or 2 animals would help.`
          helpDesk(agent).ask({ behavior: 'keep_fed', reason: 'no food', key: 'no food', goal: 'find food', help: 'food, seeds or 2 animals', text, fallbackSay: true }, Date.now())
        }
        const wait = planned ? 20_000 : 180_000
        retryAt = Date.now() + wait
        stockAtFail = foodStock(bot)
        ctx.log.debug(`keep_fed: still hungry, next try in ${Math.round(wait / 1000)}s (${planned ? `next: ${next.plan!.text}` : why})`, { food, wait: Math.round(wait / 1000) })
        return { ok: false, message: `still hungry (food ${food}/20): ${done.length ? `did ${done.join(', ')}, ` : ''}${planned ? 'trying again soon' : `no food to get (${why || 'nothing to try'})`}${note}` }
      }
    }
  }
})
