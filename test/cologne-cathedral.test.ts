// The Cologne Cathedral design (src/skills/cologneCathedralPlan.ts): options, proportions, the
// towers, symmetry, the hollow nave, the checks, the blueprint, the previews and the generated
// design (src/skills/cologneCathedral.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  designCologne, cologneOptions, validateCologne, cologneCounts, cologneBlueprint, cologneTopView, cologneFrontView,
  COLOGNE_BLOCKS, COLOGNE_MATERIALS, FOOTING
} from '../src/skills/cologneCathedralPlan.ts'
import { AIR, viewOf, stairsWithoutHeadRoom } from '../src/skills/voxelPlan.ts'
import { solidCells } from '../src/skills/blueprint.ts'
import { isVanillaBlock } from '../src/skills/schematic.ts'
import { generatedDesigns, runGenerated } from '../src/skills/blueprint-library.ts'
import { cologneKnobs } from '../src/skills/cologneCathedral.ts'

const dflt = designCologne()
const half = designCologne({ scale: 0.5 })
const full = designCologne({ scale: 1 })
type D = typeof dflt
const at = (d: D, x: number, y: number, z: number) => d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!
const name = (k: string) => k.replace(/\[.*$/, '')
const solid = (k: string) => k !== '' && k !== 'air'
/** The highest block's layer in a column. */
const topAt = (d: D, x: number, z: number) => { for (let y = d.height - 1; y >= 0; y--) if (solid(at(d, x, y, z))) return y; return -1 }

test('real proportions at scale 1: 144 long, transept 86 across, nave and aisles 45, vault 43, ridge 61, towers 157', () => {
  assert.equal(full.plan.length, 144)
  assert.equal(full.plan.transept, 87) // 43 each side of the axis column
  assert.equal(full.plan.aisles, 45)
  assert.deepEqual(full.heights, { vault: 43, ridge: 61, towers: 157, crossing: 109 })
  // tallest point under 250 above the origin: fits under the build limit with the ground at y 62
  assert.ok(full.height <= 250 && full.groundLayer + full.heights.towers < full.height, `height ${full.height}`)
})

test('dimensions and block counts per scale', () => {
  const want: [D, number, number, number, number, number][] = [
    // design, width, depth, height, min blocks, max blocks
    [half, 53, 83, 83, 18000, 35000],
    [dflt, 61, 97, 98, 28000, 48000],
    [full, 95, 156, 161, 110000, 160000]
  ]
  for (const [d, w, dd, h, lo, hi] of want) {
    assert.deepEqual([d.width, d.depth, d.height], [w, dd, h], `scale ${d.options.scale}`)
    const c = cologneCounts(d)
    assert.ok(c.total > lo && c.total < hi, `scale ${d.options.scale}: ${c.total} blocks`)
    for (const n of Object.keys(c.blocks)) assert.ok(n === FOOTING || (COLOGNE_BLOCKS as readonly string[]).includes(n), n)
  }
  assert.equal(dflt.options.scale, 0.6)
})

test('every block is a 1.21.1 block a hand builder can place: no water, heads, falling blocks or entities', () => {
  for (const n of COLOGNE_BLOCKS) assert.ok(isVanillaBlock(n), n)
  for (const d of [dflt, half, designCologne({ scale: 0.7, spires: false, buttresses: false, interior: false })]) {
    for (const key of d.palette.slice(2)) {
      const n = name(key)
      if (n === FOOTING) continue
      assert.ok(isVanillaBlock(n), n)
      assert.ok(!/water|lava|head|skull|sand$|gravel|powder|anvil|armor_stand|item_frame/.test(n), n)
    }
  }
})

test('the checks pass at every scale and with every knob: held, bottom-up, lit, reachable, head room, fits', () => {
  const cases: [string, D][] = [
    ['0.5', half], ['0.6', dflt], ['1', full],
    ['0.55', designCologne({ scale: 0.55 })], ['0.7', designCologne({ scale: 0.7 })], ['0.75', designCologne({ scale: 0.75 })], ['0.85', designCologne({ scale: 0.85 })],
    ['no spires', designCologne({ spires: false })], ['no buttresses', designCologne({ scale: 0.8, buttresses: false })],
    ['no interior', designCologne({ interior: false })], ['bare', designCologne({ scale: 0.65, spires: false, buttresses: false, interior: false })]
  ]
  for (const [label, d] of cases) {
    const v = validateCologne(d, { width: d.width, depth: d.depth })
    assert.deepEqual(v.problems, [], label)
    assert.equal(v.hanging, 0, label)
    assert.equal(v.unreachable, 0, label)
    if (d.options.interior) assert.ok(v.reach.nave && v.reach.choir && v.reach.northTower && v.reach.southTower && v.walkable > 2000, label)
  }
})

test('validation catches what is wrong: too big, a block in the sky, dark floors', () => {
  const d = half
  assert.match(validateCologne(d, { width: 40, depth: 90 }).problems.join(), /does not fit/)
  const cells = new Uint16Array(d.cells)
  const wall = d.palette.indexOf('deepslate_bricks')
  cells[((d.height - 1) * d.depth + 0) * d.width + 0] = wall
  for (let i = 0; i < cells.length; i++) if (d.palette[cells[i]!] === 'shroomlight') cells[i] = wall
  const v = validateCologne({ ...d, cells })
  assert.ok(v.floating >= 1 && v.hanging >= 1)
  assert.ok(v.darkSurfaces > 0 && v.darkWalkable > 0)
})

test('the towers are the tallest part, at the west front, with finials on their spires', () => {
  for (const d of [half, dflt, full]) {
    const { axisX, frontZ, crossingZ } = d.plan
    let best = { y: -1, x: 0, z: 0 }
    for (let z = 0; z < d.depth; z++) for (let x = 0; x < d.width; x++) { const y = topAt(d, x, z); if (y > best.y) best = { y, x, z } }
    assert.equal(best.y, d.groundLayer + d.heights.towers, `scale ${d.options.scale}`)
    assert.equal(name(at(d, best.x, best.y, best.z)), 'tuff_brick_wall', 'a finial')
    assert.ok(best.z > crossingZ && frontZ - best.z < d.plan.length * 0.2, 'in the west towers')
    assert.notEqual(best.x, axisX, 'not on the axis')
    // both towers reach it, the crossing spire stays lower
    assert.equal(topAt(d, 2 * axisX - best.x, best.z), best.y)
    assert.ok(topAt(d, axisX, crossingZ) < best.y && topAt(d, axisX, crossingZ) >= d.groundLayer + d.heights.ridge)
  }
  // without spires the towers end at the octagon, still the tallest
  const stump = designCologne({ spires: false })
  assert.ok(stump.heights.towers < dflt.heights.towers && stump.heights.towers > stump.heights.ridge)
})

test('symmetric across the long axis (glass colours, lights and mirrored stairs aside)', () => {
  for (const d of [dflt, full]) {
    const cx = d.plan.axisX
    const norm = (k: string) => (/shroomlight/.test(k) ? 'light' : /glass/.test(k) ? 'glass' : /cracked_/.test(k) ? 'deepslate_bricks' : k)
    const mirror = (k: string) => norm(k).replace(/facing=(east|west)/, (_m, f: string) => `facing=${f === 'east' ? 'west' : 'east'}`)
    let diff = 0
    for (let y = 0; y < d.height; y++) for (let z = 0; z < d.depth; z++) for (let dx = 1; dx <= cx; dx++) if (norm(at(d, cx + dx, y, z)) !== mirror(at(d, cx - dx, y, z))) diff++
    assert.ok(diff < 200, `scale ${d.options.scale}: ${diff} cells differ from their mirror`)
  }
})

test('the nave is hollow: open from the floor to the vault, a floor under it, the vault and the roof above', () => {
  for (const d of [half, dflt, full]) {
    const { axisX: x, frontZ, crossingZ } = d.plan
    const z = Math.round((frontZ + crossingZ) / 2) - 2
    const gl = d.groundLayer
    let open = 0
    for (let y = gl + 1; y < gl + d.heights.vault; y++) if (at(d, x, y, z) === 'air') open++
    assert.ok(open >= d.heights.vault - 2, `scale ${d.options.scale}: ${open} open`)
    assert.ok(['polished_andesite', 'shroomlight'].includes(at(d, x, gl, z)))
    assert.ok(solid(at(d, x, gl + d.heights.vault + 1, z)) || solid(at(d, x, gl + d.heights.vault, z)), 'the vault')
    assert.equal(name(at(d, x, gl + d.heights.ridge, z)), 'deepslate_tiles')
    // walls a few blocks thick at most: across the nave at mid height, air between the arcades
    let wallRun = 0
    let maxRun = 0
    for (let xx = 0; xx < d.width; xx++) { if (solid(at(d, xx, gl + Math.round(d.heights.vault * 0.3), z))) maxRun = Math.max(maxRun, ++wallRun); else wallRun = 0 }
    assert.ok(maxRun <= 4, `wall run ${maxRun}`)
  }
  // without the interior the inside is left as the ground is
  const shell = designCologne({ interior: false })
  assert.equal(at(shell, shell.plan.axisX, shell.groundLayer + 2, Math.round((shell.plan.frontZ + shell.plan.crossingZ) / 2)), '')
})

test('the plan: three west portals, a choir with seven chapels, stained glass, flying buttresses', () => {
  const d = full
  const { axisX: cx, frontZ, apseZ } = d.plan
  const gl = d.groundLayer
  // the west front row at door height: open in the middle and in each tower
  const row = [...Array(d.width).keys()].map(x => at(d, x, gl + 3, frontZ))
  let portals = 0
  for (let x = 1; x < d.width; x++) if (row[x] === 'air' && row[x - 1] !== 'air') portals++
  assert.equal(portals, 3, row.map(k => (k === 'air' ? ' ' : k ? '#' : '.')).join(''))
  // seven chapels round the apse: walls beyond the ambulatory in 7 directions at window height
  const chapels = new Set<number>()
  for (let z = 0; z < apseZ; z++) {
    for (let x = 0; x < d.width; x++) {
      const r = Math.hypot(x - cx, z - apseZ)
      if (r < 17 || !solid(at(d, x, gl + 3, z)) || /wall$/.test(name(at(d, x, gl + 3, z)))) continue
      chapels.add(Math.round(Math.atan2(apseZ - z, x - cx) / (Math.PI / 6)))
    }
  }
  assert.deepEqual([...chapels].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6])
  const c = cologneCounts(d)
  for (const g of ['blue_stained_glass', 'red_stained_glass', 'yellow_stained_glass']) assert.ok((c.blocks[g] ?? 0) > 100, g)
  assert.ok((c.blocks.deepslate_tiles ?? 0) > 5000 && (c.blocks.deepslate_tile_stairs ?? 0) > 1000, 'a dark tile roof')
  assert.ok((c.blocks.gold_block ?? 0) >= 4, 'the shrine and the star')
  const bare = cologneCounts(designCologne({ scale: 1, buttresses: false }))
  assert.ok(c.total - bare.total > 3000, `buttresses add ${c.total - bare.total}`)
})

test('deterministic', () => {
  const again = designCologne({ scale: 0.5 })
  assert.deepEqual(again.cells, half.cells)
  assert.deepEqual(again.palette, half.palette)
})

test('options: scale clamps to 0.5..1, defaults, flags', () => {
  assert.equal(cologneOptions({ scale: 3 }).scale, 1)
  assert.equal(cologneOptions({ scale: 0.1 }).scale, 0.5)
  assert.deepEqual(cologneOptions(), { scale: 0.6, spires: true, buttresses: true, interior: true })
})

test('blueprint: west front facing south, site here, roles by block, footing takes natural ground, stairs keep their state', () => {
  const bp = cologneBlueprint(half)
  assert.equal(bp.facing, 'south')
  assert.equal(bp.site, 'here')
  assert.equal(bp.width, half.width)
  // the towers stand at the south (front) end as drawn: rotating to a facing turns them to face it
  assert.ok(half.plan.frontZ > half.plan.crossingZ && half.plan.crossingZ > half.plan.apseZ)
  const footing = bp.roles[FOOTING]!
  assert.equal(footing.default, 'smooth_stone')
  assert.ok(new RegExp(footing.accept!).test('grass_block') && !new RegExp(footing.accept!).test('oak_planks'))
  const stairs = bp.cells.filter(c => /_stairs$/.test(c.role))
  assert.ok(stairs.length > 500 && stairs.every(c => c.state?.half === 'bottom' && /^(north|south|east|west)$/.test(c.state?.facing ?? '')))
  assert.ok(bp.cells.filter(c => /_slab$/.test(c.role)).every(c => c.state?.type === 'bottom'))
  assert.equal(solidCells(bp.cells).length, half.cells.filter(v => v > AIR).length)
  assert.equal(stairsWithoutHeadRoom(half, viewOf(half, COLOGNE_MATERIALS)), 0)
})

test('previews: top view as deep as the site, front view shows the towers', () => {
  const top = cologneTopView(dflt).split('\n')
  assert.equal(top.length, dflt.depth)
  assert.ok(Math.max(...top.map(l => l.length)) <= dflt.width)
  const front = cologneFrontView(dflt).split('\n')
  assert.ok(front.length >= dflt.heights.towers)
  assert.match(front[0]!, /\+/)
})

test('generated design: registered as cologne_cathedral with its knobs, made from knob values (strings too)', () => {
  const g = generatedDesigns().find(x => x.name === 'cologne_cathedral')
  assert.ok(g && g.info.knobs?.scale && g.info.knobs.spires && g.info.knobs.buttresses && g.info.knobs.interior)
  assert.equal(g.info.knobs.scale.default, 0.6)
  assert.deepEqual(cologneKnobs({ scale: '0.8', spires: 'false', interior: 'true' } as never), { scale: 0.8, spires: false, buttresses: true, interior: true })
  const bp = runGenerated('cologne_cathedral', { settings: {}, dataDir: '.' }, { scale: 0.5, spires: true, buttresses: true, interior: true })!
  assert.equal(bp.name, 'cologne_cathedral')
  assert.equal(bp.width, half.width)
  assert.equal(solidCells(bp.cells).length, half.cells.filter(v => v > AIR).length)
})

test('cologne: the blueprint reports its ground layer, so a group order from another group lands on the ground', async () => {
  const { cologneGenerator } = await import('../src/skills/cologneCathedral.ts')
  const { colosseumGenerator } = await import('../src/skills/colosseum.ts')
  assert.equal(cologneGenerator({ settings: {} } as never, {})!.meta?.groundLayer, 1)
  // the colosseum's depends on its knobs (footing, hypogeum): read from the design, not a fixed number
  const plain = colosseumGenerator({ settings: {} } as never, { hypogeum: false })!.meta?.groundLayer as number
  const deep = colosseumGenerator({ settings: {} } as never, { hypogeum: true })!.meta?.groundLayer as number
  assert.equal(deep - plain, 5)
})
