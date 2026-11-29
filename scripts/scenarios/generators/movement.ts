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

const shaft: Generator = {
  kind: 'shaft',
  category: 'movement',
  description: 'at the bottom of a 1x1 shaft 6 to 20 deep, open, sealed with a lid (dirt, stone, cobblestone, planks), flooded, or flooded and sealed; walk to a surface point 8 to 14 away',
  make (rng, c, seed) {
    const depth = rng.int(6, 20)
    const variant = rng.pick(['open', 'sealed', 'flooded', 'flooded_sealed'] as const)
    const lid = rng.pick(['dirt', 'stone', 'cobblestone', 'oak_planks'])
    const floorY = G - depth
    const area = around(c, 20)
    const build = [...resetGround(area), ...fill({ x1: c.x, y1: floorY + 1, z1: c.z, x2: c.x, y2: G, z2: c.z }, 'air')]
    if (variant.startsWith('flooded')) build.push(...fill({ x1: c.x, y1: floorY + 1, z1: c.z, x2: c.x, y2: G - 1, z2: c.z }, 'water'))
    if (variant.endsWith('sealed')) build.push(setblock({ x: c.x, y: G, z: c.z }, lid))
    const goal = ground(offset(rng, c, rng.int(8, 14)))
    return {
      title: `${variant.replace('_', ' ')} 1x1 shaft ${depth} deep${variant.endsWith('sealed') ? ` (${lid} lid)` : ''}`,
      timeLimitS: 180,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: floorY + 1, z: c.z }, inventory: [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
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

const powderSnow: Generator = {
  kind: 'powder_snow',
  category: 'movement',
  description: 'a field of powder snow (4 to 10 wide, 2 deep) between it and the goal: short enough to walk around, or walled in so it has to be crossed or bridged (sometimes with 16 dirt in hand)',
  make (rng, c, seed) {
    const width = rng.int(4, 10)
    const walled = rng.chance(0.5)
    const half = walled ? 12 : rng.int(4, 7)
    const blocks = rng.chance(0.5)
    const alongX = rng.chance(0.5)
    const sign = rng.chance(0.5) ? 1 : -1
    const area = around(c, 26)
    // travel along `a`; the field spans across it
    const P = (a: number, b: number, y = G): P3 => alongX ? { x: c.x + sign * a, y, z: c.z + b } : { x: c.x + b, y, z: c.z + sign * a }
    const box = (a1: number, a2: number, b1: number, b2: number, y1: number, y2: number): Box => {
      const p = P(a1, b1, y1); const q = P(a2, b2, y2)
      return { x1: p.x, y1: p.y, z1: p.z, x2: q.x, y2: q.y, z2: q.z }
    }
    const build = [...resetGround(area), ...fill(box(0, width - 1, -half, half, G - 1, G), 'powder_snow')]
    if (walled) {
      // walls along both sides of the corridor, from start to goal, 3 high
      build.push(...fill(box(-8, width + 7, -half - 1, -half - 1, G + 1, G + 3), 'stone_bricks'), ...fill(box(-8, width + 7, half + 1, half + 1, G + 1, G + 3), 'stone_bricks'))
    }
    const start = P(-6, rng.int(-2, 2), G + 1)
    const goal = P(width + 5, rng.int(-2, 2), G + 1)
    return {
      title: `powder snow ${width} wide, ${walled ? 'walled in (cross it)' : `${2 * half + 1} long (go around)`}${blocks ? ', 16 dirt in hand' : ''}`,
      timeLimitS: 150,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: start, inventory: blocks ? ['dirt 16'] : [] }, time: 6000, afterSpawn: [], task: goto(goal), tag: tag(seed) },
      goal: reach(goal)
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

export const MOVEMENT: Generator[] = [treeTop, shaft, iceIsland, pitWaterLid, powderSnow, protectedZone, ledgeDrop, cliffWater]
export type { Rng }
