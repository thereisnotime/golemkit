// The Cathedral of Brasília design (src/skills/brasiliaCathedralPlan.ts): options, the crown's
// shape, the checks, the blueprint, the previews and the generated design
// (src/skills/brasiliaCathedral.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  designBrasilia, brasiliaOptions, validateBrasilia, brasiliaCounts, brasiliaBlueprint, brasiliaTopView, brasiliaFrontView, leakingWater,
  BRASILIA_BLOCKS, BRASILIA_MATERIALS, FOOTING
} from '../src/skills/brasiliaCathedralPlan.ts'
import { AIR, viewOf, hangingBlocks, stairsWithoutHeadRoom } from '../src/skills/voxelPlan.ts'
import { solidCells } from '../src/skills/blueprint.ts'
import { isVanillaBlock } from '../src/skills/schematic.ts'
import { generatedDesigns, runGenerated } from '../src/skills/blueprint-library.ts'
import { brasiliaKnobs } from '../src/skills/brasiliaCathedral.ts'

const full = designBrasilia()
const small = designBrasilia({ scale: 0.6 })
type D = typeof full
const at = (d: D, x: number, y: number, z: number) => d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!
const name = (k: string) => k.replace(/\[.*$/, '')

test('default cathedral: under 110x90, about 40 high, a crown 60 across, a reasonable block count', () => {
  assert.ok(full.width <= 110 && full.depth <= 90, `${full.width}x${full.depth}`)
  assert.ok(full.height >= 38 && full.height <= 46, `height ${full.height}`)
  assert.ok(full.crown.foot * 2 >= 56 && full.crown.foot * 2 <= 62, `foot ${full.crown.foot}`)
  const c = brasiliaCounts(full)
  assert.ok(c.total > 15000 && c.total < 45000, `total ${c.total}`)
  for (const n of Object.keys(c.blocks)) assert.ok(n === FOOTING || (BRASILIA_BLOCKS as readonly string[]).includes(n), n)
})

test('every block is a 1.21.1 block', () => {
  for (const n of BRASILIA_BLOCKS) assert.ok(isVanillaBlock(n), n)
  const bare = designBrasilia({ scale: 0.7, pool: false, glass: 'clear' })
  for (const key of [...full.palette, ...bare.palette].slice(2)) {
    const n = name(key)
    if (n !== FOOTING && n !== 'air' && n) assert.ok(isVanillaBlock(n), n)
  }
})

test('the checks pass at every scale and with every knob: held, bottom-up, lit, reachable, head room, pool enclosed, fits', () => {
  const cases: [string, Parameters<typeof designBrasilia>[0]][] = [
    ['default', {}], ['0.6', { scale: 0.6 }], ['0.8', { scale: 0.8 }], ['1.25', { scale: 1.25 }], ['1.5', { scale: 1.5 }],
    ['no pool', { pool: false }], ['bare', { scale: 0.9, pool: false, bellTower: false, statues: false, glass: 'clear' }]
  ]
  for (const [label, o] of cases) {
    const d = label === 'default' ? full : label === '0.6' ? small : designBrasilia(o)
    const v = validateBrasilia(d, { width: d.width, depth: d.depth })
    assert.deepEqual(v.problems, [], label)
    assert.ok(v.reach.nave && v.reach.baptistery && v.walkable > 1000, label)
    assert.equal(v.hanging, 0, label)
    assert.equal(v.leakingWater, 0, label)
  }
})

test('every place you can stand can be walked to from the plaza, at every scale and with every knob', () => {
  const cases: [string, Parameters<typeof designBrasilia>[0]][] = [
    ['0.6', { scale: 0.6 }], ['0.75', { scale: 0.75 }], ['0.8', { scale: 0.8 }], ['1', { scale: 1 }], ['1.25', { scale: 1.25 }], ['1.5', { scale: 1.5 }],
    ['no pool', { pool: false }], ['bare', { scale: 0.9, pool: false, bellTower: false, statues: false, glass: 'clear' }]
  ]
  for (const [label, o] of cases) {
    const d = label === '1' ? full : label === '0.6' ? small : designBrasilia(o)
    const v = validateBrasilia(d)
    assert.equal(v.unreachable, 0, `${label}: ${v.problems.join('; ')}`)
  }
  // a platform in the air nobody can get to is caught
  const d = small
  const cells = new Uint16Array(d.cells)
  const white = d.palette.indexOf('white_concrete')
  for (let x = 2; x < 6; x++) for (let z = 2; z < 6; z++) cells[(d.height - 3) * d.depth * d.width + z * d.width + x] = white
  const v = validateBrasilia({ ...d, cells })
  assert.ok(v.unreachable >= 1 && v.problems.some(p => /cannot be walked to: 16 cells/.test(p)), v.problems.join('; '))
})

test('validation catches what is wrong: too big, floating and hanging blocks, dark rooms, leaking water, stairs under a ceiling', () => {
  assert.match(validateBrasilia(small, { width: 40, depth: 90 }).problems.join(), /does not fit/)
  const d = small
  const cells = new Uint16Array(d.cells)
  const idx = (x: number, y: number, z: number) => (y * d.depth + z) * d.width + x
  const rib = d.palette.indexOf('white_concrete')
  const air = d.palette.indexOf('air')
  cells[idx(0, d.height - 1, 0)] = rib // a block in the sky
  for (let i = 0; i < cells.length; i++) if (d.palette[cells[i]!] === 'sea_lantern') cells[i] = rib
  // a hole in the pool's wall
  const water = d.palette.indexOf('water')
  let leak = -1
  for (let i = 0; i < cells.length - 1 && leak < 0; i++) if (cells[i] === water && cells[i + 1] !== water) leak = i + 1
  assert.ok(leak > 0, 'found the pool edge')
  cells[leak] = air
  const v = validateBrasilia({ ...d, cells })
  assert.ok(v.floating >= 1 && v.hanging >= 1)
  assert.ok(v.darkSurfaces > 0 && v.darkWalkable > 0)
  assert.ok(v.leakingWater > 0)
  assert.ok(leakingWater(d, viewOf(d, BRASILIA_MATERIALS)) === 0)
  // a ceiling over a ramp stair
  const stairs = d.palette.findIndex(k => k.startsWith('polished_deepslate_stairs'))
  const s = cells.indexOf(stairs)
  const cells2 = new Uint16Array(d.cells)
  cells2[s + 2 * d.width * d.depth] = rib
  assert.equal(stairsWithoutHeadRoom({ ...d, cells: cells2 }, viewOf({ ...d, cells: cells2 }, BRASILIA_MATERIALS)), 1)
})

test('a block that only hangs from above or touches only diagonally counts as hanging', () => {
  const w = 3
  const mk = (blocks: [number, number, number][]) => {
    const cells = new Uint16Array(w * w * w).fill(AIR)
    for (const [x, y, z] of blocks) cells[(y * w + z) * w + x] = 2
    return { width: w, depth: w, height: w, cells, palette: ['', 'air', 'stone'], groundLayer: -1 }
  }
  const count = (d: ReturnType<typeof mk>) => hangingBlocks(d, viewOf(d, BRASILIA_MATERIALS))
  assert.equal(count(mk([[0, 0, 0], [0, 1, 0], [1, 1, 0]])), 0) // a column and an arm beside it
  assert.equal(count(mk([[0, 0, 0], [1, 1, 1]])), 1) // diagonal only
  assert.equal(count(mk([[0, 0, 0], [0, 1, 0], [0, 2, 0], [1, 2, 0], [1, 1, 0]])), 0) // under the arm, but beside the column
  assert.equal(count(mk([[0, 0, 0], [1, 1, 0], [1, 2, 0], [0, 2, 0]])), 3) // a diagonal step out, and what rests on it or hangs beside it
})

test('the crown: 16 ribs, pinched at the waist, flaring to the tips, glass between, the ring roof closes the nave', () => {
  const d = full
  const { x: cx, z: cz, foot, waist, waistHeight: hw, top } = d.crown
  const gl = d.groundLayer
  const inCrown = (x: number, z: number) => Math.hypot(x - cx, z - cz) <= foot + 3
  // ribs round one layer: runs of white concrete in 64 angular bins
  const ribsAt = (hh: number) => {
    const bins = new Array<boolean>(64).fill(false)
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        if (!inCrown(x, z) || at(d, x, gl + hh, z) !== 'white_concrete') continue
        const a = (Math.atan2(z - cz, x - cx) + 2 * Math.PI) % (2 * Math.PI)
        bins[Math.floor(a / (2 * Math.PI) * 64) % 64] = true
      }
    }
    let runs = 0
    for (let i = 0; i < 64; i++) if (bins[i] && !bins[(i + 63) % 64]) runs++
    return runs
  }
  /** The widest block of a layer from the crown's axis. */
  const rAt = (hh: number) => {
    let best = 0
    for (let z = 0; z < d.depth; z++) for (let x = 0; x < d.width; x++) { const k = at(d, x, gl + hh, z); if (inCrown(x, z) && k !== '' && k !== 'air') best = Math.max(best, Math.hypot(x - cx, z - cz)) }
    return best
  }
  const h = Math.round(hw / 3)
  assert.equal(ribsAt(h), 16)
  assert.ok(rAt(1) >= foot - 1, `foot ${rAt(1)}`)
  assert.ok(rAt(hw) <= waist + 4, `waist ${rAt(hw)}`)
  assert.ok(rAt(top) > rAt(hw) + 1, `tips ${rAt(top)} flare out from ${rAt(hw)}`)
  // stained glass between the ribs, a glass oculus in the ring roof, the nave clear under it
  assert.ok(d.palette.some(k => k === 'lime_stained_glass') && d.palette.some(k => k === 'blue_stained_glass'))
  assert.ok(/stained_glass/.test(at(d, cx, gl + hw, cz)))
  assert.equal(at(d, cx, gl + 3, cz), 'air')
  assert.equal(at(d, cx, 1 + 1, cz + 3), 'air')
  assert.ok(!designBrasilia({ scale: 0.6, glass: 'clear' }).palette.some(k => /stained_glass/.test(k)))
})

test('the site: the pool round the crown, the ramp down, the statues, the bell tower with four bells, the baptistery', () => {
  const d = full
  const c = brasiliaCounts(d)
  assert.ok((c.blocks.water ?? 0) > 500)
  assert.equal(c.blocks.bell, 4)
  assert.ok(d.palette.some(k => k.startsWith('polished_deepslate_stairs[facing=south')))
  assert.ok((c.blocks.waxed_weathered_copper ?? 0) === 4, 'four heads')
  const bare = designBrasilia({ scale: 0.6, pool: false, bellTower: false, statues: false })
  const cb = brasiliaCounts(bare)
  assert.ok(!cb.blocks.water && !cb.blocks.bell && !cb.blocks.waxed_weathered_copper)
  // the nave floor is four under the plaza
  assert.equal(d.groundLayer + 1 - d.targets.nave.y, 4)
})

test('symmetric west to east across the crown (glass colours, lights and mirrored stairs aside)', () => {
  const d = full
  const { x: cx } = d.crown
  const norm = (k: string) => (/sea_lantern/.test(k) ? 'light' : /glass/.test(k) ? 'glass' : k)
  const mirror = (k: string) => norm(k).replace(/facing=(east|west)/, (_m, f: string) => `facing=${f === 'east' ? 'west' : 'east'}`)
  const r = Math.round(d.crown.foot + 6)
  let diff = 0
  for (let y = 0; y < d.height; y++) for (let z = 0; z < d.depth; z++) for (let dx = 1; dx <= r; dx++) if (norm(at(d, cx + dx, y, z)) !== mirror(at(d, cx - dx, y, z))) diff++
  assert.ok(diff < 150, `${diff} cells differ from their mirror`)
})

test('deterministic', () => {
  const again = designBrasilia({ scale: 0.6 })
  assert.deepEqual(again.cells, small.cells)
  assert.deepEqual(again.palette, small.palette)
})

test('options: scale clamps, unknown glass falls back, flags', () => {
  assert.equal(brasiliaOptions({ scale: 3 }).scale, 1.5)
  assert.equal(brasiliaOptions({ scale: 0.1 }).scale, 0.6)
  assert.equal(brasiliaOptions({ glass: 'neon' as never }).glass, 'peretti')
  assert.deepEqual(brasiliaOptions(), { scale: 1, pool: true, bellTower: true, statues: true, glass: 'peretti' })
  assert.ok(designBrasilia({ scale: 1.5 }).width > full.width)
})

test('blueprint: south entrance, site here, roles by block, footing takes natural ground, stairs and bells keep their state', () => {
  const bp = brasiliaBlueprint(small)
  assert.equal(bp.facing, 'south')
  assert.equal(bp.site, 'here')
  assert.equal(bp.width, small.width)
  const footing = bp.roles[FOOTING]!
  assert.equal(footing.default, 'smooth_stone')
  assert.ok(new RegExp(footing.accept!).test('grass_block') && !new RegExp(footing.accept!).test('oak_planks'))
  const bells = bp.cells.filter(c => c.role === 'bell')
  assert.ok(bells.length === 4 && bells.every(c => c.state?.attachment === 'floor'))
  const caps = bp.cells.filter(c => c.role === 'smooth_quartz_stairs')
  assert.ok(caps.length > 100 && caps.every(c => c.state?.half === 'bottom'))
  assert.equal(solidCells(bp.cells).length, small.cells.filter(v => v > AIR).length)
  assert.equal(stairsWithoutHeadRoom(small, viewOf(small, BRASILIA_MATERIALS)), 0)
})

test('previews: top view as wide as the footprint, front view shows the crown', () => {
  const top = brasiliaTopView(full).split('\n')
  assert.equal(top.length, full.depth)
  assert.ok(Math.max(...top.map(l => l.length)) <= full.width)
  assert.match(top.join('\n'), /~/)
  const front = brasiliaFrontView(full).split('\n')
  assert.ok(front.length >= full.crown.top)
  assert.equal(brasiliaTopView(full, 2).split('\n').length, Math.ceil(full.depth / 2))
})

test('generated design: registered as brasilia_cathedral with its knobs, made from knob values (strings too)', () => {
  const g = generatedDesigns().find(x => x.name === 'brasilia_cathedral')
  assert.ok(g && g.info.knobs?.scale && g.info.knobs.pool && g.info.knobs.bell_tower && g.info.knobs.statues && g.info.knobs.glass)
  assert.deepEqual(brasiliaKnobs({ scale: '0.8', pool: 'false', bell_tower: 'true', glass: 'clear' } as never), { scale: 0.8, pool: false, bellTower: true, statues: true, glass: 'clear' })
  const bp = runGenerated('brasilia_cathedral', { settings: {}, dataDir: '.' }, { scale: 0.6, pool: true, bell_tower: true, statues: true, glass: 'peretti' })!
  assert.equal(bp.name, 'brasilia_cathedral')
  assert.equal(bp.width, small.width)
  assert.equal(solidCells(bp.cells).length, small.cells.filter(v => v > AIR).length)
})
