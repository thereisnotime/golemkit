import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { nextUpgrade, upgradeGoals, cheapPlan, heldTier } from '../src/skills/progression.ts'
import { knowledgeFrom, type ReqWorld } from '../src/skills/requirePlan.ts'
import { planStep, digHazard, standHazard, inStoneLayer, type BlockLook, type P } from '../src/skills/mining.ts'
import { woodBalance, woodUnits, chooseWallMaterial, perMinute, junkToToss } from '../src/skills/efficiency.ts'
import { planWood } from '../src/skills/materials.ts'

const kb = knowledgeFrom(createRequire(import.meta.url)('minecraft-data')('1.21.1'))
const rw = (inv: Record<string, number>, over: Partial<ReqWorld> = {}): ReqWorld => ({ inv, blocks: { oak_log: { dist: 12 }, stone: { dist: 5 } }, can: { prospect: false }, ...over })
const first = (w: ReqWorld, o = {}) => { const n = nextUpgrade(w, kb, o); return { goal: n.goal, step: n.plan?.steps[0], n } }

test('upgradeGoals: wooden pickaxe, a wooden sword while there is no cobblestone, stone tools, then the iron chain', () => {
  assert.deepEqual(upgradeGoals({}).map(g => g.name), ['wooden_pickaxe', 'wooden_sword', 'stone_pickaxe', 'stone_sword', 'stone_axe', 'stone_shovel', 'iron_pickaxe', 'iron_sword', 'iron_axe', 'iron_shovel'])
  assert.deepEqual(upgradeGoals({ wooden_pickaxe: 1, cobblestone: 3 }, { upTo: 'stone' }).map(g => g.name), ['stone_pickaxe', 'stone_sword', 'stone_axe', 'stone_shovel'], 'cobblestone for a stone sword: no wooden one')
  const stone = { stone_pickaxe: 1, stone_axe: 1, stone_shovel: 1, stone_sword: 1 }
  assert.deepEqual(upgradeGoals(stone, { armour: true, bucket: true, shield: true }).map(g => g.name),
    ['iron_pickaxe', 'bucket', 'shield', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots', 'iron_sword', 'iron_axe', 'iron_shovel'])
  // safe mining wants a shield before going deep: it jumps the queue
  assert.equal(upgradeGoals(stone, { shield: true, mining: { ready: false, shieldFirst: true } })[0]!.name, 'shield')
  assert.deepEqual(upgradeGoals({ ...stone, iron_pickaxe: 1, iron_axe: 1, iron_shovel: 1, iron_sword: 1 }, { upTo: 'diamond' }).map(g => g.name), ['diamond_pickaxe', 'diamond_sword', 'diamond_axe', 'diamond_shovel'])
})

test('nextUpgrade: no wood -> chop a tree, logs -> planks for the wooden pickaxe', () => {
  const a = first(rw({}))
  assert.equal(a.goal, 'wooden_pickaxe')
  assert.deepEqual([a.step?.do, (a.step as any).block], ['mine', 'oak_log'])
  const b = first(rw({ oak_log: 3 }))
  assert.deepEqual([b.step?.do, (b.step as any).item], ['craft', 'oak_planks'])
  // no trees and no searching: nothing to do (and it says why)
  const c = first(rw({}, { blocks: {}, can: { search: false } }))
  assert.equal(c.goal, null)
  assert.match(c.n.skipped[0]!.why, /oak log|log/)
})

test('nextUpgrade: wooden pickaxe -> cobblestone, then the stone tools', () => {
  const a = first(rw({ wooden_pickaxe: 1, wooden_sword: 1, oak_planks: 8 }))
  assert.equal(a.goal, 'stone_pickaxe')
  assert.deepEqual([a.step?.do, (a.step as any).block], ['mine', 'stone'])
  const c = first(rw({ wooden_pickaxe: 1, wooden_sword: 1, oak_planks: 8, cobblestone: 3 }))
  assert.deepEqual([c.step?.do, (c.step as any).item], ['craft', 'stick'])
  assert.ok(cheapPlan(c.n.plan!))
  // cobbled deepslate counts as stone
  const d = first(rw({ wooden_pickaxe: 1, wooden_sword: 1, stick: 4, cobbled_deepslate: 3 }, { stations: { crafting_table: true } }))
  assert.deepEqual([d.step?.do, (d.step as any).item], ['craft', 'stone_pickaxe'])
})

test('nextUpgrade: stone -> iron needs ore, a furnace and fuel', () => {
  const stone = { stone_pickaxe: 1, stone_axe: 1, stone_shovel: 1, stone_sword: 1, oak_planks: 10 }
  const none = first(rw(stone))
  assert.equal(none.goal, null, 'no iron known and no prospecting: stops at stone')
  assert.match(none.n.skipped[0]!.why, /iron ore/)
  const p = first(rw(stone, { can: { prospect: true } }))
  // the cobblestone for the furnace is at hand: mined before the prospecting trip for iron
  assert.deepEqual([p.step?.do, (p.step as any).block], ['mine', 'stone'])
  assert.ok(p.n.plan!.steps.some(s => s.do === 'mine' && s.search && /iron_ore/.test(s.block)), 'prospecting digs for iron')
  const g = first(rw(stone, { blocks: { iron_ore: { dist: 10 }, stone: { dist: 3 } } }))
  assert.deepEqual([g.step?.do, (g.step as any).block], ['mine', 'iron_ore'])
  assert.equal(cheapPlan(g.n.plan!), false)
  const f = first(rw({ ...stone, raw_iron: 3, cobblestone: 8 }, { stations: { crafting_table: true } }))
  assert.deepEqual([f.step?.do, (f.step as any).item], ['craft', 'furnace'])
  const coal = first(rw({ ...stone, raw_iron: 3, coal: 1 }, { stations: { furnace: true } }))
  assert.deepEqual([coal.step?.do, (coal.step as any).input, (coal.step as any).fuel], ['smelt', 'raw_iron', 'coal'])
  const craft = first(rw({ ...stone, iron_ingot: 3 }, { stations: { crafting_table: true } }))
  assert.deepEqual(craft.n.plan!.steps.map(s => s.do === 'craft' && s.item), ['stick', 'iron_pickaxe'])
})

test('nextUpgrade: no coal: wood burns (planks, or charcoal when that is cheaper), nothing to burn: chop', () => {
  const stone = { stone_pickaxe: 1, stone_axe: 1, stone_shovel: 1, stone_sword: 1 }
  const few = first(rw({ ...stone, raw_iron: 3, oak_planks: 4 }, { stations: { furnace: true } }))
  assert.deepEqual([few.step?.do, (few.step as any).fuel], ['smelt', 'oak_planks'])
  const iron = first(rw({ ...stone, raw_iron: 9, charcoal: 2 }, { stations: { furnace: true } }))
  assert.deepEqual([iron.step?.do, (iron.step as any).fuel], ['smelt', 'charcoal'])
  const logs = first(rw({ ...stone, raw_iron: 9 }, { stations: { furnace: true } }))
  assert.deepEqual([logs.step?.do, (logs.step as any).block], ['mine', 'oak_log'])
})

test('nextUpgrade: raw iron and cobblestone but no table and no wood: logs first (the live mine trip came up with no planks)', () => {
  const stone = { stone_pickaxe: 1, stone_axe: 1, stone_shovel: 1, stone_sword: 1, raw_iron: 6, cobblestone: 40, coal: 4 }
  assert.deepEqual([first(rw(stone)).step?.do, (first(rw(stone)).step as any).block], ['mine', 'oak_log'])
  assert.deepEqual((first(rw(stone, { stations: { crafting_table: true } })).step as any).item, 'furnace')
})

test('nextUpgrade: no more iron to be had: the ingots go to the first thing they pay for (the shield)', () => {
  const stone = { stone_pickaxe: 1, stone_axe: 1, stone_shovel: 1, stone_sword: 1, oak_planks: 8, iron_pickaxe: 1, iron_ingot: 2 }
  const n = nextUpgrade(rw(stone, { stations: { crafting_table: true } }), kb, { bucket: true, shield: true })
  assert.equal(n.goal, 'shield')
  assert.equal(n.skipped[0]!.goal, 'bucket')
})

test('nextUpgrade: diamonds only from diamonds held or ore in sight, never dug for', () => {
  const iron = { iron_pickaxe: 1, iron_axe: 1, iron_shovel: 1, iron_sword: 1, stick: 4 }
  assert.equal(first(rw({ ...iron, diamond: 3 })).goal, null, 'upTo iron by default')
  assert.equal(first(rw({ ...iron, diamond: 3 }, { stations: { crafting_table: true } }), { upTo: 'diamond' }).goal, 'diamond_pickaxe')
  assert.equal(first(rw(iron, { can: { prospect: true } }), { upTo: 'diamond' }).goal, null)
  const seen = first(rw(iron, { blocks: { diamond_ore: { dist: 9 } } }), { upTo: 'diamond' })
  assert.deepEqual([seen.step?.do, (seen.step as any).block], ['mine', 'diamond_ore'])
})

test('heldTier', () => {
  assert.equal(heldTier({ wooden_pickaxe: 1, stone_pickaxe: 1 }, 'pickaxe'), 'stone')
  assert.equal(heldTier({ oak_planks: 4 }, 'axe'), 'none')
})

test('planWood: cobblestone without a pickaxe plans the wood for one', () => {
  const p = planWood({ cobblestone: 64 }, {})
  assert.equal(p.mine.cobblestone, 64)
  assert.ok(p.logsToChop >= 2, `logs ${p.logsToChop}`) // 3 planks + 2 sticks (2 planks) + table (4) = 9 planks -> 3 logs
  assert.equal(p.needTable, true)
  assert.equal(planWood({ cobblestone: 64 }, { wooden_pickaxe: 1 }).logsToChop, 0)
})

test('wood accounting: logs broken vs wood kept', () => {
  assert.equal(woodUnits({ oak_log: 2, oak_planks: 3, stick: 4, crafting_table: 1, wooden_axe: 1 }), 8 + 3 + 2 + 4 + 4)
  const b = woodBalance({ spruce_log: 10, dirt: 3 }, {}, { spruce_log: 2, spruce_planks: 28, stick: 4 })
  assert.deepEqual(b, { broken: 10, kept: 9.5, lost: 0.5 })
  // crafting doesn't change the balance
  assert.equal(woodBalance({ oak_log: 4 }, { oak_log: 0 }, { oak_planks: 16 }).lost, 0)
  // logs left behind show up as lost
  assert.equal(woodBalance({ oak_log: 8 }, {}, { oak_log: 5 }).lost, 3)
  assert.equal(perMinute(30, 60_000), 30)
  assert.equal(perMinute(0, 1000), 0)
})

// ------------------------------------------------------------------ strip mine safety

function world (blocks: Record<string, string>, fill = 'stone'): BlockLook {
  return (p: P) => {
    const name = blocks[`${p.x},${p.y},${p.z}`] ?? (p.y >= 64 ? 'air' : fill)
    return { name, solid: !/air|water|lava/.test(name) }
  }
}

test('planStep: staircase digs forward and down, never straight down', () => {
  const at = world({})
  const feet = { x: 0, y: 64, z: 0 }
  const plan = planStep(at, feet, { x: 1, z: 0 }, true)
  assert.ok(typeof plan !== 'string')
  assert.deepEqual(plan.stand, { x: 1, y: 63, z: 0 })
  assert.deepEqual(plan.dig, [{ x: 1, y: 65, z: 0 }, { x: 1, y: 64, z: 0 }, { x: 1, y: 63, z: 0 }])
  assert.ok(plan.dig.every(p => p.x !== feet.x || p.z !== feet.z), 'nothing under our own feet')
})

test('planStep: refuses lava, water, caves below and unloaded blocks', () => {
  const feet = { x: 0, y: 60, z: 0 }
  const dir = { x: 1, z: 0 }
  assert.match(planStep(world({ '2,60,0': 'lava' }), feet, dir, false) as string, /lava/)
  assert.match(planStep(world({ '1,62,0': 'water' }), feet, dir, false) as string, /water/)
  assert.match(planStep(world({ '1,59,0': 'cave_air' }), feet, dir, false) as string, /no floor/)
  assert.match(planStep(world({ '1,58,0': 'air' }), feet, dir, true) as string, /no floor/)
  const unloaded: BlockLook = p => p.x > 1 ? null : { name: 'stone', solid: true }
  assert.match(planStep(unloaded, feet, dir, false) as string, /unloaded|not loaded/)
  assert.match(planStep(world({ '1,62,0': 'gravel' }), feet, dir, false) as string, /gravel above/)
  // a player's block in the way is not ours to dig
  const allowed = (_p: P, name: string) => name !== 'oak_planks'
  assert.match(planStep(world({ '1,61,0': 'oak_planks' }), feet, dir, false, allowed) as string, /not mine/)
})

test('planStep: flat strip widens with safe side blocks only', () => {
  const feet = { x: 0, y: 50, z: 0 }
  const plan = planStep(world({ '1,50,-2': 'lava' }), feet, { x: 1, z: 0 }, false, () => true, true)
  assert.ok(typeof plan !== 'string')
  // the side block touching the lava is skipped, the other three are mined
  assert.ok(!plan.side.some(p => p.y === 50 && p.z === -1), JSON.stringify(plan.side))
  assert.equal(plan.side.length, 3)
})

test('digHazard and standHazard', () => {
  assert.equal(digHazard(world({}), { x: 0, y: 40, z: 0 }), null)
  assert.match(digHazard(world({ '0,40,0': 'water' }), { x: 0, y: 40, z: 0 })!, /water/)
  assert.equal(standHazard(world({}), { x: 0, y: 40, z: 0 }), null)
  assert.match(standHazard(world({ '0,39,0': 'lava' }), { x: 0, y: 40, z: 0 })!, /lava/)
  assert.equal(inStoneLayer(world({}), { x: 0, y: 50, z: 0 }, { x: 1, z: 0 }), true)
  assert.equal(inStoneLayer(world({ '1,51,0': 'dirt' }), { x: 0, y: 50, z: 0 }, { x: 1, z: 0 }), false)
})

// ------------------------------------------------------------------ material choice

test('chooseWallMaterial', () => {
  const base = { need: 194, planks: 0, cobble: 0, trees: 20, stone: true, pickaxe: true }
  assert.equal(chooseWallMaterial({ ...base, planks: 200 }), 'planks', 'already have planks')
  assert.equal(chooseWallMaterial({ ...base, cobble: 194 }), 'cobblestone', 'already have cobble')
  assert.equal(chooseWallMaterial({ ...base, trees: 2 }), 'cobblestone', 'few trees')
  assert.equal(chooseWallMaterial({ ...base, pickaxe: false }), 'planks', 'no pickaxe')
  assert.equal(chooseWallMaterial({ ...base, stone: false, trees: 2 }), 'planks', 'no stone')
})

test('junkToToss: frees slots with junk only, keeps a reserve and the job\'s items', () => {
  const stacks = [
    { name: 'oak_log', count: 30 }, { name: 'rotten_flesh', count: 3 }, { name: 'oak_sapling', count: 5 },
    { name: 'oak_sapling', count: 12 }, { name: 'dirt', count: 64 }, { name: 'wheat_seeds', count: 10 }
  ]
  assert.deepEqual(junkToToss(stacks, 1), [{ name: 'rotten_flesh', count: 3 }])
  // saplings: 17 held, 8 kept, so only the 5-stack can go; dirt (64 kept) and seeds (10 < 16) stay
  assert.deepEqual(junkToToss(stacks, 3), [{ name: 'rotten_flesh', count: 3 }, { name: 'oak_sapling', count: 5 }])
  assert.deepEqual(junkToToss(stacks, 2, new Set(['rotten_flesh'])), [{ name: 'oak_sapling', count: 5 }])
  assert.deepEqual(junkToToss(stacks, 0), [])
})

test('drop watch: notices digging that yields nothing and says why', async () => {
  const { dropWatch, harvestProblem } = await import('../src/skills/toolkit.ts')
  const items: { name: string, count: number }[] = [{ name: 'cobblestone', count: 3 }]
  const bot: any = {
    inventory: { items: () => items, slots: Array(46).fill(null) },
    entities: {}, entity: { position: { distanceTo: () => 0 } },
    heldItem: { name: 'cobblestone' }
  }
  const stone: any = { name: 'stone', material: 'mineable/pickaxe', harvestTools: { 1: true } }
  assert.match(harvestProblem(bot, stone)!, /stone drops nothing without a pickaxe \(holding cobblestone\)/)
  const w = dropWatch(bot, 3)
  assert.equal(w.dug(stone), null)
  assert.equal(w.dug(stone), null)
  assert.match(w.dug(stone)!, /dug 3 blocks in a row and got nothing: stone drops nothing without a pickaxe/)
  items.push({ name: 'cobblestone', count: 1 }) // a gain resets it
  assert.equal(w.dug(stone), null); assert.equal(w.dug(stone), null); assert.equal(w.dug(stone), null)
  bot.heldItem = { name: 'stone_pickaxe' }
  assert.equal(harvestProblem(bot, stone), null)
})

test('ironChain: pickaxe, bucket, shield, chestplate, leggings, helmet, boots, then sword, axe, shovel', async () => {
  const { ironChain } = await import('../src/skills/progression.ts')
  const stone = { stone_pickaxe: 1, stone_axe: 1, stone_shovel: 1, stone_sword: 1 }
  assert.deepEqual(ironChain(stone, undefined, { armour: true, bucket: true, shield: true }).map(w => w.item),
    ['iron_pickaxe', 'bucket', 'shield', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots', 'iron_sword', 'iron_axe', 'iron_shovel'])
  // a water bucket counts, worn armour counts (heldCounts), a diamond chestplate covers its slot
  assert.deepEqual(ironChain({ ...stone, iron_pickaxe: 1, water_bucket: 1, shield: 1, iron_helmet: 1, diamond_chestplate: 1 }, undefined, { armour: true, bucket: true, shield: true }).map(w => w.item),
    ['iron_leggings', 'iron_boots', 'iron_sword', 'iron_axe', 'iron_shovel'])
  // the farm needs water now: the bucket goes first
  assert.deepEqual(ironChain(stone, undefined, { bucket: true, bucketFirst: true }).map(w => w.item).slice(0, 2), ['bucket', 'iron_pickaxe'])
  assert.deepEqual(ironChain(stone).map(w => w.item), ['iron_pickaxe', 'iron_sword', 'iron_axe', 'iron_shovel'], 'defaults: tools only')
})

