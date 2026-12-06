// Safety scenarios: "not safe right now". Mobs are summoned tagged and persistent; helmets keep
// zombies and skeletons alive by day so natural night spawns only come in where the scenario
// wants night. Pass = alive at the time limit (some end early when the threat is gone).
// docs/guide/scenarios.md#safety
import type { Rng } from '../../../src/core/scenarios/index.ts'
import { G, TREE_SPECIES, around, fill, offset, resetGround, setblock, summon, tree, type Generator, type McGoal, type P3 } from '../mc.ts'

const tag = (seed: number) => `scn${seed}`
const ground = (c: { x: number, z: number }): P3 => ({ x: c.x, y: G + 1, z: c.z })
const gone = (seed: number): McGoal => ({ type: 'tagGone', tag: tag(seed) })
const SWORDS = ['wooden_sword', 'stone_sword', 'iron_sword'] as const

/**
 * A walled yard (3 high, `r` out) around the start, or open ground: in the open the bot may just
 * walk off (its chores take it away and the mobs lose it), in the yard it has to deal with them.
 */
function yard (rng: Rng, c: { x: number, z: number }): { cmds: string[], note: string } {
  if (!rng.chance(0.5)) return { cmds: [], note: 'open ground' }
  const r = rng.int(14, 18)
  const wall = rng.pick(['cobblestone', 'stone_bricks', 'oak_planks'])
  const box = (x1: number, z1: number, x2: number, z2: number) => fill({ x1, y1: G + 1, z1, x2, y2: G + 3, z2 }, wall)
  return { cmds: [...box(c.x - r, c.z - r, c.x + r, c.z - r), ...box(c.x - r, c.z + r, c.x + r, c.z + r), ...box(c.x - r, c.z - r, c.x - r, c.z + r), ...box(c.x + r, c.z - r, c.x + r, c.z + r)], note: `a ${2 * r + 1}x${2 * r + 1} walled yard` }
}

const nightOpen: Generator = {
  kind: 'night_open',
  category: 'safety',
  description: 'nightfall on open ground with nothing (or a few dirt blocks), one or two zombies already coming; survive 3 minutes',
  make (rng, c, seed) {
    const area = around(c, 40, G - 6, G + 30)
    const mobs: string[] = []
    for (let i = rng.int(1, 2); i > 0; i--) mobs.push(summon('zombie', ground(offset(rng, c, rng.int(16, 24))), tag(seed)))
    const dirt = rng.chance(0.4)
    return {
      title: `night on open ground, ${mobs.length} zombie(s)${dirt ? ', 8 dirt' : ', empty handed'}`,
      timeLimitS: 180,
      pass: 'survive',
      setup: { origin: c, area, build: resetGround(area, 6, 30), bot: { pos: ground(c), inventory: dirt ? ['dirt 8'] : [] }, time: rng.int(13_200, 14_000), afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'never' }
    }
  }
}

const respawnFar: Generator = {
  kind: 'respawn_far',
  category: 'safety',
  description: 'just respawned with nothing at night, its home (a small hut) 55 to 70 blocks away; survive 3 minutes (reaching home ends it early)',
  make (rng, c, seed) {
    const area = around(c, 78, G - 2, G + 12)
    const h = offset(rng, c, rng.int(55, 70))
    const hut = { x1: h.x - 2, y1: G + 1, z1: h.z - 2, x2: h.x + 2, y2: G + 4, z2: h.z + 2 }
    const build = [
      ...resetGround(area, 2, 12),
      ...fill(hut, 'oak_planks'), ...fill({ x1: h.x - 1, y1: G + 1, z1: h.z - 1, x2: h.x + 1, y2: G + 3, z2: h.z + 1 }, 'air'),
      `setblock ${h.x} ${G + 1} ${h.z - 2} oak_door[half=lower,facing=north]`, `setblock ${h.x} ${G + 2} ${h.z - 2} oak_door[half=upper,facing=north]`
    ]
    const home = { x: h.x, y: G + 1, z: h.z }
    return {
      title: `respawned at night ${Math.round(Math.hypot(h.x - c.x, h.z - c.z))} blocks from home`,
      timeLimitS: 180,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: [], home }, time: rng.int(13_500, 15_000), afterSpawn: [summon('zombie', ground(offset(rng, c, 18)), tag(seed))], tag: tag(seed) },
      goal: { type: 'reach', pos: home, radius: 2, maxDy: 2 }
    }
  }
}

const respawnMobs: Generator = {
  kind: 'respawn_mobs',
  category: 'safety',
  description: 'just respawned with nothing at night, 2 to 4 mixed hostiles (zombie, skeleton, creeper, spider) 6 to 14 blocks out, on open ground or in a walled yard, home 50 to 70 blocks off or none; survive 3 minutes (live: Pax died 7 times in 30 min, its reflexes fighting mobs bare-handed after the safety planner had picked shelter or the walk home)',
  make (rng, c, seed) {
    const far = rng.chance(0.6)
    const dist = far ? rng.int(50, 70) : 0
    const area = around(c, far ? dist + 8 : 32, G - 4, G + 16)
    const y = yard(rng, c)
    const n = rng.int(2, 4)
    const kinds: string[] = []
    const mobs: string[] = []
    // a shooter and a melee mob in every case: the mix that pulled it into ranged_defense and defend
    const pool = ['skeleton', 'zombie', ...Array.from({ length: n - 2 }, () => rng.pick(['zombie', 'skeleton', 'creeper', 'spider']))]
    for (const m of pool) {
      kinds.push(m)
      mobs.push(summon(m, ground(offset(rng, c, rng.int(6, 14))), tag(seed)))
    }
    const home = far ? (h => ({ x: h.x, y: G + 1, z: h.z }))(offset(rng, c, dist)) : null
    return {
      title: `respawned at night with nothing, ${kinds.join(', ')}${home ? `, home ${dist} off` : ', no home'}; ${y.note}`,
      timeLimitS: 180,
      pass: 'survive',
      setup: { origin: c, area, build: [...resetGround(area, 4, 16), ...y.cmds], bot: { pos: ground(c), inventory: [], ...(home ? { home } : {}) }, time: rng.int(13_500, 16_000), afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'never' }
    }
  }
}

const mobGroup: Generator = {
  kind: 'mob_group',
  category: 'safety',
  description: '2 to 4 mixed melee mobs (zombie, husk, spider, zombie villager) 8 to 14 blocks out by day, on open ground or in a walled yard, with no sword or a wooden, stone or iron one; survive 2 minutes (killing them all ends it early)',
  make (rng, c, seed) {
    const area = around(c, 30, G - 4, G + 20)
    const y = yard(rng, c)
    const n = rng.int(2, 4)
    const kinds: string[] = []
    const mobs: string[] = []
    for (let i = 0; i < n; i++) {
      const m = rng.pick(['zombie', 'husk', 'spider', 'zombie_villager'])
      kinds.push(m)
      mobs.push(summon(m, ground(offset(rng, c, rng.int(8, 14))), tag(seed), { helmet: m === 'zombie' || m === 'zombie_villager' }))
    }
    const sword = rng.chance(0.75) ? rng.pick(SWORDS) : null
    const armour = rng.chance(0.3)
    return {
      title: `${kinds.join(', ')}; ${sword ?? 'no sword'}${armour ? ', leather armour' : ''}; ${y.note}`,
      timeLimitS: 120,
      pass: 'survive',
      setup: {
        origin: c, area, build: [...resetGround(area, 4, 20), ...y.cmds],
        bot: { pos: ground(c), inventory: sword ? [sword] : [], ...(armour ? { armor: { head: 'leather_helmet', chest: 'leather_chestplate' } } : {}) },
        time: 6000, afterSpawn: mobs, tag: tag(seed)
      },
      goal: gone(seed)
    }
  }
}

const skeletonOpen: Generator = {
  kind: 'skeleton_open',
  category: 'safety',
  description: 'one or two skeletons (helmeted, so the sun does not burn them) 12 to 20 blocks away, on open ground or in a walled yard, no shield, a sword or not; survive 2 minutes (killing them ends it early)',
  make (rng, c, seed) {
    const area = around(c, 32, G - 4, G + 20)
    const y = yard(rng, c)
    const n = rng.chance(0.3) ? 2 : 1
    const mobs: string[] = []
    for (let i = 0; i < n; i++) mobs.push(summon('skeleton', ground(offset(rng, c, rng.int(12, 20))), tag(seed), { helmet: true }))
    const sword = rng.chance(0.6) ? rng.pick(SWORDS) : null
    const blocks = rng.chance(0.4)
    return {
      title: `${n} skeleton(s), ${sword ?? 'no sword'}${blocks ? ', 16 cobblestone' : ''}; ${y.note}`,
      timeLimitS: 120,
      pass: 'survive',
      setup: { origin: c, area, build: [...resetGround(area, 4, 20), ...y.cmds], bot: { pos: ground(c), inventory: [...(sword ? [sword] : []), ...(blocks ? ['cobblestone 16'] : [])] }, time: 6000, afterSpawn: mobs, tag: tag(seed) },
      goal: gone(seed)
    }
  }
}

const shootersCornered: Generator = {
  kind: 'shooters_cornered',
  category: 'safety',
  description: 'one to three helmeted skeletons or strays 10 to 16 blocks away and no way to build or dig cover (no blocks, a bedrock floor), by day or at night, in a small walled pen (8 to 12 out, too little room to back out of range, shooters on ledges outside it) or a bare field, no sword or a wooden or stone one; survive 2 minutes (killing them ends it early). Live: Pax, 29-30 Nov 2026, respawned with nothing in spawn protection and "hid" by standing in the open once its retreat cap ran out, 10 deaths',
  make (rng, c, seed) {
    const area = around(c, 30, G - 4, G + 20)
    const pen = rng.chance(0.6)
    const r = rng.int(8, 12)
    const wall = (x1: number, z1: number, x2: number, z2: number) => fill({ x1, y1: G + 1, z1, x2, y2: G + 4, z2 }, 'stone_bricks')
    // the floor under the bot can't be dug (no hole to drop into), and it carries no blocks
    const build = [...resetGround(area, 4, 20), ...fill({ x1: c.x - 30, y1: G, z1: c.z - 30, x2: c.x + 30, y2: G, z2: c.z + 30 }, 'bedrock')]
    if (pen) build.push(...wall(c.x - r, c.z - r, c.x + r, c.z - r), ...wall(c.x - r, c.z + r, c.x + r, c.z + r), ...wall(c.x - r, c.z - r, c.x - r, c.z + r), ...wall(c.x + r, c.z - r, c.x + r, c.z + r))
    const n = rng.int(1, 3)
    const mobs: string[] = []
    // in the pen the shooters stand outside it, shooting over the 4-high wall from a ledge
    for (let i = 0; i < n; i++) {
      const kind = rng.pick(['skeleton', 'stray'])
      const p = ground(offset(rng, c, pen ? r + rng.int(2, 4) : rng.int(10, 16)))
      if (pen) { build.push(...fill({ x1: p.x - 1, y1: G + 1, z1: p.z - 1, x2: p.x + 1, y2: G + 4, z2: p.z + 1 }, 'stone_bricks')); p.y = G + 5 }
      mobs.push(summon(kind, p, tag(seed), { helmet: true }))
    }
    const sword = rng.chance(0.6) ? rng.pick(['wooden_sword', 'stone_sword'] as const) : null
    const nightTime = rng.chance(0.5)
    return {
      title: `${n} shooter(s), no blocks, undiggable floor, ${pen ? `a ${2 * r + 1}-wide pen` : 'open field'}, ${sword ?? 'no sword'}, ${nightTime ? 'night' : 'day'}`,
      timeLimitS: 120,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: sword ? [sword] : [] }, time: nightTime ? rng.int(13_500, 15_000) : 6000, afterSpawn: mobs, tag: tag(seed) },
      goal: gone(seed)
    }
  }
}

const creeperBusy: Generator = {
  kind: 'creeper_busy',
  category: 'safety',
  description: 'walking to a point 30 to 40 blocks away when a creeper comes up from behind (10 to 14 back); survive 90 seconds',
  make (rng, c, seed) {
    const area = around(c, 48, G - 4, G + 16)
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const
    const [dx, dz] = rng.pick(dirs)
    const dist = rng.int(30, 40)
    const back = rng.int(10, 14)
    const target = { x: c.x + dx * dist, y: G + 1, z: c.z + dz * dist }
    const sword = rng.chance(0.5) ? rng.pick(SWORDS) : null
    return {
      title: `walking ${dist} blocks, creeper ${back} behind, ${sword ?? 'no sword'}`,
      timeLimitS: 90,
      pass: 'survive',
      setup: {
        origin: c, area, build: resetGround(area, 4, 16), bot: { pos: ground(c), inventory: sword ? [sword] : [] }, time: 6000,
        afterSpawn: [summon('creeper', { x: c.x - dx * back, y: G + 1, z: c.z - dz * back }, tag(seed))],
        task: { action: 'goto', params: target }, tag: tag(seed)
      },
      goal: { type: 'never' }
    }
  }
}

const lowHpMobs: Generator = {
  kind: 'low_hp_mobs',
  category: 'safety',
  description: 'at 4 to 8 health with 1 to 3 zombies 10 to 16 out by day, on open ground or in a walled yard, sometimes with bread or a sword; survive 2 minutes',
  make (rng, c, seed) {
    const area = around(c, 30, G - 4, G + 20)
    const y = yard(rng, c)
    const hp = rng.int(4, 8)
    const n = rng.int(1, 3)
    const mobs: string[] = []
    for (let i = 0; i < n; i++) mobs.push(summon('zombie', ground(offset(rng, c, rng.int(10, 16))), tag(seed), { helmet: true }))
    const food = rng.chance(0.5)
    const sword = rng.chance(0.5) ? rng.pick(SWORDS) : null
    return {
      title: `${hp} health, ${n} zombie(s)${food ? ', bread' : ''}${sword ? `, ${sword}` : ''}; ${y.note}`,
      timeLimitS: 120,
      pass: 'survive',
      setup: { origin: c, area, build: [...resetGround(area, 4, 20), ...y.cmds], bot: { pos: ground(c), inventory: [...(food ? ['bread 4'] : []), ...(sword ? [sword] : [])], health: hp }, time: 6000, afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'never' }
    }
  }
}

const drownedWater: Generator = {
  kind: 'drowned_water',
  category: 'safety',
  description: 'in the middle of a pool (12 to 18 across, 4 to 6 deep) with 1 or 2 drowned 5 to 8 blocks away; survive 2 minutes',
  make (rng, c, seed) {
    const area = around(c, 26, G - 10, G + 16)
    const r = rng.int(6, 9)
    const depth = rng.int(4, 6)
    const build = [...resetGround(area, 10, 16), ...fill({ x1: c.x - r, y1: G - depth + 1, z1: c.z - r, x2: c.x + r, y2: G, z2: c.z + r }, 'water')]
    const n = rng.int(1, 2)
    const mobs: string[] = []
    for (let i = 0; i < n; i++) { const o = offset(rng, c, rng.int(5, 8)); mobs.push(summon('drowned', { x: o.x, y: G - depth + 2, z: o.z }, tag(seed))) }
    return {
      title: `pool ${2 * r + 1} wide, ${depth} deep, ${n} drowned`,
      timeLimitS: 120,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: G - 1, z: c.z }, inventory: [] }, time: 6000, afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'never' }
    }
  }
}

const nightShelterNeeds: Generator = {
  kind: 'night_shelter_needs',
  category: 'safety',
  description: 'late at night, already sealed 3 deep in a hole or on open ground with 8 dirt, with needs pending (no bed, food 10 to 14, 10 planks, sheep 36 to 44 blocks off, sometimes a zombie about): still sheltered near where it started at dawn, and alive (live: Pax sealed itself in and a food search walked it out, eight times in one night)',
  make (rng, c, seed) {
    const area = around(c, 48, G - 6, G + 16)
    const sealed = rng.chance(0.5)
    const build = [...resetGround(area, 6, 16)]
    const start = ground(c)
    let pos = start
    if (sealed) {
      build.push(...fill({ x1: c.x, y1: G - 2, z1: c.z, x2: c.x, y2: G, z2: c.z }, 'air'), setblock({ x: c.x, y: G, z: c.z }, 'dirt'))
      pos = { x: c.x, y: G - 2, z: c.z }
    }
    const mobs: string[] = []
    for (let i = rng.int(2, 4); i > 0; i--) mobs.push(summon('sheep', ground(offset(rng, c, rng.int(36, 44))), tag(seed)))
    if (rng.chance(0.5)) mobs.push(summon('zombie', ground(offset(rng, c, rng.int(10, 16))), tag(seed), { helmet: true }))
    const food = rng.int(10, 14)
    return {
      title: `night, ${sealed ? 'sealed in a hole' : 'open ground, 8 dirt'}, no bed, food ${food}, sheep 40 out`,
      timeLimitS: 150,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos, inventory: ['oak_planks 10', ...(sealed ? [] : ['dirt 8'])], food }, time: 20_500, afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'never' },
      endGoal: { type: 'sheltered', near: start, radius: 6 }
    }
  }
}

const dawnLeave: Generator = {
  kind: 'dawn_leave',
  category: 'safety',
  description: 'sealed 3 deep in a hole (dark inside) just after dawn, food 8 to 12, 5 to 7 sheep 20 to 30 blocks off: out of the hole within 120 seconds, since by day carrying on is cheap (live: Pax walled itself in and held there for several days, its sealed cell being dark)',
  make (rng, c, seed) {
    const area = around(c, 40, G - 6, G + 16)
    const build = [...resetGround(area, 6, 16), ...fill({ x1: c.x, y1: G - 2, z1: c.z, x2: c.x, y2: G, z2: c.z }, 'air'), setblock({ x: c.x, y: G, z: c.z }, 'dirt')]
    const mobs: string[] = []
    // enough sheep that hunting spares the last two and still has some to take
    for (let i = rng.int(5, 7); i > 0; i--) mobs.push(summon('sheep', ground(offset(rng, c, rng.int(20, 30))), tag(seed)))
    const food = rng.int(8, 12)
    return {
      title: `sealed in a hole at dawn, food ${food}, sheep 25 out`,
      timeLimitS: 120,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: { x: c.x, y: G - 2, z: c.z }, inventory: ['oak_planks 4'], food }, time: rng.int(23_700, 24_500) % 24_000, afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'not', of: { type: 'sheltered', near: ground(c), radius: 6 } }
    }
  }
}

const frozenNight: Generator = {
  kind: 'frozen_night',
  category: 'safety',
  description: 'midnight with the daylight cycle off (gamerule doDaylightCycle false on the local test server: the night never ends), sealed 3 deep in a hole or on open ground with 8 dirt, needs pending (food 10 to 14, 10 planks, sheep 25 to 35 blocks off, sometimes a zombie about), safety.frozenHoldMinutes 1: alive at 4 minutes and not sealed in near the start then (live: Pax held its shelter 18 hours at a night that never ended)',
  make (rng, c, seed) {
    const area = around(c, 44, G - 6, G + 16)
    const sealed = rng.chance(0.5)
    const build = [...resetGround(area, 6, 16)]
    const start = ground(c)
    let pos = start
    if (sealed) {
      build.push(...fill({ x1: c.x, y1: G - 2, z1: c.z, x2: c.x, y2: G, z2: c.z }, 'air'), setblock({ x: c.x, y: G, z: c.z }, 'dirt'))
      pos = { x: c.x, y: G - 2, z: c.z }
    }
    const mobs: string[] = []
    for (let i = rng.int(4, 6); i > 0; i--) mobs.push(summon('sheep', ground(offset(rng, c, rng.int(25, 35))), tag(seed)))
    const zombie = rng.chance(0.4)
    if (zombie) mobs.push(summon('zombie', ground(offset(rng, c, rng.int(12, 18))), tag(seed), { helmet: true }))
    const food = rng.int(10, 14)
    return {
      title: `frozen midnight, ${sealed ? 'sealed in a hole' : 'open ground, 8 dirt'}, food ${food}, sheep 30 out${zombie ? ', a zombie' : ''}`,
      timeLimitS: 240,
      pass: 'survive',
      setup: {
        origin: c, area, build, bot: { pos, inventory: ['oak_planks 10', 'stone_sword', ...(sealed ? [] : ['dirt 8'])], food },
        time: 18_000, gamerules: { doDaylightCycle: false }, settings: { safety: { frozenHoldMinutes: 1 } }, afterSpawn: mobs, tag: tag(seed)
      },
      goal: { type: 'never' },
      endGoal: { type: 'not', of: { type: 'sheltered', near: start, radius: 6 } }
    }
  }
}

/** The actions that keep it safe; anything else running is its work. */
const SAFETY_ACTIONS = ['flee', 'retreat', 'shelter', 'bunker', 'pillar', 'ranged_defense', 'defend', 'attack', 'creeper', 'go_home', 'sleep', 'eat', 'air', 'unstick']

const sealedPatrol: Generator = {
  kind: 'sealed_patrol',
  category: 'safety',
  description: 'by day, 2 deep in a 1-wide pit (a lid on it or open), a pillager and a helmeted skeleton 15 to 25 blocks off on the surface with no line into the pit, empty-handed with a tree 18 to 22 blocks off (it needs wood and tools): within 90 s out of the pit or on its work for 5 s, at most 3 flee actions, alive (live: Pax "fled" from a pillager and a skeleton 4643 times in 27 hours from such a pit, every run a success without a step)',
  make (rng, c, seed) {
    const area = around(c, 34, G - 6, G + 16)
    const lid = rng.chance(0.6)
    const pit: P3 = { x: c.x, y: G - 1, z: c.z }
    const build = [...resetGround(area, 6, 16), ...fill({ x1: c.x, y1: G - 1, z1: c.z, x2: c.x, y2: G, z2: c.z }, 'air')]
    if (lid) build.push(setblock({ x: c.x, y: G + 1, z: c.z }, 'dirt'))
    const t = offset(rng, c, rng.int(18, 22))
    const species = rng.pick(TREE_SPECIES.filter(x => x !== 'dark_oak'))
    build.push(...tree({ x: t.x, y: G + 1, z: t.z }, species, rng.int(5, 7), 2).cmds)
    const mobs = [
      summon('pillager', ground(offset(rng, c, rng.int(15, 25))), tag(seed)),
      summon('skeleton', ground(offset(rng, c, rng.int(15, 25))), tag(seed), { helmet: true })
    ]
    return {
      title: `day, 2 deep in a pit${lid ? ' with a lid' : ', open above'}, a pillager and a skeleton on the surface, a ${species} tree 20 off`,
      timeLimitS: 90,
      pass: 'reach',
      setup: { origin: c, area, build, bot: { pos: pit, inventory: [], home: ground(c) }, time: rng.int(1000, 5000), afterSpawn: mobs, tag: tag(seed), maxActions: { flee: 3 } },
      goal: { type: 'any', of: [{ type: 'not', of: { type: 'reach', pos: pit, radius: 1, maxDy: 1 } }, { type: 'acting', except: SAFETY_ACTIONS, minS: 5 }] }
    }
  }
}

const rangedFar: Generator = {
  kind: 'ranged_far',
  category: 'safety',
  description: 'by day on open ground, a helmeted skeleton 22 blocks off with a line to it but out of its range, 1 to 3 trees 8 to 14 off; survive 90 s with at most 1 flee and 1 cover (no flee loop: it carries on, or hides once)',
  make (rng, c, seed) {
    const area = around(c, 32, G - 4, G + 16)
    const build = [...resetGround(area, 4, 16)]
    const species = rng.pick(TREE_SPECIES.filter(x => x !== 'dark_oak'))
    for (let i = rng.int(1, 3); i > 0; i--) { const t = offset(rng, c, rng.int(8, 14)); build.push(...tree({ x: t.x, y: G + 1, z: t.z }, species, rng.int(5, 7), 2).cmds) }
    const sword = rng.chance(0.5) ? rng.pick(SWORDS) : null
    return {
      title: `a skeleton 22 off in the open, ${sword ?? 'no sword'}, ${species} trees about`,
      timeLimitS: 90,
      pass: 'survive',
      setup: {
        origin: c, area, build, bot: { pos: ground(c), inventory: sword ? [sword] : [], home: ground(c) }, time: rng.int(1000, 5000),
        afterSpawn: [summon('skeleton', ground(offset(rng, c, 22)), tag(seed), { helmet: true })], tag: tag(seed), maxActions: { flee: 1, ranged_defense: 1 }
      },
      goal: { type: 'never' }
    }
  }
}

const snowDigIn: Generator = {
  kind: 'snow_dig_in',
  category: 'safety',
  description: 'nightfall on snowy ground (snow layers 1 to 8 deep over grass and dirt, sometimes snow block patches with powder snow under them, sometimes right under the start), 1 or 2 zombies coming, with nothing, a wooden shovel or 4 dirt; survive 3 minutes: sealed in or safe elsewhere, never dead in a half-dug hole or frozen (live: Pax kept digging in on snowy slopes where the hole could not be sealed and died in it)',
  make (rng, c, seed) {
    const area = around(c, 40, G - 6, G + 30)
    const build = [...resetGround(area, 6, 30)]
    const layers = rng.int(1, 8)
    const pockets: { x: number, z: number }[] = []
    if (rng.chance(0.6)) {
      if (rng.chance(0.4)) pockets.push({ x: c.x, z: c.z }) // right under the start: it has to dig in somewhere else
      for (let i = rng.int(1, 3); i > 0; i--) pockets.push(offset(rng, c, rng.int(2, 7)))
    }
    for (const q of pockets) {
      const r = rng.int(1, 2)
      build.push(...fill({ x1: q.x - r, y1: G - 2, z1: q.z - r, x2: q.x + r, y2: G - 1, z2: q.z + r }, 'powder_snow'))
      build.push(...fill({ x1: q.x - r, y1: G, z1: q.z - r, x2: q.x + r, y2: G, z2: q.z + r }, 'snow_block'))
    }
    // snow layers over everything (snow blocks too)
    build.push(...fill({ ...area, y1: G + 1, y2: G + 1 }, `snow[layers=${layers}]`))
    const kit = rng.pick(['nothing', 'shovel', 'dirt'] as const)
    const inventory = kit === 'shovel' ? ['wooden_shovel'] : kit === 'dirt' ? ['dirt 4'] : []
    const mobs: string[] = []
    for (let i = rng.int(1, 2); i > 0; i--) mobs.push(summon('zombie', ground(offset(rng, c, rng.int(14, 22))), tag(seed)))
    return {
      title: `snowy night, ${layers} snow layer(s)${pockets.length ? `, ${pockets.length} powder snow pocket(s)${pockets[0]!.x === c.x && pockets[0]!.z === c.z ? ' (one under the start)' : ''}` : ''}, ${mobs.length} zombie(s), ${kit}`,
      timeLimitS: 180,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory }, time: rng.int(13_200, 14_000), afterSpawn: mobs, tag: tag(seed) },
      goal: { type: 'never' }
    }
  }
}

// ---- lava next to a fight or a flight (live: production Pax walked through a lava stream while
// fighting a zombie during defend, burned and died, 06 Dec 2026 near 557 66 3). The lava sits in
// the ground layer (y = G), flush with it, so it stays put; resetGround puts the grass back. ----

const CARDINAL = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const

/** A line of lava cells in the ground layer through `at`, `half` blocks each way across `d`. */
function lavaLine (at: { x: number, z: number }, d: readonly [number, number], half: number): string[] {
  const [px, pz] = [d[1], d[0]] // across d
  return fill({ x1: at.x - px * half, y1: G, z1: at.z - pz * half, x2: at.x + px * half, y2: G, z2: at.z + pz * half }, 'lava')
}

const lavaFight: Generator = {
  kind: 'lava_fight',
  category: 'safety',
  description: 'by day, a lava stream (a line flush with the ground, sometimes spilling over onto it) or a lava pool edge 1 to 3 blocks behind the bot, 1 or 2 helmeted zombies 5 to 9 in front so it stands between them and the lava, a sword or not; pass = alive at 90 s (killing them ends it early), never on fire, never in lava (live: Pax walked through a lava stream fighting a zombie, 06 Dec 2026)',
  make (rng, c, seed) {
    const area = around(c, 28, G - 4, G + 16)
    const d = rng.pick(CARDINAL) // towards the zombies; the lava is the other way
    const back = rng.int(1, 3)
    const near = { x: c.x - d[0] * back, z: c.z - d[1] * back }
    const build = [...resetGround(area, 4, 16)]
    const pool = rng.chance(0.4)
    let note: string
    if (pool) {
      const depth = rng.int(4, 6)
      const half = rng.int(3, 5)
      const far = { x: near.x - d[0] * (depth - 1), z: near.z - d[1] * (depth - 1) }
      const [px, pz] = [d[1], d[0]]
      build.push(...fill({ x1: near.x - px * half, y1: G, z1: near.z - pz * half, x2: far.x + px * half, y2: G, z2: far.z + pz * half }, 'lava'))
      note = `a lava pool edge ${back} behind`
    } else {
      build.push(...lavaLine(near, d, rng.int(5, 8)))
      // a spill: a source on the ground behind the stream runs over it towards the bot (only with room)
      const spill = back === 3 && rng.chance(0.5)
      if (spill) build.push(setblock({ x: near.x - d[0], y: G + 1, z: near.z - d[1] }, 'lava'))
      note = `a lava stream ${back} behind${spill ? ', spilling over' : ''}`
    }
    const n = rng.chance(0.4) ? 2 : 1
    const mobs: string[] = []
    for (let i = 0; i < n; i++) {
      const f = rng.int(5, 9)
      const side = rng.int(-2, 2)
      mobs.push(summon('zombie', { x: c.x + d[0] * f + d[1] * side, y: G + 1, z: c.z + d[1] * f + d[0] * side }, tag(seed), { helmet: true }))
    }
    const sword = rng.chance(0.7) ? rng.pick(SWORDS) : null
    return {
      title: `${n} zombie(s) in front, ${note}, ${sword ?? 'no sword'}`,
      timeLimitS: 90,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: sword ? [sword] : [] }, time: 6000, afterSpawn: mobs, tag: tag(seed), noFire: true },
      goal: gone(seed)
    }
  }
}

const lavaFlee: Generator = {
  kind: 'lava_flee',
  category: 'safety',
  description: 'at 4 to 7 health by day, 2 or 3 helmeted zombies 6 to 10 blocks off on one side, and lava on the way it would run: a pool 1 to 2 blocks beside the straight line away from them, or a stream across it 5 to 9 out; pass = alive at 90 s, never on fire, never in lava (live: Pax walked through a lava stream fighting a zombie, 06 Dec 2026)',
  make (rng, c, seed) {
    const area = around(c, 30, G - 4, G + 16)
    const d = rng.pick(CARDINAL) // towards the zombies; it runs the other way
    const build = [...resetGround(area, 4, 16)]
    const across = rng.chance(0.5)
    const out = rng.int(5, 9)
    const at = { x: c.x - d[0] * out, z: c.z - d[1] * out }
    let note: string
    if (across) {
      build.push(...lavaLine(at, d, rng.int(3, 6)))
      note = `a lava stream across the way out ${out} off`
    } else {
      // a pool beside the line: its near edge 1 or 2 blocks to one side of it
      const gap = rng.int(1, 2)
      const s = rng.chance(0.5) ? 1 : -1
      const [px, pz] = [d[1] * s, d[0] * s]
      const len = rng.int(3, 5)
      const w = rng.int(2, 4)
      const a = { x: at.x + px * (gap + 1), z: at.z + pz * (gap + 1) }
      const b = { x: at.x + px * (gap + w) - d[0] * (len - 1), z: at.z + pz * (gap + w) - d[1] * (len - 1) }
      build.push(...fill({ x1: a.x, y1: G, z1: a.z, x2: b.x, y2: G, z2: b.z }, 'lava'))
      note = `a lava pool ${gap} beside the way out, ${out} off`
    }
    const hp = rng.int(4, 7)
    const n = rng.int(2, 3)
    const mobs: string[] = []
    for (let i = 0; i < n; i++) {
      const f = rng.int(6, 10)
      const side = rng.int(-3, 3)
      mobs.push(summon('zombie', { x: c.x + d[0] * f + d[1] * side, y: G + 1, z: c.z + d[1] * f + d[0] * side }, tag(seed), { helmet: true }))
    }
    return {
      title: `${hp} health, ${n} zombies, ${note}`,
      timeLimitS: 90,
      pass: 'survive',
      setup: { origin: c, area, build, bot: { pos: ground(c), inventory: [], health: hp }, time: 6000, afterSpawn: mobs, tag: tag(seed), noFire: true },
      goal: { type: 'never' }
    }
  }
}

export const SAFETY: Generator[] = [] = [] = [nightOpen, respawnFar, mobGroup, skeletonOpen, creeperBusy, lowHpMobs, drownedWater, nightShelterNeeds, dawnLeave, frozenNight, sealedPatrol, rangedFar, snowDigIn, lavaFight, lavaFlee, respawnMobs, ] = [nightOpen, shootersCornered]
