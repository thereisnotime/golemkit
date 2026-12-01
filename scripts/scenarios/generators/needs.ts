// Needs scenarios: "missing something it needs". The bot gets no task: its own behaviours have
// to notice the need and meet it, so a gate that waits forever shows up as a timeout.
// docs/guide/scenarios.md#needs
import { G, TREE_SPECIES, around, fill, offset, resetGround, summon, tree, type Generator, type P3 } from '../mc.ts'

const tag = (seed: number) => `scn${seed}`
const ground = (c: { x: number, z: number }): P3 => ({ x: c.x, y: G + 1, z: c.z })
const ANY = (names: string[]) => names.map(n => `^${n}$`)

const toolsFromScratch: Generator = {
  kind: 'tools_from_scratch',
  category: 'needs',
  description: 'empty inventory by day, 3 to 6 trees 6 to 20 blocks out, stone only under the dirt or in a boulder; make a stone pickaxe and a stone sword (or better)',
  make (rng, c, seed) {
    const area = around(c, 30)
    const build = [...resetGround(area)]
    const n = rng.int(3, 6)
    const species = rng.pick(TREE_SPECIES.filter(s => s !== 'dark_oak'))
    for (let i = 0; i < n; i++) {
      const o = offset(rng, c, rng.int(6, 20))
      build.push(...tree({ x: o.x, y: G + 1, z: o.z }, species, rng.int(5, 7), 2).cmds)
    }
    const boulder = rng.chance(0.5)
    if (boulder) {
      const b = offset(rng, c, rng.int(5, 12))
      build.push(...fill({ x1: b.x - 1, y1: G + 1, z1: b.z - 1, x2: b.x + 1, y2: G + 2, z2: b.z + 1 }, 'stone'))
    }
    return {
      title: `${n} ${species} trees, ${boulder ? 'a stone boulder' : 'stone only underground'}`,
      timeLimitS: 480,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: [], home: ground(c) }, time: 1000, afterSpawn: [], tag: tag(seed) },
      goal: { type: 'items', all: [ANY(['stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe']), ANY(['stone_sword', 'iron_sword', 'diamond_sword'])] }
    }
  }
}

const woodBehindDrop: Generator = {
  kind: 'wood_behind_drop',
  category: 'needs',
  description: 'on a bare plateau (4 to 10 high, 9 to 13 wide) with no tree on it; the only trees are below, past the edge; get wood (logs, planks or a wooden tool)',
  make (rng, c, seed) {
    const area = around(c, 30)
    const h = rng.int(4, 10)
    const half = rng.int(4, 6)
    const build = [
      ...resetGround(area),
      ...fill({ x1: c.x - half, y1: G + 1, z1: c.z - half, x2: c.x + half, y2: G + h - 1, z2: c.z + half }, 'stone'),
      ...fill({ x1: c.x - half, y1: G + h, z1: c.z - half, x2: c.x + half, y2: G + h, z2: c.z + half }, 'grass_block')
    ]
    const n = rng.int(2, 4)
    const species = rng.pick(TREE_SPECIES.filter(s => s !== 'dark_oak'))
    for (let i = 0; i < n; i++) {
      const o = offset(rng, c, half + rng.int(4, 10))
      build.push(...tree({ x: o.x, y: G + 1, z: o.z }, species, rng.int(5, 7), 2).cmds)
    }
    const top = { x: c.x, y: G + h + 1, z: c.z }
    return {
      title: `plateau ${h} high, ${n} ${species} trees below`,
      timeLimitS: 300,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: top, inventory: [], home: top }, time: 1000, afterSpawn: [], tag: tag(seed) },
      goal: { type: 'items', all: [['_log$', '_planks$', '^crafting_table$', '^wooden_(pickaxe|axe|sword|shovel)$']] }
    }
  }
}

const foodAnimals: Generator = {
  kind: 'food_animals',
  category: 'needs',
  description: 'hungry (food 4 to 8) with no food, 3 to 6 animals (cows, pigs, sheep, chickens) 8 to 24 blocks out, sometimes a sword; eat until food is 6 higher',
  make (rng, c, seed) {
    const area = around(c, 32, G - 4, G + 16)
    const food = rng.int(4, 8)
    const n = rng.int(3, 6)
    const kinds: string[] = []
    const mobs: string[] = []
    for (let i = 0; i < n; i++) {
      const m = rng.pick(['cow', 'pig', 'sheep', 'chicken'])
      kinds.push(m)
      mobs.push(summon(m, ground(offset(rng, c, rng.int(8, 24))), tag(seed)))
    }
    const sword = rng.chance(0.4)
    return {
      title: `food ${food}, ${kinds.join(', ')}${sword ? ', wooden sword' : ''}`,
      timeLimitS: 300,
      pass: 'reach',
      setup: { origin: c, area, build: resetGround(area, 4, 16), bot: { pos: ground(c), inventory: sword ? ['wooden_sword'] : [], food, home: ground(c) }, time: 1000, afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'food', atLeast: Math.min(20, food + 6) }
    }
  }
}

const bedNeeded: Generator = {
  kind: 'bed_needed',
  category: 'needs',
  description: 'evening, no bed: sheep around and 10 to 12 planks in hand (sometimes shears), or string only (12) and planks; get a bed (in hand or placed by home)',
  make (rng, c, seed) {
    const area = around(c, 30, G - 4, G + 16)
    const variant = rng.pick(['sheep', 'sheep_shears', 'string'] as const)
    const mobs: string[] = []
    if (variant !== 'string') for (let i = rng.int(3, 5); i > 0; i--) mobs.push(summon('sheep', ground(offset(rng, c, rng.int(6, 16))), tag(seed)))
    // planks for the table and the bed (7), and for a wooden sword when it has none (the weapon goal comes first)
    const planks = `oak_planks ${rng.int(10, 12)}`
    const inv = variant === 'string' ? ['string 12', planks] : variant === 'sheep_shears' ? ['shears', planks] : [planks, 'wooden_sword']
    const home = ground(c)
    return {
      title: `no bed, ${variant.replace('_', ' + ')}`,
      timeLimitS: 300,
      pass: 'reach',
      setup: { origin: c, area, build: resetGround(area, 4, 16), bot: { pos: home, inventory: inv, home }, time: 11_000, afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'bed', near: home, radius: 12 }
    }
  }
}

const shelterBedFirst: Generator = {
  kind: 'shelter_bed_first',
  category: 'needs',
  description: 'a fortress run starts on flat grass with trees and sheep about (fortress.go, rings round the start, two looks): settle a site and put the bed down there first, before any wall; the bed placed near the start (not in hand) within 4 minutes',
  make (rng, c, seed) {
    const area = around(c, 48, G - 4, G + 16)
    const build = [...resetGround(area, 4, 16)]
    const species = rng.pick(TREE_SPECIES.filter(s => s !== 'dark_oak'))
    // trees out past the footprints (rings of 14, 25x25 footprints), so the sites stay clear
    for (let i = rng.int(3, 5); i > 0; i--) { const o = offset(rng, c, rng.int(32, 40)); build.push(...tree({ x: o.x, y: G + 1, z: o.z }, species, rng.int(5, 7), 2).cmds) }
    const mobs: string[] = []
    for (let i = rng.int(2, 4); i > 0; i--) mobs.push(summon('sheep', ground(offset(rng, c, rng.int(10, 30))), tag(seed)))
    const home = ground(c)
    const inv = ['white_bed', `oak_log ${rng.int(4, 8)}`, 'stone_sword', 'stone_pickaxe', `cobblestone ${rng.int(0, 32)}`]
    return {
      title: `fortress run from flat grass, ${inv.slice(1).join(', ')}`,
      timeLimitS: 240,
      pass: 'reach',
      setup: {
        origin: c, area, build, bot: { pos: home, inventory: inv, home }, time: 1000, afterSpawn: mobs, tag: tag(seed),
        settings: { fortress: { go: true, run: String(seed), scoutFrom: 'here', rings: [14], bearings: 4, maxLooks: 2, spawnMin: 0, spawnMax: 100000, tell: false } }
      },
      goal: { type: 'all', of: [{ type: 'not', of: { type: 'items', all: [['_bed$']] } }, { type: 'bed', near: home, radius: 40 }] }
    }
  }
}

export const NEEDS: Generator[] = [toolsFromScratch, woodBehindDrop, foodAnimals, bedNeeded, shelterBedFirst]
