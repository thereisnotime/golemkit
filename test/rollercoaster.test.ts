// The rollercoaster (src/skills/rollercoasterPlan.ts, src/skills/rollercoaster.ts): the circuit
// and its rules, rail shapes as vanilla places them in any order, a ridden minecart round the
// track (test/coaster-helpers.ts), the station, the blueprint and the generated design.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  designCoaster, coasterOptions, coasterLayout, circuitShapes, validateCoaster, coasterCounts, coasterBlueprint, coasterTopView, coasterSideView,
  shapeBetween, COASTER_BLOCKS, COASTER_DEFAULTS, FOOTING, type CoasterDesign, type CoasterOptions
} from '../src/skills/rollercoasterPlan.ts'
import { AIR } from '../src/skills/voxelPlan.ts'
import { rotate, solidCells, orderCells, resolveRoles, placeCells } from '../src/skills/blueprint.ts'
import { rotateState, rotateRailShape } from '../src/skills/blockstate.ts'
import { isVanillaBlock } from '../src/skills/schematic.ts'
import { generatedDesigns, runGenerated } from '../src/skills/blueprint-library.ts'
import { coasterKnobs, coasterGenerator } from '../src/skills/rollercoaster.ts'
import { designWords, parseGroupOrder } from '../src/skills/groupBuildPlan.ts'
import { placeRails, shuffled, ride, MAX_MOVE, VMAX_VANILLA } from './coaster-helpers.ts'

const dflt = designCoaster()
const at = (d: CoasterDesign, x: number, y: number, z: number) => d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!
const name = (k: string) => k.replace(/\[.*$/, '')

/** Every knob combination worth riding: sizes at both ends, each theme, no helix, no station. */
const VARIANTS: Partial<CoasterOptions>[] = [
  {}, { height: 12, length: 0 }, { height: 24, length: 16 }, { height: 18, length: 8 }, { height: 13, length: 3 },
  { helix: false }, { helix: false, height: 24, length: 0 }, { helix: false, height: 12, length: 16 },
  { theme: 'stone' }, { theme: 'quartz', station: false }, { station: false, height: 20 }
]
const designs = VARIANTS.map(o => ({ o, d: designCoaster(o) }))
const label = (o: Partial<CoasterOptions>) => JSON.stringify(o)

test('default size: small enough for a group, still a ride', () => {
  assert.deepEqual([dflt.width, dflt.depth, dflt.height], [21, 23, 19])
  const c = coasterCounts(dflt)
  assert.ok(c.total > 300 && c.total < 600, `${c.total} blocks`)
  assert.equal(dflt.track.length, 84)
  assert.deepEqual(dflt.heights, { lift: 14, helix: 8 })
  for (const n of Object.keys(c.blocks)) assert.ok(n === FOOTING || COASTER_BLOCKS.includes(n), n)
  // the biggest still well under the cathedrals
  const big = designCoaster({ height: 24, length: 16 })
  assert.ok(coasterCounts(big).total < 1500 && big.width <= 45 && big.height <= 30, `${big.width}x${big.depth}x${big.height}`)
})

test('every block is a vanilla 1.21.1 block, no fluids, nothing that falls', () => {
  for (const n of COASTER_BLOCKS) assert.ok(isVanillaBlock(n), n)
  for (const { d } of designs) for (const k of d.palette.slice(2)) assert.ok(!/water|lava|sand$|gravel|powder/.test(name(k)), k)
})

test('the rules hold for every knob combination: closed circuit, shapes, beds, power, head room, held, bottom-up', () => {
  for (const { o, d } of designs) {
    const v = validateCoaster(d, { width: d.width, depth: d.depth })
    assert.deepEqual(v.problems, [], label(o))
    assert.equal(v.brakes, 2, label(o))
    assert.ok(v.boosters >= d.options.height, label(o))
  }
})

test('one closed circuit: each rail joined to the one before and after, nothing else within reach', () => {
  for (const { o, d } of designs) {
    const t = d.track
    const n = t.length
    for (let i = 0; i < n; i++) {
      const c = t[i]!
      const nb = t.filter((r, j) => j !== i && Math.abs(r.x - c.x) + Math.abs(r.z - c.z) === 1 && Math.abs(r.y - c.y) <= 1).map(r => t.indexOf(r)).sort((a, b) => a - b)
      assert.deepEqual(nb, [(i - 1 + n) % n, (i + 1) % n].sort((a, b) => a - b), `${label(o)} rail ${i}`)
      // at most one level between neighbours, one per block forward
      assert.ok(Math.abs(t[(i + 1) % n]!.level - c.level) <= 1)
    }
    // no two rails in one place, no rail over another closer than 4 levels (rail, two air, the bed)
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = t[i]!; const b = t[j]!
      if (a.x === b.x && a.z === b.z) assert.ok(Math.abs(a.y - b.y) >= 4, `${label(o)} rails ${i} and ${j} stacked ${Math.abs(a.y - b.y)} apart`)
    }
  }
})

test('slopes only on straights, curves flat, powered rails straight, the top of every slope straight', () => {
  for (const { o, d } of designs) {
    const t = d.track
    const n = t.length
    for (let i = 0; i < n; i++) {
      const c = t[i]!
      const curve = !/^(north_south|east_west|ascending_)/.test(c.shape)
      if (curve) {
        assert.equal(c.kind, 'rail', `${label(o)} powered curve ${i}`)
        for (const j of [i - 1, i + 1]) assert.ok(t[(j + n) % n]!.level === c.level, `${label(o)} curve ${i} not level with ${j}`)
      }
      if (c.shape.startsWith('ascending')) {
        const up = t[(i + 1) % n]!.level > c.level ? t[(i + 1) % n]! : t[(i - 1 + n) % n]!
        assert.ok(!/_(east|west)$|^(north|south)_/.test(up.shape) || /^ascending|^north_south|^east_west/.test(up.shape), `${label(o)} slope ${i} tops out in a curve`)
      }
    }
  }
  assert.equal(shapeBetween('north', 'east', 'north'), null, 'no rail slopes in a curve')
  assert.equal(shapeBetween('west', 'east', 'east'), 'ascending_east')
  assert.throws(() => circuitShapes([{ x: 0, z: 0, level: 0 }, { x: 1, z: 0, level: 1 }, { x: 1, z: 1, level: 1 }, { x: 0, z: 1, level: 0 }]))
})

test('vanilla rail placement gives every rail its drawn shape, in any order and any look', () => {
  for (const { o, d } of designs) {
    const want = d.track.map(r => r.shape)
    const n = d.track.length
    const orders: number[][] = [[...Array(n).keys()], [...Array(n).keys()].reverse()]
    for (let s = 1; s <= 60; s++) orders.push(shuffled(n, s * 7919 + n))
    // the builder's order: layer by layer, each layer from its supported cells outwards
    const bp = coasterBlueprint(d)
    const railCells = bp.cells.filter(c => /rail$/.test(c.role))
    const built = orderCells(railCells, resolveRoles(bp, {})).map(c => d.track.findIndex(r => r.x === c.x && r.y === c.y && r.z === c.z))
    orders.push(built)
    for (const [k, order] of orders.entries()) {
      const got = placeRails(d.track, order, i => ((i + k) % 2 ? 'east_west' : 'north_south'))
      const wrong = got.map((g, i) => (g === want[i] ? null : `${i}: ${g} not ${want[i]}`)).filter(Boolean)
      assert.deepEqual(wrong, [], `${label(o)} order ${k}`)
    }
  }
})

test('the emulation catches a bad layout: a parallel track one block over joins the wrong rail', () => {
  // two straight runs side by side, placed one after the other: the second joins the first
  const rails = [
    { x: 0, y: 0, z: 0, kind: 'rail' }, { x: 1, y: 0, z: 0, kind: 'rail' }, { x: 2, y: 0, z: 0, kind: 'rail' },
    { x: 1, y: 0, z: 1, kind: 'rail' }
  ]
  const shapes = placeRails(rails, [0, 1, 2, 3])
  assert.equal(shapes[3], 'north_south', 'the lone rail joins the run beside it')
  assert.equal(shapes[1], 'east_west', 'the run keeps its shape: it was full')
  // a one-block valley cannot be flat in vanilla
  const valley = placeRails([{ x: 0, y: 1, z: 0, kind: 'rail' }, { x: 1, y: 0, z: 0, kind: 'rail' }, { x: 2, y: 1, z: 0, kind: 'rail' }], [0, 2, 1])
  assert.match(valley[1]!, /^ascending/)
})

test('a ridden minecart started at the station runs the whole circuit and stops at the station again', () => {
  for (const { o, d } of designs) {
    for (const cap of [VMAX_VANILLA, 0.4]) {
      const r = ride(d.track, d.stop, { cap })
      const tag = `${label(o)} cap ${cap}: ${r.end} at rail ${r.stoppedAt} after ${r.seconds} s, min ${r.minSpeed.toFixed(3)} at ${r.minSpeedAt}`
      assert.ok(r.completed, tag)
      assert.equal(d.track[r.stoppedAt]!.kind, 'brake', tag)
      // every rail entered, never slower than 1 block a second after leaving the brakes
      assert.ok(r.entry.every((v, i) => i === d.stop || Number.isFinite(v)), `${tag}: a rail never reached`)
      assert.ok(r.minSpeed > 0.05, tag)
      // a tick never moves a cart past a whole rail; vanilla's speed cap holds
      assert.ok(r.maxMove <= MAX_MOVE + 1e-9 && r.maxSpeed <= VMAX_VANILLA + 0.1, tag)
      assert.ok(r.seconds > 5 && r.seconds < 60, tag)
    }
  }
  const r = ride(dflt.track, dflt.stop)
  assert.ok(r.seconds > 8 && r.seconds < 14, `a lap ${r.seconds} s`)
})

test('without the button the cart stays at the stop; arriving at full speed it still stops on the brakes', () => {
  const still = ride(dflt.track, dflt.stop, { buttonTicks: 0, maxTicks: 200 })
  assert.equal(still.end, 'stuck')
  assert.equal(still.stoppedAt, dflt.stop)
  assert.equal(still.ticks, 0)
  // started on the first brake (where a fast cart might stop): it goes too
  const fromFirst = ride(dflt.track, dflt.stop - 1)
  assert.ok(fromFirst.completed, fromFirst.end)
})

test('the station: brakes on a slope down, plain rails either side, the button beside the lower brake, no power into the brakes', () => {
  for (const { o, d } of designs) {
    const t = d.track
    const s = d.stop
    assert.deepEqual([t[s - 2]!.kind, t[s - 1]!.kind, t[s]!.kind, t[s + 1]!.kind, t[s + 2]!.kind], ['rail', 'brake', 'brake', 'rail', 'booster'], label(o))
    assert.deepEqual([t[s - 2]!.level, t[s - 1]!.level, t[s]!.level, t[s + 1]!.level], [2, 1, 0, 0], label(o))
    assert.match(at(d, d.button.x, d.button.y, d.button.z), /^stone_button\[face=floor\]$/)
    assert.equal(d.button.y, t[s]!.y)
    assert.equal(Math.abs(d.button.x - t[s]!.x) + Math.abs(d.button.z - t[s]!.z), 1)
    // the platform under the rider's feet beside the stop, air to stand in
    const b = d.boarding
    assert.ok(name(at(d, b.x, b.y - 1, b.z)) !== 'air' && at(d, b.x, b.y, b.z) === 'air' && at(d, b.x, b.y + 1, b.z) === 'air', label(o))
    // every booster on a redstone block; no redstone block within a step of a brake
    for (const r of t) if (r.kind === 'booster') assert.equal(at(d, r.x, r.y - 1, r.z), 'redstone_block')
    for (const r of t.filter(r => r.kind === 'brake')) {
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) assert.notEqual(at(d, r.x + dx!, r.y + dy!, r.z + dz!), 'redstone_block')
    }
    if (d.options.station) assert.ok(at(d, t[s]!.x, t[s]!.y + 3, t[s]!.z).includes('_slab'), `${label(o)}: a roof over the stop`)
  }
})

test('the lift hill is all powered rails, the helix stacks four levels apart round its core', () => {
  for (const { o, d } of designs) {
    const t = d.track
    const climbs = t.filter((r, i) => t[(i + 1) % t.length]!.level === r.level + 1)
    assert.equal(climbs.length, d.options.height, label(o))
    assert.ok(climbs.every(r => r.kind === 'booster'), `${label(o)}: every climbing rail is powered`)
  }
  const t = dflt.track
  assert.equal(Math.max(...t.map(r => r.level)), 14)
  // the helix: cells passed twice, four levels apart, round a core column
  const stacked = (d: CoasterDesign) => d.track.filter((r, i) => d.track.some((q, j) => j > i && q.x === r.x && q.z === r.z))
  const twice = stacked(dflt)
  assert.ok(twice.length >= 7, `${twice.length} cells passed twice`)
  for (const r of twice) {
    const lower = dflt.track.find(q => q !== r && q.x === r.x && q.z === r.z)!
    assert.equal(Math.abs(lower.y - r.y), 4)
  }
  const helix = twice.map(r => r)
  const cx = (Math.min(...helix.map(r => r.x)) + Math.max(...helix.map(r => r.x))) / 2
  const cz = (Math.min(...helix.map(r => r.z)) + Math.max(...helix.map(r => r.z))) / 2
  assert.notEqual(at(dflt, Math.floor(cx), dflt.groundLayer + 5, Math.floor(cz)), '', 'the core')
  const noHelix = designCoaster({ helix: false })
  assert.equal(stacked(noHelix).length, 0)
  assert.equal(noHelix.heights.helix, 2)
})

test('options: defaults, clamps, themes', () => {
  assert.deepEqual(coasterOptions(), COASTER_DEFAULTS)
  assert.deepEqual(coasterOptions({ height: 99, length: -3 }), { ...COASTER_DEFAULTS, height: 24, length: 0 })
  assert.equal(coasterOptions({ height: 3 }).height, 12)
  assert.equal(coasterOptions({ theme: 'gold' as never }).theme, 'wood')
  assert.equal(coasterLayout(coasterOptions()).cells.length, dflt.track.length)
  assert.equal(name(at(designCoaster({ theme: 'stone' }), dflt.track[5]!.x, dflt.track[5]!.y - 1, dflt.track[5]!.z)), 'redstone_block')
})

test('deterministic', () => {
  const again = designCoaster()
  assert.deepEqual(again.cells, dflt.cells)
  assert.deepEqual(again.palette, dflt.palette)
})

test('blueprint: station south, site here, rails keep their shape and turn with the blueprint', () => {
  const bp = coasterBlueprint(dflt)
  assert.equal(bp.facing, 'south')
  assert.equal(bp.site, 'here')
  assert.equal(bp.meta?.groundLayer, 1)
  assert.equal(solidCells(bp.cells).length, dflt.cells.filter(v => v > AIR).length)
  const rails = bp.cells.filter(c => /rail$/.test(c.role))
  assert.equal(rails.length, dflt.track.length)
  assert.ok(rails.every(c => c.state?.shape))
  assert.equal(bp.roles.stone_button!.kind, 'attachment', 'the button goes in after the blocks')
  assert.equal(bp.roles.lantern!.kind, 'attachment')
  assert.equal(bp.roles.rail!.kind, 'block')
  // turned east, the circuit still joins up: shapes recomputed from the turned positions match the turned states
  for (const facing of ['east', 'north', 'west'] as const) {
    const turned = rotate(bp, facing)
    const cells = placeCells(turned, { x: 0, y: 0, z: 0 })
    const byPos = new Map(cells.filter(c => /rail$/.test(c.role)).map(c => [`${c.x},${c.y},${c.z}`, c]))
    const order = dflt.track.map(r => {
      const local = bp.cells.find(c => c.x === r.x && c.y === r.y && c.z === r.z)!
      return cells.find(c => c.local === turned.cells[bp.cells.indexOf(local)])!
    })
    const track = order.map((c, i) => ({ x: c.x, y: c.y, z: c.z, kind: dflt.track[i]!.kind }))
    const got = placeRails(track, shuffled(track.length, 3))
    assert.deepEqual(got, order.map(c => c.state!.shape), facing)
    assert.equal(byPos.size, dflt.track.length)
  }
})

test('rail shapes turn: straights swap, slopes and curves turn clockwise', () => {
  assert.equal(rotateRailShape('north_south', 1), 'east_west')
  assert.equal(rotateRailShape('east_west', 2), 'east_west')
  assert.equal(rotateRailShape('ascending_north', 1), 'ascending_east')
  assert.equal(rotateRailShape('ascending_west', 3), 'ascending_south')
  assert.equal(rotateRailShape('south_east', 1), 'south_west')
  assert.equal(rotateRailShape('north_east', 1), 'south_east')
  assert.equal(rotateRailShape('north_west', 2), 'south_east')
  assert.equal(rotateRailShape('inner_left', 1), 'inner_left', 'stairs keep theirs')
  assert.deepEqual(rotateState({ facing: 'north', shape: 'outer_right' }, 1), { facing: 'east', shape: 'outer_right' })
})

test('previews: the top view shows the circuit, the side view the lift hill', () => {
  const top = coasterTopView(dflt).split('\n')
  assert.equal(top.length, dflt.depth)
  assert.ok(top.join('').includes('P') && top.join('').includes('+'))
  const side = coasterSideView(dflt).split('\n')
  assert.ok(side.length >= dflt.options.height)
})

test('generated design: registered as rollercoaster with its knobs, made from knob values (strings too), ordered to a group', () => {
  const g = generatedDesigns().find(x => x.name === 'rollercoaster')
  assert.ok(g && g.info.knobs?.height && g.info.knobs.length && g.info.knobs.helix && g.info.knobs.theme && g.info.knobs.station)
  assert.deepEqual(coasterKnobs({ height: '18', helix: 'false', theme: 'stone' } as never), { height: 18, length: 4, helix: false, theme: 'stone', station: true })
  const bp = runGenerated('rollercoaster', { settings: {}, dataDir: '.' }, { height: 12, length: 0, helix: true, theme: 'wood', station: true })!
  assert.equal(bp.name, 'rollercoaster')
  assert.equal(bp.width, designCoaster({ height: 12, length: 0 }).width)
  assert.equal(coasterGenerator({ settings: {} } as never, {})!.meta?.groundLayer, 1)
  const words = designWords(['colosseum', 'cologne_cathedral', 'rollercoaster'])
  assert.deepEqual(parseGroupOrder('jax rax build the rollercoaster here', ['cathedral'], words), { op: 'build', here: true, knobs: {}, design: 'rollercoaster' })
  assert.equal(parseGroupOrder('build a roller coaster here height=20', ['cathedral'], words)?.op, 'build')
  assert.deepEqual((parseGroupOrder('build a roller coaster here height=20', ['cathedral'], words) as { design?: string, knobs: object }).design, 'rollercoaster')
})
