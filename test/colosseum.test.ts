// The colosseum design (src/skills/colosseumPlan.ts): options, symmetry, the checks, the blueprint,
// the previews and the generated design (src/skills/colosseum.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  designColosseum, colosseumOptions, validateColosseum, colosseumCounts, colosseumBlueprint, colosseumTopView, colosseumFrontView,
  COLOSSEUM_BLOCKS, FOOTING
} from '../src/skills/colosseumPlan.ts'
import { AIR } from '../src/skills/voxelPlan.ts'
import { solidCells } from '../src/skills/blueprint.ts'
import { isVanillaBlock } from '../src/skills/schematic.ts'
import { generatedDesigns, runGenerated } from '../src/skills/blueprint-library.ts'
import { colosseumKnobs } from '../src/skills/colosseum.ts'

const full = designColosseum()
const small = designColosseum({ scale: 0.75 })
const at = (d: typeof full, x: number, y: number, z: number) => d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!

test('default colosseum: 95 x 79, four storeys, a 1.6:1 arena, a reasonable block count', () => {
  assert.equal(full.width, 95)
  assert.equal(full.depth, 79)
  assert.ok(full.roof >= 25 && full.roof <= 30, `roof ${full.roof}`)
  const [aw, ad] = full.arena
  assert.ok(aw > 35 && ad > 20 && aw / ad > 1.4 && aw / ad < 1.9, `arena ${aw}x${ad}`)
  assert.equal(full.bays % 4, 0)
  const c = colosseumCounts(full)
  assert.ok(c.total > 25000 && c.total < 50000, `total ${c.total}`)
  for (const name of Object.keys(c.blocks)) assert.ok(name === FOOTING || (COLOSSEUM_BLOCKS as readonly string[]).includes(name), name)
})

test('every block is a 1.21.1 block', () => {
  for (const name of COLOSSEUM_BLOCKS) assert.ok(isVanillaBlock(name), name)
  const hypo = designColosseum({ scale: 0.75, hypogeum: true, ruined: true })
  for (const key of [...full.palette, ...hypo.palette].slice(2)) {
    const name = key.replace(/\[.*$/, '')
    if (name !== FOOTING && name !== 'air' && name) assert.ok(isVanillaBlock(name), name)
  }
})

test('the checks pass at every scale and with every knob: held, sand on blocks, lit, reachable, fits', () => {
  const cases: [string, Parameters<typeof designColosseum>[0]][] = [
    ['default', {}], ['0.75', { scale: 0.75 }], ['1.25', { scale: 1.25 }], ['1.5', { scale: 1.5 }],
    ['hypogeum', { hypogeum: true }], ['ruined', { ruined: true }], ['bare', { velarium: false, scale: 0.9 }], ['all', { scale: 0.8, hypogeum: true, ruined: true }]
  ]
  for (const [name, o] of cases) {
    const d = name === 'default' ? full : name === '0.75' ? small : designColosseum(o)
    const v = validateColosseum(d, { width: d.width, depth: d.depth })
    assert.deepEqual(v.problems, [], name)
    assert.ok(v.reach.arena && v.reach.top && v.reach.roof && v.walkable > 1000, name)
    if (o?.hypogeum) assert.equal(v.reach.hypogeum, true, name)
  }
})

test('every place you can stand can be walked to from the main gate, at every scale and with every knob', () => {
  const cases: [string, Parameters<typeof designColosseum>[0]][] = [
    ['0.5', { scale: 0.5 }], ['0.75', { scale: 0.75 }], ['1', { scale: 1 }], ['1.25', { scale: 1.25 }], ['1.5', { scale: 1.5 }],
    ['hypogeum', { hypogeum: true }], ['ruined', { ruined: true }], ['bare', { velarium: false, scale: 0.9 }], ['all', { scale: 0.8, hypogeum: true, ruined: true }]
  ]
  for (const [name, o] of cases) {
    const d = name === '1' ? full : name === '0.75' ? small : designColosseum(o)
    const v = validateColosseum(d)
    assert.equal(v.unreachable, 0, `${name}: ${v.problems.join('; ')}`)
  }
  // a platform in the air nobody can get to is caught
  const d = small
  const cells = new Uint16Array(d.cells)
  const stone = d.palette.indexOf('stone_bricks')
  for (let x = 2; x < 6; x++) for (let z = 2; z < 6; z++) cells[(d.height - 3) * d.depth * d.width + z * d.width + x] = stone
  const v = validateColosseum({ ...d, cells })
  assert.ok(v.unreachable >= 1 && v.problems.some(p => /cannot be walked to: 16 cells/.test(p)), v.problems.join('; '))
})

test('validation catches what is wrong: too big for the site, floating blocks, loose sand, dark rooms', () => {
  assert.match(validateColosseum(small, { width: 60, depth: 90 }).problems.join(), /does not fit/)
  const d = small
  const cells = new Uint16Array(d.cells)
  const idx = (x: number, y: number, z: number) => (y * d.depth + z) * d.width + x
  const stone = d.palette.indexOf('stone_bricks')
  const sand = d.palette.indexOf('sand')
  cells[idx(0, d.height - 1, 0)] = stone // a block in the sky
  cells[idx(1, d.height - 1, 0)] = sand // sand in the sky
  for (let i = 0; i < cells.length; i++) if (d.palette[cells[i]!] === 'ochre_froglight') cells[i] = stone
  const v = validateColosseum({ ...d, cells })
  assert.equal(v.floating, 2)
  assert.equal(v.looseSand, 1)
  assert.ok(v.darkSurfaces > 0 && v.darkWalkable > 0)
})

test('symmetric west to east (lights and mirrored stairs aside); ruined is not', () => {
  const mirror = (k: string) => (/ochre_froglight/.test(k) ? 'light' : k.replace(/facing=(east|west)/, (_m, f: string) => `facing=${f === 'east' ? 'west' : 'east'}`))
  const norm = (k: string) => (/ochre_froglight/.test(k) ? 'light' : k)
  const diff = (d: typeof full) => {
    let n = 0
    for (let y = 0; y < d.height; y++) for (let z = 0; z < d.depth; z++) for (let x = 0; x < d.width; x++) if (norm(at(d, x, y, z)) !== mirror(at(d, d.width - 1 - x, y, z))) n++
    return n
  }
  const intact = diff(full)
  assert.ok(intact < 200, `${intact} cells differ from their mirror`)
  assert.ok(diff(designColosseum({ ruined: true })) > intact + 1000)
})

test('the facade: open arches with an ambulatory behind, columns, the attic with masts', () => {
  const d = full
  const x = Math.round((d.width - 1) / 2)
  const R0 = d.groundLayer + 2
  // the south main gate on the axis: open on the ground floor through the outer wall into the arena
  for (let z = d.depth - 3; z > d.targets.arena.z; z--) assert.equal(at(d, x, R0, z), 'air', `gate passage at z=${z}`)
  // masts above the roof
  assert.ok(d.palette.some(k => k === 'spruce_fence'))
  assert.ok(!designColosseum({ velarium: false, scale: 0.75 }).palette.includes('spruce_fence'))
  // a cavea of stairs facing away from the arena on the north side, quartz below and sandstone above
  const seatsN = d.palette.filter(k => /_stairs\[facing=north,half=bottom\]/.test(k))
  assert.ok(seatsN.some(k => k.startsWith('smooth_quartz_stairs')) && seatsN.some(k => k.startsWith('sandstone_stairs')))
  // the hypogeum knob adds trapdoors in the arena floor
  assert.ok(designColosseum({ scale: 0.75, hypogeum: true }).palette.some(k => k.startsWith('spruce_trapdoor')))
})

test('deterministic', () => {
  const again = designColosseum({ scale: 0.75 })
  assert.deepEqual(again.cells, small.cells)
  assert.deepEqual(again.palette, small.palette)
})

test('options: scale shrinks, explicit values win, limits hold, the arena stays open', () => {
  const o = colosseumOptions({ scale: 0.8, attic: 7 })
  assert.equal(o.width % 2, 1)
  assert.ok(o.width < 95)
  assert.equal(o.attic, 7)
  assert.equal(colosseumOptions({ storey: 8 }).storey, 8)
  assert.equal(colosseumOptions({ width: 500 }).width, 143)
  assert.ok(colosseumOptions({ depth: 200, width: 81 }).depth <= 81)
  assert.equal(colosseumOptions({ hypogeum: true }).hypogeum, true)
  const tight = designColosseum({ width: 71, depth: 59, storey: 12 })
  assert.ok(tight.options.storey < 12 && tight.arena[1] >= 11)
})

test('blueprint: south gate, site here, roles by block, footing takes natural ground, stairs keep their state', () => {
  const bp = colosseumBlueprint(small)
  assert.equal(bp.facing, 'south')
  assert.equal(bp.site, 'here')
  assert.equal(bp.width, small.width)
  const footing = bp.roles[FOOTING]!
  assert.equal(footing.default, 'stone_bricks')
  assert.ok(new RegExp(footing.accept!).test('grass_block') && new RegExp(footing.accept!).test('sand'))
  assert.ok(!new RegExp(footing.accept!).test('oak_planks'))
  const seats = bp.cells.filter(c => c.role === 'sandstone_stairs')
  assert.ok(seats.length && seats.every(c => c.state?.half === 'bottom' && /^(north|south|east|west)$/.test(c.state?.facing ?? '')))
  const counted = small.cells.filter(v => v > AIR).length
  assert.equal(solidCells(bp.cells).length, counted)
})

test('previews: top view as wide as the footprint, front view shows the masts and the arcades', () => {
  const top = colosseumTopView(full).split('\n')
  assert.equal(top.length, 79)
  assert.ok(Math.max(...top.map(l => l.length)) <= 95)
  assert.match(top[Math.round(78 / 2)]!, /\./) // sand in the middle row
  const front = colosseumFrontView(full).split('\n')
  assert.ok(front.length > 25)
  assert.match(front[0]!, /!/) // the mast tops
  assert.equal(colosseumTopView(full, 2).split('\n').length, 40)
})

test('generated design: registered as colosseum with its knobs, made from knob values (strings too)', () => {
  const g = generatedDesigns().find(x => x.name === 'colosseum')
  assert.ok(g && g.info.knobs?.scale && g.info.knobs.hypogeum && g.info.knobs.ruined)
  assert.deepEqual(colosseumKnobs({ scale: '0.8', hypogeum: 'true', ruined: 'false' } as never), { scale: 0.8, hypogeum: true, ruined: false, velarium: true })
  const bp = runGenerated('colosseum', { settings: {}, dataDir: '.' }, { scale: 0.75, hypogeum: false, ruined: false, velarium: true })!
  assert.equal(bp.name, 'colosseum')
  assert.equal(bp.width, small.width)
  assert.equal(solidCells(bp.cells).length, small.cells.filter(v => v > AIR).length)
})
