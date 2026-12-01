// Movement scenarios: "can't get from here to there". Each generator varies the specifics
// (species, heights, depths, widths, directions, lids, holes) so passing needs the general
// capability, not one memorised spot. docs/guide/scenarios.md#movement
import type { Rng } from '../../../src/core/scenarios/index.ts'
import { G, TREE_SPECIES, around, fill, offset, resetGround, setblock, tree, type Box, type Generator, type McGoal, type P3 } from '../mc.ts'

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

/**
 * A small walled yard with a gate, as a base it knows (`base.gate`, what base projects remember):
 * walls 3 or 4 high all round (cobblestone, stone bricks or planks: blocks that carry a lever's
 * power), the gate somewhere on one side, home inside. Iron: an iron door with a lever on the wall
 * face beside it inside and outside; wood: an oak door. The bot starts outside, goes home (in
 * through the gate) and then to a point outside (out through it). Passes when it got in, got out
 * and the door is shut afterwards (the levers off), with no wall block dug on the way.
 */
function walledYard (iron: boolean): Generator['make'] {
  return (rng, c, seed) => {
    const r = rng.int(4, 7)
    const h = rng.int(3, 4)
    const wall = rng.pick(['cobblestone', 'stone_bricks', 'oak_planks', 'spruce_planks'])
    const area = around(c, 30)
    const build = [...resetGround(area)]
    const ring: Box[] = [
      { x1: c.x - r - 1, y1: G + 1, z1: c.z - r - 1, x2: c.x + r + 1, y2: G + h, z2: c.z - r - 1 },
      { x1: c.x - r - 1, y1: G + 1, z1: c.z + r + 1, x2: c.x + r + 1, y2: G + h, z2: c.z + r + 1 },
      { x1: c.x - r - 1, y1: G + 1, z1: c.z - r - 1, x2: c.x - r - 1, y2: G + h, z2: c.z + r + 1 },
      { x1: c.x + r + 1, y1: G + 1, z1: c.z - r - 1, x2: c.x + r + 1, y2: G + h, z2: c.z + r + 1 }
    ]
    for (const b of ring) build.push(...fill(b, wall))
    // a roof of the same over the yard: no way over the top either
    build.push(...fill({ x1: c.x - r - 1, y1: G + h + 1, z1: c.z - r - 1, x2: c.x + r + 1, y2: G + h + 1, z2: c.z + r + 1 }, wall))
    for (let x = c.x - r; x <= c.x + r; x += 4) for (let z = c.z - r; z <= c.z + r; z += 4) build.push(setblock({ x, y: G + h, z }, 'lantern[hanging=true]'))
    // the gate: a side (n, s, w, e), somewhere along it (not at a corner, room for the lever)
    const side = rng.int(0, 3)
    const along = rng.int(-r + 2, r - 2)
    const inward = [{ x: 0, z: 1 }, { x: 0, z: -1 }, { x: 1, z: 0 }, { x: -1, z: 0 }][side]!
    const door = [{ x: c.x + along, z: c.z - r - 1 }, { x: c.x + along, z: c.z + r + 1 }, { x: c.x - r - 1, z: c.z + along }, { x: c.x + r + 1, z: c.z + along }][side]!
    // a door faces the way you look placing it from outside: inward
    const facing = inward.z === 1 ? 'south' : inward.z === -1 ? 'north' : inward.x === 1 ? 'east' : 'west'
    const outFacing = inward.z === 1 ? 'north' : inward.z === -1 ? 'south' : inward.x === 1 ? 'west' : 'east'
    const kind = iron ? 'iron_door' : 'oak_door'
    build.push(setblock({ x: door.x, y: G + 1, z: door.z }, `${kind}[facing=${facing},half=lower,hinge=left,open=false]`))
    build.push(setblock({ x: door.x, y: G + 2, z: door.z }, `${kind}[facing=${facing},half=upper,hinge=left,open=false]`))
    const levers: P3[] = []
    if (iron) {
      // on the wall block beside the door (along the wall), head height, both faces
      const host = { x: door.x + Math.abs(inward.z), y: G + 2, z: door.z + Math.abs(inward.x) }
      const lin = { x: host.x + inward.x, y: host.y, z: host.z + inward.z }
      const lout = { x: host.x - inward.x, y: host.y, z: host.z - inward.z }
      build.push(setblock(lin, `lever[face=wall,facing=${facing},powered=false]`), setblock(lout, `lever[face=wall,facing=${outFacing},powered=false]`))
      levers.push(lin, lout)
    }
    const inside = { x: door.x + inward.x, y: G + 1, z: door.z + inward.z }
    const outside = { x: door.x - inward.x, y: G + 1, z: door.z - inward.z }
    const gate = { door: { x: door.x, y: G + 1, z: door.z }, inside, outside, box: { x0: c.x - r, z0: c.z - r, x1: c.x + r, z1: c.z + r } }
    // home somewhere in the yard, the start and the goal outside on any side
    const home = { x: c.x + rng.int(-r + 1, r - 1), y: G + 1, z: c.z + rng.int(-r + 1, r - 1) }
    const start = ground(offset(rng, c, r + rng.int(5, 9)))
    const goal = ground(offset(rng, c, r + rng.int(6, 10)))
    const shut: McGoal[] = [{ type: 'block', pos: gate.door, name: kind, props: { open: false } }, ...levers.map(p => ({ type: 'block' as const, pos: p, name: '^lever$', props: { powered: false } }))]
    return {
      title: `${2 * r + 1}x${2 * r + 1} yard walled ${h} high in ${wall}, ${iron ? 'iron gate with levers' : 'wooden gate'} on the ${['north', 'south', 'west', 'east'][side]} side: in, then out`,
      timeLimitS: 240,
      pass: 'reach',
      setup: {
        origin: c, area, build, bot: { pos: start, inventory: [], home }, time: 6000, afterSpawn: [],
        tasks: [{ action: 'go_home', params: { range: 1 } }, goto(goal)],
        storage: { 'base.gate': gate },
        noDig: [...ring, { x1: c.x - r - 1, y1: G + h + 1, z1: c.z - r - 1, x2: c.x + r + 1, y2: G + h + 1, z2: c.z + r + 1 }],
        tag: tag(seed)
      },
      goal: { type: 'seq', of: [{ type: 'reach', pos: home, radius: 1.5, maxDy: 1 }, { type: 'all', of: [reach(goal), ...shut] }] }
    }
  }
}

const gateIron: Generator = {
  kind: 'gate_iron',
  category: 'movement',
  description: 'outside a small roofed yard (9x9 to 15x15, walls 3 or 4 high in cobblestone, stone bricks or planks) with an iron door and a lever beside it on each face, home inside: go home through the gate, then to a point outside; pass when in, out, the door shut and the levers off, no wall block dug',
  make: walledYard(true)
}

const gateWood: Generator = {
  kind: 'gate_wood',
  category: 'movement',
  description: 'the same yard with an oak door as its gate: go home through it, then out to a point outside; pass when in, out and the door shut, no wall block dug',
  make: walledYard(false)
}

export const MOVEMENT: Generator[] = [treeTop, shaft, iceIsland, pitWaterLid, protectedZone, ledgeDrop, cliffWater, gapJump, bridgeGap, pillarUp, ladderUp, gateIron, gateWood]
export type { Rng }
