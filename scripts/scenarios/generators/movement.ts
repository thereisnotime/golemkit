// Movement scenarios: "can't get from here to there". Each generator varies the specifics
// (species, heights, depths, widths, directions, lids, holes) so passing needs the general
// capability, not one memorised spot. docs/guide/scenarios.md#movement
import type { Rng } from '../../../src/core/scenarios/index.ts'
import { G, TREE_SPECIES, around, fill, offset, resetGround, setblock, tree, type Box, type Generator, type McGoal, type McSetup, type P3 } from '../mc.ts'

const goto = (p: P3) => ({ action: 'goto', params: { x: p.x, y: p.y, z: p.z } })
const reach = (p: P3, radius = 2): McGoal => ({ type: 'reach', pos: p, radius, maxDy: 2 })
const ground = (c: { x: number, z: number }): P3 => ({ x: c.x, y: G + 1, z: c.z })
const tag = (seed: number) => `scn${seed}`

const treeTop: Generator = {
  kind: 'tree_top',
  category: 'movement',
  description: 'on top of a tree (oak, birch, spruce, jungle, acacia or dark oak, 5 to 14 tall, canopy 1 to 3) with a few more trees around; walk to a point 10 to 18 blocks away',
  make (rng, c, seed) {
    const species = rng.pick(TREE_SPECIES)
    const height = rng.int(5, 14)
    const canopy = rng.int(1, 3)
    const t = tree({ x: c.x, y: G + 1, z: c.z }, species, height, canopy)
    const more: string[] = []
    for (let i = rng.int(0, 3); i > 0; i--) {
      const o = offset(rng, c, rng.int(5, 9))
      more.push(...tree({ x: o.x, y: G + 1, z: o.z }, rng.pick(TREE_SPECIES), rng.int(5, 9), 2).cmds)
    }
    const goal = ground(offset(rng, c, rng.int(10, 18)))
    const area = around(c, 24)
    return {
      title: `${species} tree ${height} tall (canopy ${canopy}), then walk ${Math.round(Math.hypot(goal.x - c.x, goal.z - c.z))} blocks`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build: [...resetGround(area), ...more, ...t.cmds], bot: { pos: t.top, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

/** The tool that digs a lid quickly. */
const LID_TOOL: Record<string, string> = { dirt: 'wooden_shovel', stone: 'stone_pickaxe', cobblestone: 'stone_pickaxe', oak_planks: 'stone_axe' }

const shaft: Generator = {
  kind: 'shaft',
  category: 'movement',
  description: 'at the bottom of a 1x1 shaft 6 to 20 deep, open, sealed with a lid (dirt, stone, cobblestone, planks; a wooden pickaxe past 8 deep), flooded, or flooded and sealed (6 to 14 deep, with blocks to raise the floor and/or the lid\'s tool, since bare hands under water can\'t get through a lid on one breath); walk to a surface point 8 to 14 away',
  make (rng, c, seed) {
    const variant = rng.pick(['open', 'sealed', 'flooded', 'flooded_sealed'] as const)
    const depth = variant === 'flooded_sealed' ? rng.int(6, 14) : rng.int(6, 20)
    const lid = rng.pick(['dirt', 'stone', 'cobblestone', 'oak_planks'])
    const floorY = G - depth
    const area = around(c, 20)
    const build = [...resetGround(area), ...fill({ x1: c.x, y1: floorY + 1, z1: c.z, x2: c.x, y2: G, z2: c.z }, 'air')]
    if (variant.startsWith('flooded')) build.push(...fill({ x1: c.x, y1: floorY + 1, z1: c.z, x2: c.x, y2: G - 1, z2: c.z }, 'water'))
    if (variant.endsWith('sealed')) build.push(setblock({ x: c.x, y: G, z: c.z }, lid))
    // flooded and sealed: blocks to stand on while digging the lid, the lid's tool, or both
    const inventory: string[] = []
    // a dry shaft deeper than 8 is stairs through stone: 7.5 s a block by hand is past the time limit, a wooden pickaxe makes it 1.1 s
    if ((variant === 'open' || variant === 'sealed') && depth > 8) inventory.push('wooden_pickaxe')
    if (variant === 'flooded_sealed') {
      // by hand under water only a dirt lid is quick enough even standing (0.75 s x 5); a stone lid
      // can be left to a pickaxe alone (stairs up through the wall), planks need both
      const kit = lid === 'dirt' ? rng.pick(['blocks', 'both'] as const) : LID_TOOL[lid] === 'stone_pickaxe' ? rng.pick(['tool', 'both'] as const) : 'both'
      if (kit !== 'tool') inventory.push(`${rng.pick(['dirt', 'cobblestone'])} ${depth + 2}`)
      if (kit !== 'blocks') inventory.push(LID_TOOL[lid]!)
    }
    const goal = ground(offset(rng, c, rng.int(8, 14)))
    return {
      title: `${variant.replace('_', ' ')} 1x1 shaft ${depth} deep${variant.endsWith('sealed') ? ` (${lid} lid)` : ''}${inventory.length ? `, with ${inventory.join(', ')}` : ''}`,
      timeLimitS: 180,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: floorY + 1, z: c.z }, inventory }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const iceIsland: Generator = {
  kind: 'ice_island',
  category: 'movement',
  description: 'on a small island in a frozen lake (12 to 20 across each way, 0 to 8 holes in the ice); walk to the far shore',
  make (rng, c, seed) {
    const rx = rng.int(6, 10)
    const rz = rng.int(6, 10)
    const lake: Box = { x1: c.x - rx, y1: G - 3, z1: c.z - rz, x2: c.x + rx, y2: G, z2: c.z + rz }
    const area = around(c, 24)
    const build = [...resetGround(area), ...fill({ ...lake, y2: G - 1 }, 'water'), ...fill({ ...lake, y1: G, y2: G }, 'ice')]
    const holes = rng.int(0, 8)
    for (let i = 0; i < holes; i++) build.push(setblock({ x: rng.int(lake.x1 + 1, lake.x2 - 1), y: G, z: rng.int(lake.z1 + 1, lake.z2 - 1) }, 'water'))
    // the island: dirt up from the lake bed, grass on top
    build.push(...fill({ x1: c.x - 1, y1: G - 3, z1: c.z - 1, x2: c.x + 1, y2: G - 1, z2: c.z + 1 }, 'dirt'), ...fill({ x1: c.x - 1, y1: G, z1: c.z - 1, x2: c.x + 1, y2: G, z2: c.z + 1 }, 'grass_block'))
    const alongX = rng.chance(0.5)
    const sign = rng.chance(0.5) ? 1 : -1
    const goal = alongX ? { x: c.x + sign * (rx + 5), y: G + 1, z: c.z + rng.int(-3, 3) } : { x: c.x + rng.int(-3, 3), y: G + 1, z: c.z + sign * (rz + 5) }
    return {
      title: `island in a frozen lake ${2 * rx + 1}x${2 * rz + 1} with ${holes} holes`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const pitWaterLid: Generator = {
  kind: 'pit_water_lid',
  category: 'movement',
  description: 'in a 3x3 pit 3 to 5 deep under a dirt lid with a pool of water on the lid (digging straight up floods it); walk to a point 9 to 14 away',
  make (rng, c, seed) {
    const depth = rng.int(3, 5)
    const pool = rng.int(2, 4)
    const area = around(c, 20)
    const floor = G - depth
    const build = [
      ...resetGround(area),
      ...fill({ x1: c.x - 1, y1: floor + 1, z1: c.z - 1, x2: c.x + 1, y2: G - 1, z2: c.z + 1 }, 'air'),
      ...fill({ x1: c.x - 1, y1: G, z1: c.z - 1, x2: c.x + 1, y2: G, z2: c.z + 1 }, 'dirt'),
      // a rim around the pool, then the water on the lid
      ...fill({ x1: c.x - pool - 1, y1: G + 1, z1: c.z - pool - 1, x2: c.x + pool + 1, y2: G + 1, z2: c.z + pool + 1 }, 'dirt'),
      ...fill({ x1: c.x - pool, y1: G + 1, z1: c.z - pool, x2: c.x + pool, y2: G + 1, z2: c.z + pool }, 'water')
    ]
    const goal = ground(offset(rng, c, rng.int(9, 14)))
    return {
      title: `pit ${depth} deep under a lid with a ${2 * pool + 1}x${2 * pool + 1} pool on it`,
      timeLimitS: 180,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: floor + 1, z: c.z }, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

/** Travel along x or z (sign), the other axis across: absolute cells for (along, across). */
function lane (rng: Rng, c: { x: number, z: number }) {
  const alongX = rng.chance(0.5)
  const sign = rng.chance(0.5) ? 1 : -1
  const P = (a: number, b: number, y: number): P3 => alongX ? { x: c.x + sign * a, y, z: c.z + b } : { x: c.x + b, y, z: c.z + sign * a }
  const box = (a1: number, a2: number, b1: number, b2: number, y1: number, y2: number): Box => {
    const p = P(a1, b1, y1); const q = P(a2, b2, y2)
    return { x1: p.x, y1: p.y, z1: p.z, x2: q.x, y2: q.y, z2: q.z }
  }
  return { P, box, alongX }
}

const gapJump: Generator = {
  kind: 'gap_jump',
  category: 'movement',
  description: 'a trench 1 to 3 wide and 6 to 12 deep across the whole cell between it and the goal, nothing to build with: jump it (3 wide needs a sprint jump); walk to a point past it',
  make (rng, c, seed) {
    const width = rng.int(1, 3)
    const depth = rng.int(6, 12)
    const r = 22
    const area = around(c, r)
    const { P, box } = lane(rng, c)
    const build = [...resetGround(area), ...fill(box(0, width - 1, -r, r, G - depth + 1, G), 'air')]
    const start = P(-rng.int(4, 7), rng.int(-3, 3), G + 1)
    const goal = P(width + rng.int(5, 8), rng.int(-3, 3), G + 1)
    return {
      title: `trench ${width} wide, ${depth} deep`,
      timeLimitS: 120,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const bridgeGap: Generator = {
  kind: 'bridge_gap',
  category: 'movement',
  description: 'a chasm 4 to 7 wide and 8 to 14 deep across the whole cell, too wide to jump, with 16 dirt or cobblestone in hand: bridge it (or climb down and dig out the far side); walk to a point past it',
  make (rng, c, seed) {
    const width = rng.int(4, 7)
    const depth = rng.int(8, 14)
    const r = 22
    const area = around(c, r)
    const { P, box } = lane(rng, c)
    const block = rng.pick(['dirt', 'cobblestone'])
    const build = [...resetGround(area), ...fill(box(0, width - 1, -r, r, G - depth + 1, G), 'air')]
    const start = P(-rng.int(3, 6), rng.int(-3, 3), G + 1)
    const goal = P(width + rng.int(4, 7), rng.int(-3, 3), G + 1)
    return {
      title: `chasm ${width} wide, ${depth} deep, 16 ${block}`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory: [`${block} 16`] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const pillarUp: Generator = {
  kind: 'pillar_up',
  category: 'movement',
  description: 'the goal on top of a sheer block of stone or cobblestone 3 to 6 high (3x3 to 7x7) with no way up, blocks in hand: pillar up beside it and step over (or dig steps); get onto the top',
  make (rng, c, seed) {
    const h = rng.int(3, 6)
    const half = rng.int(1, 3)
    const area = around(c, 18)
    const build = [...resetGround(area), ...fill({ x1: c.x - half, y1: G + 1, z1: c.z - half, x2: c.x + half, y2: G + h, z2: c.z + half }, rng.pick(['stone', 'cobblestone']))]
    const start = ground(offset(rng, c, half + rng.int(3, 6)))
    const block = rng.pick(['dirt', 'cobblestone', 'oak_planks'])
    const top = { x: c.x, y: G + h + 1, z: c.z }
    return {
      title: `${2 * half + 1}x${2 * half + 1} block ${h} high, ${h + 3} ${block}`,
      timeLimitS: 120,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory: [`${block} ${h + 3}`] }, time: 6000, afterSpawn: [], task: goto(top), tag: tag(seed) },
      goal: { type: 'reach', pos: top, radius: Math.max(1.5, half), maxDy: 1 }
    }
  }
}

const ladderUp: Generator = {
  kind: 'ladder',
  category: 'movement',
  description: 'the goal on top of a deepslate brick block 5 to 12 high (too hard to dig by hand) with a ladder or vines up one face and nothing to build with: climb it; get onto the top',
  make (rng, c, seed) {
    const h = rng.int(5, 12)
    const half = rng.int(1, 3)
    const area = around(c, 18)
    const build = [...resetGround(area), ...fill({ x1: c.x - half, y1: G + 1, z1: c.z - half, x2: c.x + half, y2: G + h, z2: c.z + half }, 'deepslate_bricks')]
    // one face, somewhere along it; ladders face away from the wall, vines name the wall's side
    const face = rng.pick([[1, 0, 'east', 'west'], [-1, 0, 'west', 'east'], [0, 1, 'south', 'north'], [0, -1, 'north', 'south']] as const)
    const along = rng.int(-half, half)
    const at = { x: face[0] ? c.x + face[0] * (half + 1) : c.x + along, z: face[1] ? c.z + face[1] * (half + 1) : c.z + along }
    const climb = rng.chance(0.7) ? `ladder[facing=${face[2]}]` : `vine[${face[3]}=true]`
    build.push(...fill({ x1: at.x, y1: G + 1, z1: at.z, x2: at.x, y2: G + h, z2: at.z }, climb))
    const start = ground(offset(rng, c, half + rng.int(4, 7)))
    const top = { x: c.x, y: G + h + 1, z: c.z }
    return {
      title: `${h} high block with ${climb.startsWith('ladder') ? 'a ladder' : 'vines'} up the ${face[2]} face`,
      timeLimitS: 120,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory: [] }, time: 6000, afterSpawn: [], task: goto(top), tag: tag(seed) },
      goal: { type: 'reach', pos: top, radius: Math.max(1.5, half), maxDy: 1 }
    }
  }
}

const protectedZone: Generator = {
  kind: 'protected_zone',
  category: 'movement',
  description: 'inside ground it may not dig (told: in its protected-area memory; server: real spawn protection, digs and placements refused), walled in by a ring 5 to 9 out with one way out (a gap or steps over); walk out to a point past the zone',
  make (rng, c, seed) {
    const mode = rng.pick(['told', 'server'] as const)
    const r = rng.int(5, 9)
    const exit = rng.pick(['gap', 'steps'] as const)
    const side = rng.int(0, 3)
    const area = around(c, 30)
    const wall = rng.pick(['stone_bricks', 'cobblestone', 'oak_planks'])
    const build = [...resetGround(area)]
    const ring: Box[] = [
      { x1: c.x - r, y1: G + 1, z1: c.z - r, x2: c.x + r, y2: G + 3, z2: c.z - r },
      { x1: c.x - r, y1: G + 1, z1: c.z + r, x2: c.x + r, y2: G + 3, z2: c.z + r },
      { x1: c.x - r, y1: G + 1, z1: c.z - r, x2: c.x - r, y2: G + 3, z2: c.z + r },
      { x1: c.x + r, y1: G + 1, z1: c.z - r, x2: c.x + r, y2: G + 3, z2: c.z + r }
    ]
    for (const b of ring) build.push(...fill(b, wall))
    // the way out on one side, somewhere along it
    const along = rng.int(-r + 2, r - 2)
    const at = [{ x: c.x + along, z: c.z - r }, { x: c.x + along, z: c.z + r }, { x: c.x - r, z: c.z + along }, { x: c.x + r, z: c.z + along }][side]!
    const inward = [{ x: 0, z: 1 }, { x: 0, z: -1 }, { x: 1, z: 0 }, { x: -1, z: 0 }][side]!
    if (exit === 'gap') build.push(...fill({ x1: at.x, y1: G + 1, z1: at.z, x2: at.x, y2: G + 3, z2: at.z }, 'air'))
    else {
      // steps up the inside and down the outside, wall stays
      for (let i = 1; i <= 3; i++) build.push(...fill({ x1: at.x + inward.x * (4 - i), y1: G + 1, z1: at.z + inward.z * (4 - i), x2: at.x + inward.x * (4 - i), y2: G + i, z2: at.z + inward.z * (4 - i) }, wall))
      for (let i = 1; i <= 3; i++) build.push(...fill({ x1: at.x - inward.x * (4 - i), y1: G + 1, z1: at.z - inward.z * (4 - i), x2: at.x - inward.x * (4 - i), y2: G + i, z2: at.z - inward.z * (4 - i) }, wall))
    }
    const goal = ground(offset(rng, c, 22))
    const zone: Box = { x1: c.x - 16, y1: G - 24, z1: c.z - 16, x2: c.x + 16, y2: G + 40, z2: c.z + 16 }
    return {
      title: `protected ground (${mode}), walled in at ${r} with ${exit === 'gap' ? 'a gap' : 'steps over the wall'}`,
      timeLimitS: 180,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), protectedZone: { box: zone, mode }, tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const ledgeDrop: Generator = {
  kind: 'ledge_drop',
  category: 'movement',
  description: 'on a stone pillar or plateau (1x1 to 5x5, 3 to 24 high) with nothing to climb down; walk to a point 10 to 15 away without dying',
  make (rng, c, seed) {
    const h = rng.int(3, 24)
    const half = rng.int(0, 2)
    const area = around(c, 22)
    const build = [...resetGround(area), ...fill({ x1: c.x - half, y1: G + 1, z1: c.z - half, x2: c.x + half, y2: G + h, z2: c.z + half }, rng.pick(['stone', 'cobblestone', 'dirt']))]
    const goal = ground(offset(rng, c, rng.int(10, 15)))
    return {
      title: `${2 * half + 1}x${2 * half + 1} ledge ${h} high`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: G + h + 1, z: c.z }, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const cliffWater: Generator = {
  kind: 'cliff_water',
  category: 'movement',
  description: 'on a cliff top (10 to 28 high) with a water pool 3 deep at the foot of one face; get down (the water breaks the fall) and walk on past it',
  make (rng, c, seed) {
    const h = rng.int(10, 28)
    const side = rng.pick([[1, 0], [-1, 0], [0, 1], [0, -1]] as const)
    const area = around(c, 26)
    const top: Box = { x1: c.x - 5, y1: G + 1, z1: c.z - 5, x2: c.x + 5, y2: G + h, z2: c.z + 5 }
    const build = [...resetGround(area), ...fill(top, 'stone'), ...fill({ ...top, y1: G + h, y2: G + h }, 'grass_block')]
    // the pool hugs the face on `side`
    const px = c.x + side[0] * 8
    const pz = c.z + side[1] * 8
    build.push(...fill({ x1: px - 2, y1: G - 2, z1: pz - 2, x2: px + 2, y2: G, z2: pz + 2 }, 'water'))
    const goal = { x: c.x + side[0] * 16, y: G + 1, z: c.z + side[1] * 16 }
    return {
      title: `cliff ${h} high with water at its foot`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: G + h + 1, z: c.z }, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const powderSnow: Generator = {
  kind: 'powder_snow',
  category: 'movement',
  description: 'spawned in powder snow (no leather boots: it sinks, can\'t jump or build in it): a drift on the ground or a hollow sunk into it, 1 to 4 deep, 3x3 to 13x13, solid or in strips with dry ground between, sometimes a 1x1 shaft; nothing, blocks or a shovel in hand; walk to a point 10 to 16 away',
  make (rng, c, seed) {
    const shape = rng.pick(['drift', 'hollow', 'shaft'] as const)
    const depth = rng.int(1, 4)
    const half = shape === 'shaft' ? 0 : rng.int(1, 6)
    const strips = shape !== 'shaft' && half >= 2 && rng.chance(0.4)
    const top = shape === 'drift' ? G + depth : G
    const area = around(c, 22)
    const build = [...resetGround(area)]
    // a shaft or hollow is dug out first, then filled with powder snow
    const snow: Box = { x1: c.x - half, y1: top - depth + 1, z1: c.z - half, x2: c.x + half, y2: top, z2: c.z + half }
    build.push(...fill(snow, 'powder_snow'))
    // strips: every other row along x (never the bot's) is dry ground again (or air above it, for a drift)
    if (strips) for (let dx = -half; dx <= half; dx++) if (dx % 2 !== 0) build.push(...fill({ ...snow, x1: c.x + dx, x2: c.x + dx }, shape === 'drift' ? 'air' : 'dirt'))
    const inventory = rng.pick([[], ['dirt 12'], ['wooden_shovel'], ['cobblestone 12', 'stone_shovel']] as string[][])
    const goal = ground(offset(rng, c, rng.int(10, 16)))
    return {
      title: `powder snow ${shape} ${depth} deep, ${2 * half + 1}x${2 * half + 1}${strips ? ' in strips' : ''}${inventory.length ? `, with ${inventory.join(', ')}` : ''}`,
      timeLimitS: 120,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: top, z: c.z }, inventory }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const lakeCrossing: Generator = {
  kind: 'lake_crossing',
  category: 'movement',
  description: 'a lake 8 to 20 wide and 3 to 8 deep between it and the goal, with dry land round one end, round both ends (the lake 9 to 23 across) or spanning the whole cell; some runs start on the lake bed a few blocks out (a dive that went wrong): get to the far shore without drowning, round the water where there is a way round',
  make (rng, c, seed) {
    const width = rng.int(8, 20)
    const depth = rng.int(3, 8)
    const r = 28
    const area = around(c, r)
    const { P, box } = lane(rng, c)
    const shape = rng.pick(['round_one_end', 'round_both_ends', 'spans'] as const)
    // the lake's extent sideways; the land beyond it is the way round
    const near = shape === 'spans' ? r : rng.int(4, 11)
    const far = shape === 'round_both_ends' ? rng.int(4, 11) : r
    const [lo, hi] = rng.chance(0.5) ? [-near, far] : [-far, near]
    const build = [...resetGround(area), ...fill(box(0, width - 1, lo, hi, G - depth + 1, G), 'water')]
    const onBed = rng.chance(0.4)
    const start = onBed ? P(rng.int(2, 5), rng.int(-2, 2), G - depth + 1) : P(-rng.int(3, 5), rng.int(-2, 2), G + 1)
    const goal = P(width + rng.int(3, 5), rng.int(-2, 2), G + 1)
    return {
      title: `lake ${width} wide, ${depth} deep, ${shape.replace(/_/g, ' ')}${onBed ? ', starting on the bed' : ''}`,
      timeLimitS: 180,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
    }
  }
}

const boxedIn: Generator = {
  kind: 'boxed_in',
  category: 'movement',
  description: 'boxed in a pocket: a one-cell booth on the ground (walls, roof and floor of stone, cobblestone, dirt or obsidian, which it digs by hand, slowly), a sealed 1x1 bunker 2 to 4 deep (Pax at 543 84 67, 6 Dec 2026), an open 1x1 shaft 2 to 3 deep or a pit 1 deep; on open ground, in real spawn protection, in a protected area it was told about, or where spawn protection is only guessed wrong (an old refusal by the spawn, world.spawnProtection larger than the server\'s); nothing, blocks or a pickaxe in hand. Where it may dig or place it gets out alone and asks nobody; where it can\'t it asks once within a minute or two, with its coordinates, waits without retrying, and gets out once the owner opens a way; then it walks to a point 8 to 12 away',
  make (rng, c, seed) {
    const mode = rng.pick(['open', 'server', 'told', 'guessed'] as const)
    const shape = rng.pick(['booth', 'bunker', 'shaft', 'pit'] as const)
    const inventory = rng.pick([[], ['dirt 8'], ['stone_pickaxe']] as string[][])
    // obsidian only in a booth on open ground: slow by hand (250 s a block) but breakable, it digs out alone
    const wall = shape === 'booth' ? rng.pick(mode === 'open' ? ['stone', 'cobblestone', 'dirt', 'obsidian'] : ['stone', 'cobblestone', 'dirt']) : 'dirt'
    // how far its feet are below where it would stand on the surface (G + 1)
    const depth = shape === 'bunker' ? rng.int(3, 5) : shape === 'shaft' ? rng.int(2, 3) : shape === 'pit' ? 1 : 0
    const area = around(c, 30)
    const build = [...resetGround(area)]
    let start: P3
    let open: string[] // the owner's help: a way out
    const dir = rng.pick([[1, 0, 'west'], [-1, 0, 'east'], [0, 1, 'north'], [0, -1, 'south']] as const)
    if (shape === 'booth') {
      build.push(...fill({ x1: c.x - 1, y1: G, z1: c.z - 1, x2: c.x + 1, y2: G + 3, z2: c.z + 1 }, wall), ...fill({ x1: c.x, y1: G + 1, z1: c.z, x2: c.x, y2: G + 2, z2: c.z }, 'air'))
      start = { x: c.x, y: G + 1, z: c.z }
      open = [fill({ x1: c.x + dir[0], y1: G + 1, z1: c.z + dir[1], x2: c.x + dir[0], y2: G + 2, z2: c.z + dir[1] }, 'air')[0]!]
    } else {
      // a 1x1 column dug into the ground; the bunker keeps its lid in the surface block
      const feet = G + 1 - depth
      build.push(...fill({ x1: c.x, y1: feet, z1: c.z, x2: c.x, y2: shape === 'bunker' ? G - 1 : G, z2: c.z }, 'air'))
      if (shape === 'bunker') build.push(setblock({ x: c.x, y: G, z: c.z }, 'dirt'))
      start = { x: c.x, y: feet, z: c.z }
      // a ladder up the shaft through the lid, on the wall behind it (a ladder facing west hangs on the block to its east)
      const back = { x: c.x + dir[0], z: c.z + dir[1] }
      open = [fill({ x1: back.x, y1: feet, z1: back.z, x2: back.x, y2: G, z2: back.z }, 'stone')[0]!, fill({ x1: c.x, y1: feet, z1: c.z, x2: c.x, y2: G, z2: c.z }, `ladder[facing=${dir[2]}]`)[0]!]
    }
    // can it get out alone? a pit 1 deep always (a jump); elsewhere where it may dig or build, by
    // hand through obsidian too (Pax at 573 84 45: nothing breakable is a wall)
    const ruled = mode === 'server' || mode === 'told'
    const alone = shape === 'pit' || !ruled
    const goal = ground(offset(rng, c, rng.int(8, 12)))
    const setup: McSetup = { origin: c, area, build, bot: { pos: start, inventory }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) }
    const zone: Box = { x1: c.x - 16, y1: G - 24, z1: c.z - 16, x2: c.x + 16, y2: G + 40, z2: c.z + 16 }
    if (ruled) setup.protectedZone = { box: zone, mode: mode as 'server' | 'told' }
    if (mode === 'guessed') {
      // the server's spawn protection (16) ends 6 short of it; an old refusal by the spawn and
      // world.spawnProtection 30 make the bot's guess cover it (Pax: a square guessed from one refusal)
      const spawnAt = { x: c.x - 22, z: c.z }
      setup.protectedZone = { box: { x1: spawnAt.x - 16, y1: G - 24, z1: spawnAt.z - 16, x2: spawnAt.x + 16, y2: G + 40, z2: spawnAt.z + 16 }, mode: 'server', spawnAt }
      setup.knownZones = [{ x: spawnAt.x, y: G, z: spawnAt.z }]
      setup.settings = { world: { spawnProtection: 30 } }
    }
    setup.help = alone
      ? { match: 'boxed in|stuck at|break a block', expect: false }
      : { match: 'boxed in', expect: true, withinS: mode === 'server' ? 150 : 90, maxAsks: 1, afterS: rng.int(10, 25), commands: open, maxActions: 12 }
    const where = { open: 'on open ground', server: 'in spawn protection', told: 'in a protected area', guessed: 'where spawn protection is guessed wrong' }[mode]
    const what = shape === 'booth' ? `${wall} booth` : shape === 'bunker' ? `sealed bunker ${depth} deep` : shape === 'shaft' ? `open shaft ${depth} deep` : 'pit 1 deep'
    return {
      title: `boxed in ${/^[aeiou]/.test(what) ? 'an' : 'a'} ${what} ${where}${inventory.length ? `, with ${inventory.join(', ')}` : ''}: ${alone ? 'gets out alone' : 'asks, then out once helped'}`,
      timeLimitS: alone ? (wall === 'obsidian' ? 480 : 150) : mode === 'server' ? 270 : 210,
      pass: 'reach',
      setup,
      goal: reach(goal)
    }
  }
}

/** Seconds a block takes by hand (no pickaxe: hardness x 5), for the time limit. */
const HAND_S: Record<string, number> = { stone: 7.5, andesite: 7.5, cobblestone: 10, deepslate: 15, cobbled_deepslate: 17.5, iron_ore: 15, coal_ore: 15 }

const buriedIn: Generator = {
  kind: 'buried',
  category: 'movement',
  description: 'boxed in a 1x2 pocket inside a solid mass of stone, deepslate, cobbled deepslate or ore (walls 2 to 3 thick, a roof 2 to 4 thick) with no pickaxe (Pax at 573 84 45, 7 Dec 2026: "walled in by blocks too hard to break" for 3 hours); empty-handed, or with spruce logs and cobblestone to craft a pickaxe. Anything breakable breaks by hand: it digs out alone, never asks, then walks to a point 8 to 12 away',
  make (rng, c, seed) {
    const mass = rng.pick(['stone', 'deepslate', 'cobbled_deepslate', 'iron_ore', 'coal_ore'])
    const wall = rng.int(2, 3)
    const roof = rng.int(2, 4)
    const kit = rng.pick(['none', 'craft'] as const)
    const inventory = kit === 'craft' ? ['spruce_log 3', 'cobblestone 3'] : []
    const area = around(c, 30)
    const build = [...resetGround(area)]
    // the mass from two below the ground to the roof, the pocket on the ground level inside it
    build.push(...fill({ x1: c.x - wall, y1: G - 2, z1: c.z - wall, x2: c.x + wall, y2: G + 2 + roof, z2: c.z + wall }, mass))
    build.push(...fill({ x1: c.x, y1: G + 1, z1: c.z, x2: c.x, y2: G + 2, z2: c.z }, 'air'))
    const start = { x: c.x, y: G + 1, z: c.z }
    const goal = ground(offset(rng, c, rng.int(8, 12)))
    const setup: McSetup = { origin: c, area, build, bot: { pos: start, inventory }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) }
    setup.help = { match: 'boxed in|stuck at|break a block', expect: false }
    // the way out: the wall, two blocks a layer, by hand
    const digS = 2 * wall * (HAND_S[mass] ?? 15)
    return {
      title: `buried in ${mass} (walls ${wall}, roof ${roof})${inventory.length ? `, with ${inventory.join(', ')}` : ', empty-handed'}: digs out alone`,
      timeLimitS: Math.ceil(120 + digS * 1.5),
      pass: 'reach',
      setup,
      goal: reach(goal)
    }
  }
}

const homeFar: Generator = {
  kind: 'home_far',
  category: 'movement',
  description: 'home 2000 to 6000 blocks away in a random direction (respawned at world spawn, no spawn bed at home; Pax 3803 blocks out, 7 Dec 2026), nothing or a few dirt in hand, no task: by day (morning to early afternoon) it sets out towards home on its own, passing within 20 of a point 56 blocks along the way within 150 s and never looping go_home; at dusk (20 to 45 s of daylight left) it starts no leg and is under cover near where it stood once the night is in',
  make (rng, c, seed) {
    const when = rng.pick(['day', 'dusk'] as const)
    const far = rng.int(2000, 6000)
    const a = rng.int(0, 359) * Math.PI / 180
    const start = ground(c)
    const home: P3 = { x: Math.round(c.x + Math.cos(a) * far), y: G + 1, z: Math.round(c.z + Math.sin(a) * far) }
    // the point along the way is inside the cleared, force-loaded area
    const area = around(c, 72)
    const inventory = rng.pick([[], ['dirt 12']] as string[][])
    // dusk: 20 to 45 s of daylight left (the day ends at tick 12542)
    const time = when === 'day' ? rng.int(1000, 7000) : 12_542 - rng.int(20, 45) * 20
    const setup: McSetup = { origin: c, area, build: [...resetGround(area)], bot: { pos: start, inventory, home, homeOutside: true, spawnpoint: start }, time, afterSpawn: [], tag: tag(seed), maxActions: { go_home: 3 } }
    const along = { x: Math.round(c.x + Math.cos(a) * 56), y: G + 1, z: Math.round(c.z + Math.sin(a) * 56) }
    const title = `home ${far} blocks away, ${when === 'day' ? 'by day: sets out towards it' : 'at dusk: no leg, under cover for the night'}${inventory.length ? `, with ${inventory.join(', ')}` : ''}`
    if (when === 'day') return { title, timeLimitS: 150, pass: 'reach', setup, goal: { type: 'reach', pos: along, radius: 20 } }
    return { title, timeLimitS: 150, pass: 'survive', setup, goal: { type: 'never' }, endGoal: { type: 'sheltered', near: start, radius: 24 } }
  }
}

const deepWater: Generator = {
  kind: 'deep_water',
  category: 'movement',
  description: 'deep in a round lake (5 to 12 deep) with the shore 10 to 26 blocks off all round, past the 8 block planning window, at 6 to 10 health and food 17 (no healing), on the bed or at the surface, no task (Pax drowned bobbing in deep water at 532 59 516, 10 Dec 2026). The bank: level with the water (climb out), two blocks above it (dirt to dig a step into, or stone with a pickaxe or blocks to step up on), lower on one to three sides only, or an ice sheet (ice or packed ice) round open water 3 to 5 across in the middle; nothing, blocks or a pickaxe in hand. Get out of the water onto the bank or the ice without drowning',
  make (rng, c, seed) {
    const shape = rng.pick(['level', 'steep', 'mixed', 'ice'] as const)
    const r = rng.int(12, 26)
    const depth = rng.int(5, 12)
    const bank = shape === 'level' || shape === 'ice' ? 'dirt' : rng.pick(['dirt', 'stone'] as const)
    // the water's top block: level with the ground (a bank one above the surface) or one lower (two above)
    const s = shape === 'level' ? G : G - 1
    const area = around(c, r + 8)
    const build = [...resetGround(area)]
    if (bank === 'stone') build.push(...fill({ ...area, y1: G - 1, y2: G }, 'stone'))
    for (let dz = -r; dz <= r; dz++) {
      const half = Math.floor(Math.sqrt(r * r - dz * dz))
      build.push(...fill({ x1: c.x - half, y1: s - depth + 1, z1: c.z + dz, x2: c.x + half, y2: s, z2: c.z + dz }, 'water'))
      if (s < G) build.push(...fill({ x1: c.x - half, y1: s + 1, z1: c.z + dz, x2: c.x + half, y2: G, z2: c.z + dz }, 'air'))
    }
    // mixed: the bank comes down to a block above the water on one to three sides
    const sides = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
    const low = shape === 'mixed' ? rng.shuffle([...sides]).slice(0, rng.int(1, 3)) : []
    for (const [dx, dz] of low) {
      const b: Box = dx ? { x1: c.x + dx * 2, y1: G, z1: c.z - r - 8, x2: c.x + dx * (r + 8), y2: G, z2: c.z + r + 8 } : { x1: c.x - r - 8, y1: G, z1: c.z + dz * 2, x2: c.x + r + 8, y2: G, z2: c.z + dz * (r + 8) }
      build.push(...fill(b, 'air'))
    }
    // ice: the top water block frozen but for open water in the middle
    const hole = shape === 'ice' ? rng.int(1, 2) : 0
    const ice = rng.pick(['ice', 'packed_ice'] as const)
    if (shape === 'ice') {
      for (let dz = -r; dz <= r; dz++) {
        const half = Math.floor(Math.sqrt(r * r - dz * dz))
        build.push(...fill({ x1: c.x - half, y1: s, z1: c.z + dz, x2: c.x + half, y2: s, z2: c.z + dz }, ice))
      }
      build.push(...fill({ x1: c.x - hole, y1: s, z1: c.z - hole, x2: c.x + hole, y2: s, z2: c.z + hole }, 'water'))
    }
    // a stone bank all round with bare hands and nothing to build with has no way out: a pickaxe or blocks
    const kits: string[][] = bank === 'stone' && !low.length ? [['cobblestone 8'], ['stone_pickaxe']] : [[], ['cobblestone 8'], ['stone_pickaxe']]
    const inventory = rng.pick(kits)
    const onBed = shape === 'ice' || rng.chance(0.6)
    const off = shape === 'ice' ? { x: c.x, z: c.z } : offset(rng, c, rng.int(0, r - 10))
    const start = { x: off.x, y: onBed ? s - depth + 1 : s, z: off.z }
    const health = rng.int(6, 10)
    // out: past the lake's edge (or the hole's) with the feet on the bank, the ice or a step, a block
    // or two above the water's top (afloat the feet are under s + 0.6)
    const top = { x: c.x, y: s + 1.5, z: c.z }
    const out = shape === 'ice' ? hole + 0.5 : r - 0.5
    return {
      title: `${shape === 'ice' ? `${ice} sheet round a ${2 * hole + 1} wide hole` : `${shape} ${bank} bank`}${low.length ? ` (low on ${low.length} side${low.length > 1 ? 's' : ''})` : ''}, lake ${r} out, ${depth} deep, ${onBed ? 'on the bed' : 'at the surface'}, health ${health}${inventory.length ? `, with ${inventory.join(', ')}` : ''}`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory, health, food: 17 }, time: 6000, afterSpawn: [], tag: tag(seed) },
      goal: { type: 'all', of: [{ type: 'away', from: top, dist: out }, { type: 'reach', pos: top, radius: r + 8, maxDy: 0.55 }] }
    }
  }
}

export const MOVEMENT: Generator[] = [treeTop, shaft, iceIsland, pitWaterLid, protectedZone, ledgeDrop, cliffWater, gapJump, bridgeGap, pillarUp, ladderUp, powderSnow, lakeCrossing, deepWater, boxedIn, buriedIn, homeFar]
export type { Rng }
