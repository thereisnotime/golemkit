import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  knowledgeFrom, planRequirements, goalNamed, goalMet, nextRequirement, craftChain, describeStep, searchKey, starveClock, reservedFor, goalsOverlap, PLANKS, LOGS, DEFAULT_GOALS,
  terrainGoals, goalBand,
  type Knowledge, type ReqWorld, type ReqStep, type Goal, type Recipe, type Source
} from '../src/skills/requirePlan.ts'

const kb = knowledgeFrom(createRequire(import.meta.url)('minecraft-data')('1.21.1'))
const goal = (name: string) => goalNamed(name)!
const plan = (name: string, w: ReqWorld) => planRequirements(goal(name), w, kb)
const idx = (steps: ReqStep[], f: (s: ReqStep) => boolean) => steps.findIndex(f)
const crafts = (item: string) => (s: ReqStep) => s.do === 'craft' && s.item === item
const day: Partial<ReqWorld> = { night: false }

// ------------------------------------------------------------------ knowledge

test('knowledgeFrom: tag ingredients become alternatives, drops and smelting become sources', () => {
  const pick = kb.recipes('wooden_pickaxe')[0]!
  assert.equal(pick.table, true)
  const planks = pick.ingredients.find(i => i.alts.includes('oak_planks'))!
  assert.equal(planks.count, 3)
  assert.ok(planks.alts.includes('spruce_planks') && planks.alts.includes('cherry_planks'), 'any planks')
  assert.equal(kb.recipes('stick').some(r => !r.table && r.count === 4), true)
  assert.equal(kb.recipes('crafting_table')[0]!.table, false, '2x2 in the inventory')
  const iron = kb.sources('raw_iron').find(s => s.kind === 'mine' && s.block === 'iron_ore') as Extract<Source, { kind: 'mine' }>
  assert.ok(iron.tools!.includes('stone_pickaxe') && !iron.tools!.includes('wooden_pickaxe'), 'iron ore needs a stone pickaxe')
  assert.equal((kb.sources('cobblestone').find(s => s.kind === 'mine' && s.block === 'stone') as any).yield, 1, 'silk touch split read as certain')
  assert.ok(kb.sources('iron_ingot').some(s => s.kind === 'smelt'))
  assert.ok(kb.sources('string').some(s => s.kind === 'kill' && s.mob === 'spider'))
  assert.ok(kb.sources('white_wool').some(s => s.kind === 'shear'))
  assert.equal(kb.hostile('spider'), true)
  assert.equal(kb.hostile('cow'), false)
  assert.equal(kb.foodPoints('rotten_flesh'), 0)
  assert.equal(kb.foodPoints('cooked_beef'), 8)
  assert.equal(searchKey('birch_log'), 'logs')
  assert.equal(searchKey('deepslate_iron_ore'), 'ore:iron')
})

// ------------------------------------------------------------------ the first tools

test('empty inventory, day, trees and stone: logs -> planks -> sticks -> wooden pickaxe -> stone pickaxe', () => {
  const p = plan('stone_pickaxe', { inv: {}, blocks: { oak_log: { dist: 10 }, stone: { dist: 6 } }, ...day })
  assert.equal(p.ok, true, p.text)
  const s = p.steps
  const chop = idx(s, x => x.do === 'mine' && x.block === 'oak_log')
  const planks = idx(s, crafts('oak_planks'))
  const sticks = idx(s, crafts('stick'))
  const table = idx(s, crafts('crafting_table'))
  const wpick = idx(s, crafts('wooden_pickaxe'))
  const stone = idx(s, x => x.do === 'mine' && x.block === 'stone')
  const spick = idx(s, crafts('stone_pickaxe'))
  assert.ok(chop === 0 && chop < planks && planks < sticks && sticks < wpick && table < wpick && wpick < stone && stone < spick, p.text)
  assert.match(p.text, /^stone_pickaxe: chop/)
})

test('a weapon from nothing is the wooden sword (cheaper than an axe or stone)', () => {
  const p = plan('weapon', { inv: {}, blocks: { oak_log: { dist: 10 }, stone: { dist: 6 } }, ...day })
  assert.equal(p.steps.at(-1)?.do === 'craft' && (p.steps.at(-1) as any).item, 'wooden_sword')
  // planks in hand: no tree at all
  const q = plan('weapon', { inv: { oak_planks: 8 }, ...day })
  assert.ok(q.steps.every(s => s.do === 'craft'), q.text)
  // a sword already: done
  assert.equal(plan('weapon', { inv: { stone_axe: 1 } }).done, true)
})

test('the stone tools share their sticks and table: counted once on one simulated inventory', () => {
  const p = plan('stone_tools', { inv: { wooden_pickaxe: 1, oak_planks: 4 }, blocks: { stone: { dist: 4 } }, stations: { crafting_table: true } })
  const cobble = p.steps.filter(s => s.do === 'mine' && s.block === 'stone').reduce((n, s) => n + (s as any).count, 0)
  assert.equal(cobble, 3 + 2 + 3, 'pickaxe 3, sword 2, axe 3: ' + p.text)
  assert.equal(p.steps.filter(s => s.do === 'mine').length, 1, 'one trip to the stone')
})

// ------------------------------------------------------------------ trees it can't reach

test('trees only reachable some: the plan takes a reachable one, searches when none, says why when it may not', () => {
  const some = plan('weapon', { inv: {}, blocks: { oak_log: { dist: 8, reachable: false }, birch_log: { dist: 30 } }, ...day })
  assert.equal((some.steps[0] as any).block, 'birch_log', some.text)
  const none = plan('weapon', { inv: {}, blocks: { oak_log: { dist: 8, reachable: false } }, ...day })
  assert.equal((none.steps[0] as any).search, true, 'none reachable: go and find another')
  const stuck = plan('weapon', { inv: {}, blocks: { oak_log: { dist: 8, reachable: false } }, can: { search: false } })
  assert.equal(stuck.ok, false)
  assert.match(stuck.missing[0]!, /out of reach/)
  // a tree that failed lately (avoid list) is skipped for the next one
  const avoided = plan('weapon', { inv: {}, blocks: { birch_log: { dist: 5 }, spruce_log: { dist: 40 } }, avoid: ['block:birch_log'], ...day })
  assert.equal((avoided.steps[0] as any).block, 'spruce_log')
})

// ------------------------------------------------------------------ a bed

test('bed via sheep: shears in hand shear, without them the sheep is killed (no iron for shears)', () => {
  const base: ReqWorld = { inv: { oak_planks: 3 }, mobs: { sheep: { dist: 12, count: 4 } }, stations: { crafting_table: true }, ...day }
  const shear = plan('bed', { ...base, inv: { ...base.inv, shears: 1 } })
  assert.equal(shear.steps[0]!.do, 'shear', shear.text)
  const hunt = plan('bed', base)
  assert.equal(hunt.steps[0]!.do, 'hunt', hunt.text)
  assert.equal((hunt.steps[0] as any).mob, 'sheep')
  assert.equal(hunt.steps.at(-1)!.do === 'craft' && (hunt.steps.at(-1) as any).item, 'white_bed')
})

test('bed via string: string in its chest beats walking to far sheep; nothing at night says so', () => {
  const p = plan('bed', { inv: { oak_planks: 3 }, chests: [{ dist: 4, contents: { string: 12 } }], mobs: { sheep: { dist: 45 } }, stations: { crafting_table: true }, ...day })
  assert.deepEqual(p.steps.map(s => s.do), ['withdraw', 'craft', 'craft'], p.text)
  assert.equal((p.steps[1] as any).item, 'white_wool')
  const night = plan('bed', { inv: { oak_planks: 3 }, night: true, stations: { crafting_table: true } })
  assert.equal(night.ok, false)
  assert.match(night.missing.join(' '), /night|sheep/)
})

// ------------------------------------------------------------------ food

test('food via animals, via a farm from grass seeds, via fishing', () => {
  const cows = plan('food', { inv: {}, mobs: { cow: { dist: 10, count: 5 } }, ...day })
  assert.ok(cows.ok && cows.steps.some(s => s.do === 'hunt' && s.mob === 'cow'), cows.text)
  // no animals and no searching: grass seeds and water make a wheat farm, bread from it
  const farm = plan('food', { inv: { wooden_hoe: 1 }, blocks: { short_grass: { dist: 6 } }, water: { dist: 10 }, can: { search: false }, stations: { crafting_table: true } })
  assert.ok(farm.ok, farm.text)
  assert.ok(farm.steps.some(s => s.do === 'farm' && s.crop === 'wheat'), farm.text)
  assert.ok(farm.steps.some(s => s.do === 'mine' && s.item === 'wheat_seeds'), 'seeds from grass')
  // a rod and water: fish
  const fish = plan('food', { inv: { fishing_rod: 1 }, water: { dist: 8 }, can: { search: false } })
  assert.ok(fish.ok && fish.steps[0]!.do === 'fish', fish.text)
  // food already held counts: 2 bread (10 points) and 240 in its chest: take 2 more, not a hunt
  const held = plan('food', { inv: { bread: 2 }, chests: [{ dist: 5, contents: { bread: 240 } }], mobs: { cow: { dist: 10 } } })
  assert.deepEqual(held.steps.map(s => [s.do, (s as any).count]), [['withdraw', 2]], held.text)
  // nothing at all: says it can't, and why
  const none = plan('food', { inv: {}, can: { search: false } })
  assert.equal(none.ok, false)
  assert.match(none.missing[0]!, /food points/)
})

test('food from places it knows: a remembered animal spot, ripe crops at its farm or a village; far ones by day only', () => {
  const at = { x: 300, y: 64, z: 0 }
  const cows = plan('food', { inv: {}, can: { search: false }, places: [{ kind: 'mob', name: 'cow', dist: 300, at, label: 'the animal spot at 300 0' }], ...day })
  const hunt = cows.steps.find(s => s.do === 'hunt')
  assert.ok(cows.ok && hunt && hunt.do === 'hunt' && hunt.at === at && !hunt.search, cows.text)
  assert.match(cows.text, /go to the animal spot at 300 0 and kill/)
  // a spot that failed lately is skipped
  const avoided = plan('food', { inv: {}, can: { search: false }, places: [{ kind: 'mob', name: 'cow', dist: 300, at, label: 'spot' }], avoid: ['place:spot'], ...day })
  assert.equal(avoided.ok, false, avoided.text)
  // ripe wheat at its farm: harvest it there and bake, no 25 minutes of growing
  const farm = plan('food', { inv: {}, can: { search: false }, stations: { crafting_table: true }, places: [{ kind: 'crops', name: 'wheat', dist: 40, at, label: 'farm:1' }], ...day })
  const harvest = farm.steps.find(s => s.do === 'farm')
  assert.ok(farm.ok && harvest && harvest.do === 'farm' && harvest.place === 'farm:1', farm.text)
  assert.ok(farm.cost < 1500, `no growing to wait for: ${farm.cost}`)
  assert.match(farm.text, /harvest \d+ wheat at farm:1/)
  // at night a far place is a trip it doesn't take; a near one is fine
  const far = plan('food', { inv: {}, can: { search: false }, night: true, places: [{ kind: 'mob', name: 'cow', dist: 300, at }] })
  assert.equal(far.ok, false, far.text)
  const near = plan('food', { inv: {}, can: { search: false }, night: true, places: [{ kind: 'mob', name: 'cow', dist: 30, at }] })
  assert.ok(near.ok, near.text)
})

test('starving at home: the search goes wider and at night, then it starts over when nothing can be planned', () => {
  const kbW = { inv: {}, mobs: {}, night: true } as unknown as ReqWorld
  // at night no searching: nothing to plan
  assert.equal(plan('food', kbW).ok, false)
  // starving 10 minutes: searches anyway, out to 1000 blocks
  const wide = plan('food', { ...kbW, starving: { minutes: 10, canRelocate: false } })
  const hunt = wide.steps.find(s => s.do === 'hunt')
  assert.ok(wide.ok && hunt && hunt.do === 'hunt' && hunt.search && hunt.radius === 1000 && hunt.night, wide.text)
  // nothing to plan even widened (searching off): after 30 minutes it starts over, if it can
  const stuck: ReqWorld = { inv: {}, can: { search: false, fish: false, farm: false } }
  assert.equal(plan('food', { ...stuck, starving: { minutes: 20, canRelocate: true } }).ok, false, 'not yet')
  const move = plan('food', { ...stuck, starving: { minutes: 31, canRelocate: true } })
  assert.deepEqual(move.steps.map(s => s.do), ['relocate'], move.text)
  assert.match(move.text, /start over somewhere with food/)
  assert.equal(plan('food', { ...stuck, starving: { minutes: 31, canRelocate: false } }).ok, false, 'no start_over to carry it out')
  // the rules are options
  const early = planRequirements(goal('food'), { ...stuck, starving: { minutes: 2, canRelocate: true } }, kb, { starve: { widenAfter: 1, relocateAfter: 1, wideRadius: 500 } })
  assert.deepEqual(early.steps.map(s => s.do), ['relocate'])
})

test('starving clock: runs while starving at home with no food plan, stops otherwise, keeps the last start-over', () => {
  const on = { now: 1000, starving: true, atHome: true, planned: false }
  const a = starveClock({}, on)
  assert.equal(a.since, 1000)
  assert.equal(starveClock(a, { ...on, now: 9000 }).since, 1000, 'keeps its start')
  for (const off of [{ starving: false }, { atHome: false }, { planned: true }]) assert.equal(starveClock({ ...a, relocatedAt: 5 }, { ...on, ...off }).since, undefined)
  assert.equal(starveClock({ ...a, relocatedAt: 5 }, { ...on, starving: false }).relocatedAt, 5)
})

// ------------------------------------------------------------------ iron

test('a shield needs iron: mine ore with a stone pickaxe, a furnace, fuel, smelt, craft', () => {
  const p = plan('shield', { inv: { stone_pickaxe: 1, oak_planks: 12, cobblestone: 8 }, blocks: { iron_ore: { dist: 14 } }, stations: { crafting_table: true } })
  assert.ok(p.ok, p.text)
  const ore = idx(p.steps, s => s.do === 'mine' && s.block === 'iron_ore')
  const furnace = idx(p.steps, crafts('furnace'))
  const smelt = idx(p.steps, s => s.do === 'smelt' && s.item === 'iron_ingot')
  const shield = idx(p.steps, crafts('shield'))
  assert.ok(ore >= 0 && ore < smelt && furnace < smelt && smelt < shield, p.text)
  // with a wooden pickaxe it first makes the stone one
  const q = plan('shield', { inv: { wooden_pickaxe: 1, oak_planks: 12 }, blocks: { iron_ore: { dist: 14 }, stone: { dist: 3 } }, stations: { crafting_table: true } })
  assert.ok(idx(q.steps, crafts('stone_pickaxe')) < idx(q.steps, s => s.do === 'mine' && s.block === 'iron_ore'), q.text)
})

// ------------------------------------------------------------------ cycles and the impossible

test('cycles are cut: a graph that loops ends with a reason, not a hang', () => {
  const r = (result: string, from: string): Recipe => ({ result, count: 1, ingredients: [{ alts: [from], count: 1 }], table: false })
  const loop: Knowledge = {
    recipes: i => i === 'a' ? [r('a', 'b')] : i === 'b' ? [r('b', 'a')] : [],
    sources: () => [],
    foodPoints: () => 0,
    foods: () => [],
    hostile: () => false
  }
  const p = planRequirements({ name: 'a', needs: [{ item: 'a' }] }, { inv: {} }, loop)
  assert.equal(p.ok, false)
  assert.match(p.missing[0]!, /would need itself|no way/)
  // the real graph has loops too (ingot <-> block <-> nugget, dyeing beds): they end fast
  const t = Date.now()
  assert.equal(plan('iron_block', { inv: {}, can: { search: false } }).ok, false)
  assert.equal(plan('bed', { inv: {}, can: { search: false } }).ok, false)
  assert.ok(Date.now() - t < 5000)
})

test('impossible goals are reported clearly', () => {
  const p = plan('diamond_pickaxe', { inv: { iron_pickaxe: 1, stick: 2 }, can: { prospect: false } })
  assert.equal(p.ok, false)
  assert.match(p.missing[0]!, /diamond pickaxe or better: .*diamond.*not ready to mine/)
  const dig = plan('pickaxe', { inv: { oak_planks: 2 }, can: { dig: false, search: false } })
  assert.match(dig.missing[0]!, /digging is off/)
  assert.match(dig.text, /^pickaxe: can't/)
  assert.equal(goalNamed('not a goal!'), null)
})

test('nextRequirement: a goal it can\'t meet now does not block the next one', () => {
  const w: ReqWorld = { inv: { wooden_sword: 1 }, blocks: { oak_log: { dist: 10 } }, night: true, can: { search: false } }
  const n = nextRequirement(['food', 'bed', 'pickaxe'], w, kb)
  assert.equal(n.goal, 'pickaxe')
  assert.deepEqual(n.skipped.map(k => k.goal), ['food', 'bed'])
  assert.equal(nextRequirement(['weapon'], w, kb).goal, null, 'met')
})

test('reservations: planks for the bed (sheep around, no trees) are not made into a pickaxe; a pickaxe goal does not hold back a wooden pickaxe', () => {
  const w: ReqWorld = { inv: { oak_planks: 9 }, mobs: { sheep: { dist: 8, count: 4 } }, ...day }
  const bed = plan('bed', w)
  assert.equal(bed.ok, true, bed.text)
  assert.equal(bed.uses?.oak_planks, 7, 'a table and the bed')
  const reserved = reservedFor([goal('bed')], [goal('wooden_pickaxe')], w, kb)
  assert.equal(reserved.oak_planks, 7)
  const noTrees = { searchCost: { logs: -1 } }
  const pick = planRequirements(goal('wooden_pickaxe'), w, kb, { ...noTrees, reserved })
  assert.equal(pick.ok, false, 'two planks left and no tree: the pickaxe waits for the bed')
  assert.equal(planRequirements(goal('wooden_pickaxe'), w, kb, noTrees).ok, true, 'without the reservation it would have taken them')
  // overlapping goals don't reserve against each other
  assert.equal(goalsOverlap(goal('pickaxe'), goal('wooden_pickaxe')), true)
  assert.deepEqual(reservedFor([goal('pickaxe')], [goal('wooden_pickaxe')], w, kb), {})
  // a goal it can't have now (no sheep, and no looking for them at night) reserves nothing
  assert.deepEqual(reservedFor([goal('bed')], [goal('wooden_pickaxe')], { inv: { oak_planks: 9 }, night: true }, kb), {})
})

test('craftChain: the crafts that make an item from what is held (Pax: logs, no planks, a chest)', () => {
  const c = craftChain(kb, { oak_log: 2 }, 'chest', 1)!
  assert.deepEqual(c.map(s => (s as any).item), ['oak_planks', 'chest'])
  const p = craftChain(kb, { birch_log: 3 }, 'wooden_pickaxe', 1)!
  assert.deepEqual(p.map(s => (s as any).item), ['birch_planks', 'stick', 'wooden_pickaxe'])
  assert.equal(craftChain(kb, { dirt: 3 }, 'chest', 1), null)
})

test('describeStep reads like a sentence', () => {
  assert.equal(describeStep({ do: 'mine', block: 'oak_log', item: 'oak_log', count: 2, blocks: 2, why: '' }), 'chop 2 oak log')
  assert.equal(describeStep({ do: 'hunt', mob: 'sheep', item: 'white_wool', count: 3, kills: 3, search: true, why: '' }), 'find and kill 3 sheep for 3 white wool')
  assert.equal(describeStep({ do: 'smelt', item: 'iron_ingot', input: 'raw_iron', count: 3, fuel: 'coal', why: '' }), 'smelt 3 raw iron into iron ingot (coal as fuel)')
})

// ------------------------------------------------------------------ generated cases

/** Runs a plan on an inventory the way the game would and says whether every step could be done. */
function simulate (w: ReqWorld, steps: readonly ReqStep[]): { inv: Record<string, number>, error?: string } {
  const inv: Record<string, number> = { ...w.inv }
  const chests = (w.chests ?? []).map(c => ({ ...c.contents }))
  const has = (alts: readonly string[]) => alts.reduce((n, a) => n + (inv[a] ?? 0), 0)
  const take = (alts: readonly string[], n: number): boolean => {
    if (has(alts) < n) return false
    for (const a of [...alts].sort((x, y) => (inv[y] ?? 0) - (inv[x] ?? 0))) { const t = Math.min(inv[a] ?? 0, n); inv[a] = (inv[a] ?? 0) - t; n -= t; if (!n) break }
    return true
  }
  const add = (item: string, n: number) => { inv[item] = (inv[item] ?? 0) + n }
  const tool = (src: Source | undefined) => !src || !('tools' in src) || !src.tools || has(src.tools) > 0
  for (const s of steps) {
    switch (s.do) {
      case 'withdraw': {
        const c = chests[s.chest]!
        if ((c[s.item] ?? 0) < s.count) return { inv, error: `chest lacks ${s.item}` }
        c[s.item] = (c[s.item] ?? 0) - s.count
        add(s.item, s.count)
        break
      }
      case 'craft': {
        const r = kb.recipes(s.item).find(r => {
          const runs = Math.ceil(s.count / r.count)
          return r.ingredients.every(i => has(i.alts) >= i.count * runs) && (!r.table || w.stations?.crafting_table || (inv.crafting_table ?? 0) > 0)
        })
        if (!r) return { inv, error: `can't craft ${s.count} ${s.item} from ${JSON.stringify(inv)}` }
        const runs = Math.ceil(s.count / r.count)
        for (const i of r.ingredients) take(i.alts, i.count * runs)
        add(s.item, runs * r.count)
        break
      }
      case 'smelt': {
        if (!w.stations?.furnace && !(inv.furnace ?? 0)) return { inv, error: 'no furnace' }
        if (!take([s.input], s.count)) return { inv, error: `no ${s.input} to smelt` }
        const per = /coal|charcoal/.test(s.fuel) ? 8 : 1.5
        if (!take([s.fuel], Math.ceil(s.count / per))) return { inv, error: `no ${s.fuel} to burn` }
        add(s.item, s.count)
        break
      }
      case 'mine': {
        const src = kb.sources(s.item).find(x => x.kind === 'mine' && x.block === s.block)
        if (!tool(src)) return { inv, error: `no tool for ${s.block}` }
        add(s.item, s.count)
        break
      }
      case 'shear':
        if (!(inv.shears ?? 0)) return { inv, error: 'no shears' }
        add(s.item, s.count)
        break
      case 'fish':
        if (!(inv.fishing_rod ?? 0)) return { inv, error: 'no rod' }
        add(s.item, s.count)
        break
      case 'farm':
        if (!(inv[s.seed] ?? 0) || !has(['wooden_hoe', 'stone_hoe', 'iron_hoe', 'diamond_hoe', 'netherite_hoe'])) return { inv, error: 'no seeds or hoe' }
        add(s.item, s.count)
        break
      case 'hunt':
      case 'trade':
        add(s.item, s.count)
        break
    }
    if (Object.values(inv).some(v => v < 0)) return { inv, error: 'went negative' }
  }
  return { inv }
}

function rng (seed: number) {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff }
}

test('generated worlds: every plan found works when played out, every refusal says why', () => {
  const r = rng(29112026)
  const pickOf = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!
  const items = ['oak_log', 'birch_planks', 'oak_planks', 'stick', 'cobblestone', 'coal', 'raw_iron', 'iron_ingot', 'string', 'white_wool', 'wooden_pickaxe', 'stone_pickaxe', 'shears', 'fishing_rod', 'wheat_seeds', 'beef', 'crafting_table']
  const goals = [...DEFAULT_GOALS, 'bucket', 'white_bed', 'chest', 'furnace', 'bread', 'torch']
  let planned = 0
  let refused = 0
  for (let i = 0; i < 60; i++) {
    const inv: Record<string, number> = {}
    for (let k = 0; k < 4; k++) if (r() < 0.6) inv[pickOf(items)] = 1 + Math.floor(r() * 8)
    const blocks: Record<string, { dist: number, reachable?: boolean }> = {}
    if (r() < 0.7) blocks[pickOf(LOGS)] = { dist: 5 + r() * 40, reachable: r() < 0.8 }
    if (r() < 0.7) blocks.stone = { dist: 3 + r() * 20 }
    if (r() < 0.4) blocks[pickOf(['iron_ore', 'coal_ore', 'deepslate_iron_ore'])] = { dist: 10 + r() * 30 }
    if (r() < 0.4) blocks.short_grass = { dist: 4 }
    const mobs: Record<string, { dist: number, count: number }> = {}
    for (const m of ['cow', 'sheep', 'pig', 'chicken']) if (r() < 0.3) mobs[m] = { dist: 5 + r() * 40, count: 1 + Math.floor(r() * 4) }
    const w: ReqWorld = {
      inv,
      blocks,
      mobs,
      chests: r() < 0.5 ? [{ dist: 6, contents: { [pickOf(items)]: 1 + Math.floor(r() * 16), [pickOf(PLANKS)]: Math.floor(r() * 8) } }] : [],
      stations: { crafting_table: r() < 0.3, furnace: r() < 0.2 },
      water: r() < 0.5 ? { dist: 10 } : null,
      night: r() < 0.3,
      danger: r() * 0.5,
      can: { search: r() < 0.7, prospect: r() < 0.5 }
    }
    const g: Goal = goal(pickOf(goals))
    const p = planRequirements(g, w, kb, { budget: 20_000 })
    if (p.done) continue
    if (!p.ok) {
      refused++
      assert.ok(p.missing.length && p.missing.every(m => m.length > 5), `case ${i} ${g.name}: no reason (${p.text})`)
      continue
    }
    planned++
    const out = simulate(w, p.steps)
    assert.equal(out.error, undefined, `case ${i} ${g.name}: ${out.error}\n${p.text}\ninv ${JSON.stringify(inv)}`)
    assert.ok(goalMet(g, out.inv, kb), `case ${i} ${g.name}: plan ran but the goal is not met\n${p.text}`)
  }
  assert.ok(planned >= 20, `planned ${planned}`)
  assert.ok(refused >= 3, `refused ${refused}`)
})

test('starve settings: every key has a toggle, defaults pass their schemas, per-key fallback', async () => {
  const { TOGGLES, getPath } = await import('../src/core/toggles.ts')
  const { starveSettings, STARVE_DEFAULTS } = await import('../src/skills/requirements.ts')
  assert.deepEqual(TOGGLES.filter(t => t.key.startsWith('starve.')).map(t => t.key.slice(7)).sort(), Object.keys(STARVE_DEFAULTS).sort())
  for (const t of TOGGLES.filter(t => t.key.startsWith('starve.'))) assert.ok(t.schema.safeParse(getPath(STARVE_DEFAULTS as never, t.key.slice(7))).success, t.key)
  const x = starveSettings({ widenMinutes: 3, relocateMinutes: -1, wideRadius: 600 })
  assert.equal(x.widenMinutes, 3)
  assert.equal(x.relocateMinutes, STARVE_DEFAULTS.relocateMinutes)
  assert.equal(x.wideRadius, 600)
})

test('goalsAbove: the configured goals before the first asked for; all the survival ones for a tool tier', async () => {
  const { goalsAbove } = await import('../src/skills/requirements.ts')
  const names = (gs: Goal[]) => gs.map(g => g.name)
  assert.deepEqual(names(goalsAbove(DEFAULT_GOALS, ['bed'])), ['weapon', 'food'])
  assert.deepEqual(names(goalsAbove(DEFAULT_GOALS, ['weapon', 'food'])), [])
  assert.deepEqual(names(goalsAbove(DEFAULT_GOALS, ['wooden_pickaxe'])), ['weapon', 'food', 'bed', 'pickaxe', 'shelter'])
})

test('what is in sight is gathered before searching: the trees right here before looking for sheep', () => {
  const p = plan('bed', { inv: {}, blocks: { birch_log: { dist: 9 } }, ...day })
  assert.equal(p.ok, true, p.text)
  assert.equal(p.steps[0]!.do, 'mine', p.text)
  assert.ok(p.steps.some(s => s.do === 'hunt' && s.search), p.text)
})

test('nextRequirement: a goal whose next step is a search waits for a later goal that can be had right here', () => {
  const w: ReqWorld = { inv: { oak_planks: 7 }, blocks: { oak_log: { dist: 8 } }, ...day }
  const n = nextRequirement(['bed', 'pickaxe'], w, kb)
  assert.equal(n.goal, 'pickaxe', n.plan?.text ?? '')
  assert.equal(n.plan!.steps[0]!.do, 'mine')
  // nothing at hand for the pickaxe either (no trees): back to the bed's search
  const m = nextRequirement(['bed', 'pickaxe'], { inv: { oak_planks: 7 }, ...day }, kb, { searchCost: { logs: -1 } })
  assert.equal(m.goal, 'bed', m.plan?.text ?? '')
})

test('snowy ground: a shovel joins the survival goals after the shelter blocks, and it is cheap to make', () => {
  assert.deepEqual(terrainGoals(DEFAULT_GOALS, { snowy: false }), [...DEFAULT_GOALS])
  const snowy = terrainGoals(DEFAULT_GOALS, { snowy: true })
  assert.equal(snowy[snowy.indexOf('shelter') + 1], 'shovel')
  assert.equal(snowy.filter(g => g === 'shovel').length, 1)
  assert.deepEqual(terrainGoals(['iron_pickaxe'], { snowy: true }), ['iron_pickaxe'], 'a list without shelter is left alone')
  assert.deepEqual(terrainGoals(snowy, { snowy: true }), snowy, 'not twice')
  assert.equal(goalBand('shovel'), 'survival')
  assert.ok(goalMet(goal('shovel'), { stone_shovel: 1 }, kb))
  assert.ok(!goalMet(goal('shovel'), { stone_pickaxe: 1 }, kb))
  // with planks to hand it is two crafts away: sticks, then the shovel
  const p = plan('shovel', { inv: { oak_planks: 4, crafting_table: 1 } })
  assert.ok(p.ok, JSON.stringify(p))
  assert.ok(p.steps.some(s => s.do === 'craft' && /_shovel$/.test(s.item)), JSON.stringify(p.steps))
})

test('nextRequirement: a plan it hands back always has a first step (meet_needs runs steps[0])', () => {
  const invs: Record<string, number>[] = [{}, { white_wool: 3 }, { white_wool: 3, oak_planks: 3 }, { oak_planks: 3 }, { raw_iron: 2 }, { cobblestone: 20 }, { bread: 5 }, { stick: 2, cobblestone: 3 }]
  const reserves: Record<string, number>[] = [{}, { white_wool: 3 }, { oak_planks: 3 }, { cobblestone: 16 }]
  const goals = [...DEFAULT_GOALS, 'bed', 'shears', 'iron_pickaxe', 'shield']
  for (const inv of invs) for (const reserved of reserves) for (const night of [false, true]) {
    const w: ReqWorld = { inv, night, blocks: { spruce_log: { dist: 70 }, stone: { dist: 5 } }, mobs: { sheep: { dist: 200 } } } as unknown as ReqWorld
    const next = nextRequirement(goals, w, kb, { reserved })
    if (next.plan) assert.ok(next.plan.steps.length > 0, `${next.goal}: ${next.plan.text}`)
  }
})
