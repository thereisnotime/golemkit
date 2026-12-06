// The ice palace design (src/skills/icePalacePlan.ts): options, symmetry, the checks, the blueprint and the previews.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { designIcePalace, palaceOptions, validatePalace, palaceCounts, palaceBlueprint, palaceTopView, palaceFrontView, PALACE_BLOCKS, FOOTING, AIR } from '../src/skills/icePalacePlan.ts'
import { solidCells } from '../src/skills/blueprint.ts'

const full = designIcePalace()
const small = designIcePalace({ scale: 0.4 })

test('default palace: 61 x 61, keep and spires to about 70 above the ground', () => {
  assert.equal(full.width, 61)
  assert.equal(full.depth, 61)
  const top = full.height - 1 - full.groundLayer
  assert.ok(top >= 60 && top <= 80, `top ${top}`)
  const c = palaceCounts(full)
  assert.ok(c.total > 15000 && c.total < 40000, `total ${c.total}`)
  for (const name of Object.keys(c.blocks)) assert.ok(name === FOOTING || (PALACE_BLOCKS as readonly string[]).includes(name), name)
})

test('the checks pass at every scale: held, lit, reachable, no melting ice, fits', () => {
  for (const scale of [0.35, 0.5, 0.75, 1, 1.25]) {
    const d = scale === 1 ? full : designIcePalace({ scale })
    const v = validatePalace(d, { width: d.width, depth: d.depth })
    assert.deepEqual(v.problems, [], `scale ${scale}`)
    assert.ok(v.entranceReachable && v.walkable > 100)
  }
})

test('every place you can stand on is walked to from the staircase, at every scale (live: the terraces were cut off)', () => {
  for (const scale of [0.35, 0.5, 0.75, 1, 1.25]) {
    const d = scale === 1 ? full : designIcePalace({ scale })
    const v = validatePalace(d)
    assert.equal(v.unreachable, 0, `scale ${scale}: ${v.problems.join('; ')}`)
    assert.deepEqual(v.placesUnreachable, [], `scale ${scale}`)
    assert.equal(v.hanging, 0, `scale ${scale}: builds bottom-up`)
    const names = d.places.map(p => p.name)
    for (const n of ['wall walk north', 'wall walk west', 'wall walk east', 'wall walk over the gate', 'wall walk south west', 'wall walk south east', 'gate tower west passage', 'gate tower east passage', 'keep hall', 'second tier', 'balcony',
      'podium north', 'podium west', 'podium east', 'podium south', 'first roof terrace north', 'first roof terrace west', 'first roof terrace east', 'first roof terrace south']) assert.ok(names.includes(n), `scale ${scale}: ${n}`)
    assert.equal(names.filter(n => / at the wall walk$/.test(n)).length, 4, `scale ${scale}: every corner tower at the wall walk`)
    if (d.options.towerRadius >= 3) assert.equal(names.filter(n => / (foot|lookout)$/.test(n)).length, 8, `scale ${scale}: every corner tower's foot and lookout`)
    // the third tier and its terrace where the second tier has room for stairs up
    if (scale >= 0.75) for (const n of ['third tier', 'second roof terrace north', 'second roof terrace west', 'second roof terrace east', 'second roof terrace south']) assert.ok(names.includes(n), `scale ${scale}: ${n}`)
  }
})

test('validation catches a terrace nobody can get to and a platform in the air', () => {
  // the hall flights gone: the second tier and the terraces round it are cut off
  const cells = Uint16Array.from(full.cells)
  const air = full.palette.indexOf('air')
  const layer = full.width * full.depth
  for (let i = 0; i < cells.length; i++) {
    if (!/^quartz_stairs\[facing=north/.test(full.palette[full.cells[i]!]!) || Math.floor(i / layer) < full.hall.y) continue
    for (let j = i; Math.floor(j / layer) >= full.hall.y; j -= layer) cells[j] = air // the step and the blocks under it
  }
  const v = validatePalace({ ...full, cells })
  assert.ok(v.unreachable > 0)
  assert.match(v.problems.join(), /areas you can stand on cannot be walked to/)
  assert.ok(v.placesUnreachable.includes('second tier') && v.placesUnreachable.includes('balcony'))
  // a 4 x 4 platform high in the sky over a corner
  const sky = Uint16Array.from(full.cells)
  const ice = full.palette.indexOf('packed_ice')
  for (let x = 0; x < 4; x++) for (let z = 0; z < 4; z++) sky[((full.height - 3) * full.depth + z) * full.width + x] = ice
  const w = validatePalace({ ...full, cells: sky })
  assert.equal(w.unreachable, 1)
  assert.ok(w.problems.join().includes(`16 cells at (0, ${full.height - 2}, 0)`), w.problems.join())
})

test('validation catches stairs you cannot walk up (live: the keep flights ended under the turrets)', () => {
  const cells = Uint16Array.from(full.cells)
  const step = full.palette.findIndex(k => /^quartz_stairs\[.*half=bottom/.test(k))
  const ice = full.palette.indexOf('packed_ice')
  const i = cells.findIndex((c, j) => c === step && Math.floor(j / (full.width * full.depth)) > full.hall.y + 2)
  assert.ok(i >= 0, 'an interior flight step')
  cells[i + 2 * full.width * full.depth] = ice // a block 2 over the step
  const v = validatePalace({ ...full, cells })
  assert.equal(v.blockedStairs, 1)
  assert.match(v.problems.join(), /head room/)
})

test('corner towers: a door from the courtyard, spiral steps past the wall walk to the top, at every scale with room for them', () => {
  assert.equal(full.towerTops.length, 4)
  for (const scale of [0.5, 0.75, 1, 1.25]) {
    const d = scale === 1 ? full : designIcePalace({ scale })
    const v = validatePalace(d)
    assert.equal(v.towersUnreachable, 0, `scale ${scale}`)
    if (d.options.towerRadius >= 3) assert.equal(d.towerTops.length, 4, `scale ${scale}`)
    for (const t of d.towerTops) assert.ok(t.y > d.hall.y, 'the top is above the wall walk')
  }
})

test('validation catches what is wrong: too big for the site, floating blocks, dark rooms', () => {
  assert.match(validatePalace(full, { width: 50, depth: 70 }).problems.join(), /does not fit/)
  const d = designIcePalace({ scale: 0.4 })
  const cells = new Uint16Array(d.cells)
  const idx = (x: number, y: number, z: number) => (y * d.depth + z) * d.width + x
  const ice = d.palette.indexOf('packed_ice')
  cells[idx(0, d.height - 1, 0)] = ice // a block in the sky
  // every light out
  for (let i = 0; i < cells.length; i++) if (/lantern|froglight/.test(d.palette[cells[i]!]!)) cells[i] = ice
  const v = validatePalace({ ...d, cells })
  assert.equal(v.floating, 1)
  assert.ok(v.darkSurfaces > 0 && v.darkWalkable > 0)
})

test('symmetric west to east (stairs and states aside)', () => {
  const d = full
  let diff = 0
  for (let y = 0; y < d.height; y++) {
    for (let z = 0; z < d.depth; z++) {
      for (let x = 0; x < d.width; x++) {
        const a = d.palette[d.cells[(y * d.depth + z) * d.width + x]!]!
        const b = d.palette[d.cells[(y * d.depth + z) * d.width + (d.width - 1 - x)]!]!
        const light = (k: string) => /lantern|froglight/.test(k) ? 'light' : k.replace(/\[.*$/, '')
        if (light(a) !== light(b)) diff++
      }
    }
  }
  assert.ok(diff < 40, `${diff} cells differ from their mirror`)
})

test('deterministic', () => {
  const again = designIcePalace({ scale: 0.4 })
  assert.deepEqual(again.cells, small.cells)
  assert.deepEqual(again.palette, small.palette)
})

test('options: scale shrinks, explicit values win, limits hold', () => {
  const o = palaceOptions({ scale: 0.5, keepHeight: 30 })
  assert.equal(o.size % 2, 1)
  assert.ok(o.size < 61)
  assert.equal(o.keepHeight, 30)
  assert.equal(palaceOptions({ size: 500 }).size, 121)
  assert.equal(palaceOptions({ useIce: false }).useIce, false)
  assert.equal(designIcePalace({ scale: 0.4, useIce: false }).palette.includes('ice'), false)
})

test('blueprint: south entrance, site here, roles by block, footing takes natural ground, stairs keep their state', () => {
  const bp = palaceBlueprint(small)
  assert.equal(bp.facing, 'south')
  assert.equal(bp.site, 'here')
  assert.equal(bp.width, small.width)
  const footing = bp.roles[FOOTING]!
  assert.equal(footing.default, 'snow_block')
  assert.ok(new RegExp(footing.accept!).test('grass_block') && new RegExp(footing.accept!).test('stone'))
  assert.ok(!new RegExp(footing.accept!).test('oak_planks'))
  const stairs = bp.cells.filter(c => c.role === 'quartz_stairs')
  assert.ok(stairs.length && stairs.every(c => small.palette[small.cells[(c.y * small.depth + c.z) * small.width + c.x]!] === `quartz_stairs[facing=${c.state?.facing},half=${c.state?.half}]`))
  const counted = small.cells.filter(v => v > AIR).length
  assert.equal(solidCells(bp.cells).length, counted)
})

test('previews: top view as wide as the footprint, front view shows the spire', () => {
  const top = palaceTopView(full).split('\n')
  assert.equal(top.length, 61)
  assert.ok(Math.max(...top.map(l => l.length)) <= 61)
  const front = palaceFrontView(full).split('\n')
  assert.ok(front.length > 60)
  assert.match(front[0]!, /I/) // the finial on the central spire
  assert.equal(palaceTopView(full, 2).split('\n').length, 31)
})
