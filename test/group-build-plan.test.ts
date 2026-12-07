// Group builds, the pure parts (src/skills/groupBuildPlan.ts): units from the cathedral's
// sections, their dependencies, the spread score, the same-job check and the owner's order; the
// clear units (top-down, dependencies, migration of an older job).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripBounds, splitUnits, inArea, spreadScore, sameBuild, parseGroupOrder, originFor, clearCells, clearBands, withClearUnits, migrateClearUnits, needsClearUnits, GROUP_SPEC_VERSION } from '../src/skills/groupBuildPlan.ts'
import { emptyBoard, postJob, claimUnit, completeUnit, renewLease, normalizeBoard } from '../src/core/group/boardPlan.ts'
import { planSections } from '../src/skills/bigBuildPlan.ts'
import { placeCells, solidCells, rotate } from '../src/skills/blueprint.ts'
import { brasiliaBlueprint, designBrasilia, brasiliaOptions } from '../src/skills/brasiliaCathedralPlan.ts'
import { firstNamed } from '../src/skills/groupBuild.ts'

const bp = rotate(brasiliaBlueprint(designBrasilia(brasiliaOptions({ scale: 0.6, pool: false }))), 'south')
const cells = placeCells(bp, { x: 100, y: 60, z: -40 })
const sections = planSections(cells, { maxBlocks: 1400 })
const units = splitUnits(sections, cells, { strips: 4, minWidth: 10 })

test('strips: as many as fit the minimum width, at most the cap, covering every column once', () => {
  assert.deepEqual(stripBounds(0, 9, { minWidth: 10 }), [[0, 9]])
  assert.deepEqual(stripBounds(0, 39, { strips: 4, minWidth: 10 }), [[0, 9], [10, 19], [20, 29], [30, 39]])
  assert.equal(stripBounds(0, 99, { strips: 4, minWidth: 10 }).length, 4)
  assert.equal(stripBounds(0, 24, { strips: 4, minWidth: 10 }).length, 2)
})

test('the cathedral at 0.6: every cell in exactly one unit, units of a band side by side, weights add up', () => {
  assert.ok(units.length >= sections.length * 2, `${units.length} units from ${sections.length} sections`)
  for (const c of cells) assert.equal(units.filter(u => inArea(u.area, c)).length, 1, `${c.x},${c.y},${c.z}`)
  assert.equal(units.reduce((n, u) => n + u.weight, 0) >= solidCells(cells).length, true)
  const levels = [...new Set(units.map(u => u.level))]
  assert.ok(levels.every(l => units.filter(u => u.level === l).length >= 2), 'every band has more than one unit')
})

test('dependencies: a unit waits for the band below in its own strip, never for its own band or other strips', () => {
  for (const u of units) {
    const lower = units.filter(v => v.level < u.level && v.area!.x0! <= u.area!.x1! && v.area!.x1! >= u.area!.x0!)
    // nothing under it at all (the ground carries it): no dependencies
    if (!lower.length) { assert.deepEqual(u.deps, []); continue }
    const top = Math.max(...lower.map(v => v.level))
    assert.ok(u.deps.length >= 1)
    for (const d of u.deps) {
      const v = units[d]!
      assert.equal(v.level, top)
      assert.ok(v.area!.x0! <= u.area!.x1! && v.area!.x1! >= u.area!.x0!)
    }
    // the unit right under it is always a dependency
    const under = units.find(v => v.level === top && v.area!.x0! <= u.area!.x0! && v.area!.x1! >= u.area!.x0!)
    if (under) assert.ok(u.deps.includes(under.i))
  }
})

test('spread: far from the others scores higher, nobody else working scores 0', () => {
  const row = units.filter(u => u.level === 0)
  const a = row[0]!
  const d = row.at(-1)!
  assert.equal(spreadScore(a, []), 0)
  assert.ok(spreadScore(d, [a]) > spreadScore(a, [a]))
})

test('same build: design, place, facing and knobs (in any order)', () => {
  const s = { design: 'brasilia_cathedral', origin: { x: 1, y: 2, z: 3 }, facing: 'south', knobs: { scale: 0.6, pool: false } }
  assert.ok(sameBuild(s, { ...s, knobs: { pool: false, scale: 0.6 } }))
  assert.ok(!sameBuild(s, { ...s, origin: { x: 2, y: 2, z: 3 } }))
  assert.ok(!sameBuild(s, { ...s, facing: 'east' }))
  assert.ok(!sameBuild(s, { ...s, knobs: { scale: 1, pool: false } }))
})

test("the owner's order: here, at X Y Z, facing and knobs, stop, pause, resume, status", () => {
  const w = ['cathedral', 'brasilia']
  assert.deepEqual(parseGroupOrder('build the cathedral here', w), { op: 'build', here: true, knobs: {} })
  assert.deepEqual(parseGroupOrder('rax build the cathedral at 120 64 -30 facing east scale=0.8 pool=false', w), { op: 'build', here: false, at: { x: 120, y: 64, z: -30 }, facing: 'east', knobs: { scale: '0.8', pool: 'false' } })
  assert.deepEqual(parseGroupOrder('build the brasilia cathedral at 120 -30 scale 0.6', w), { op: 'build', here: false, at: { x: 120, z: -30 }, knobs: { scale: '0.6' } })
  assert.deepEqual(parseGroupOrder('stop the cathedral', w), { op: 'stop' })
  assert.deepEqual(parseGroupOrder('pause the cathedral', w), { op: 'pause' })
  assert.deepEqual(parseGroupOrder('resume the cathedral', w), { op: 'resume' })
  assert.deepEqual(parseGroupOrder('cathedral status', w), { op: 'status' })
  assert.deepEqual(parseGroupOrder('how far is the cathedral?', w), { op: 'status' })
  assert.equal(parseGroupOrder('build a house here', w), null)
  assert.equal(parseGroupOrder('nice cathedral', w), null)
})

test('the origin puts the ground layer on the block the owner stands on; the first bot named answers', () => {
  assert.deepEqual(originFor({ x: 10.7, y: 63, z: -4.2 }, 5), { x: 10, y: 58, z: -5 })
  assert.equal(firstNamed('jax rax build the cathedral here', ['Rax', 'Jax']), 'Jax')
  assert.equal(firstNamed('rax, jax: status', ['Jax', 'Rax']), 'Rax')
  assert.equal(firstNamed('builders status', ['Jax', 'Rax']), null)
})

// ------------------------------------------------------------------ clearing the site first

test('clear cells: the design air, and everything over a column\'s lowest solid cell up to the top; nothing under it', () => {
  const tiny = [
    { x: 0, y: 1, z: 0, role: 'stone' }, // a plaza block at y1
    { x: 0, y: 3, z: 0, role: 'stone' }, // a rib over it, y2 unset between
    { x: 1, y: 1, z: 0, role: 'stone' },
    { x: 1, y: 2, z: 0, role: 'air' }
  ]
  const got = clearCells(tiny, 4).map(c => `${c.x},${c.y}`).sort()
  assert.deepEqual(got, ['0,2', '0,3', '0,4', '1,2', '1,3', '1,4'])
  assert.ok(!got.includes('0,0') && !got.includes('0,1'), 'the ground under the design and its lowest block stay')
  assert.equal(clearCells(tiny, 4).find(c => c.y === 3 && c.x === 0)!.was, 'stone', 'a solid cell over the lowest: dug while natural ground fills it')
  assert.ok(!clearCells(tiny, 4, c => c.role === 'stone').some(c => c.y === 3 && c.x === 0), 'kept roles stay (a footing)')
})

test('clear bands: top-down, every layer once', () => {
  assert.deepEqual(clearBands([{ y: 0 }, { y: 9 }], 4), [[6, 9], [2, 5], [0, 1]])
})

const clear = clearCells(cells)
const xr = { minX: Math.min(...cells.map(c => c.x)), maxX: Math.max(...cells.map(c => c.x)) }
const all = withClearUnits(units, clear, { strips: 4, minWidth: 10, ...xr })

test('clear units: appended after the build units, top-down, each waiting for the one above in its strip', () => {
  const cu = all.filter(u => u.kind === 'clear')
  assert.ok(cu.length >= 4, `${cu.length} clear units`)
  all.forEach((u, i) => assert.equal(u.i, i))
  assert.deepEqual(all.slice(0, units.length).map(u => u.level), units.map(u => u.level), 'build units keep their place')
  // every clear cell in exactly one clear unit
  for (const c of clear.filter((_, k) => k % 37 === 0)) assert.equal(cu.filter(u => inArea(u.area, c)).length, 1)
  for (const u of cu) {
    assert.ok(u.level < Math.min(...units.map(v => v.level)), 'clear before build')
    if (!u.deps.length) {
      // the top of its strip: nothing above it in its columns
      assert.ok(!cu.some(v => v !== u && v.area!.y0! > u.area!.y1! && v.area!.x0 === u.area!.x0))
      continue
    }
    assert.equal(u.deps.length, 1)
    const up = all[u.deps[0]!]!
    assert.equal(up.kind, 'clear')
    assert.equal(up.area!.x0, u.area!.x0)
    assert.ok(up.area!.y0! > u.area!.y1!, 'the one above')
    assert.ok(up.level < u.level, 'higher bands go first')
  }
})

test('build units of the bottom band wait for the lowest clear unit of their strip', () => {
  for (const u of all.slice(0, units.length)) {
    const orig = units[u.i]!
    if (orig.deps.length) { assert.deepEqual(u.deps, orig.deps); continue }
    assert.ok(u.deps.length >= 1)
    for (const d of u.deps) {
      const c = all[d]!
      assert.equal(c.kind, 'clear')
      assert.ok(!all.some(v => v.kind === 'clear' && v.deps.includes(d)), 'the lowest one of its strip')
    }
  }
})

test('a claim on a fresh job takes the top clear units first, builds only once its strip is dug out', () => {
  let board = postJob(emptyBoard('g'), { id: 'j', kind: 'build', name: 'c', spec: {}, units: all, by: 'Jax', now: 0 }).board
  const first = claimUnit(board, 'Jax', 1)
  assert.equal(first.unit!.kind, 'clear')
  assert.equal(first.unit!.deps.length, 0)
  assert.equal(first.unit!.area!.y1, Math.max(...clear.map(c => c.y)))
  // finish the clear units in order: nothing to build is ready until its strip is cleared
  board = first.board
  let now = 2
  for (;;) {
    const r = claimUnit(board, 'Jax', now++)
    if (!r.unit) break
    if (r.unit.kind !== 'clear') {
      const strip = all.filter(u => u.kind === 'clear' && u.area!.x0! <= r.unit!.area!.x1! && u.area!.x1! >= r.unit!.area!.x0!)
      assert.ok(strip.every(u => r.board.job!.units[u.i]!.state === 'done'), 'its strip is cleared')
      break
    }
    board = completeUnit(r.board, 'Jax', r.unit.i, now++).board
  }
})

test('migration: an older job gets clear units, keeps done build units, lets go of a held one that now waits', () => {
  const old = postJob(emptyBoard('g'), { id: 'j', kind: 'build', name: 'c', spec: { design: 'x' }, units, by: 'Jax', now: 0 }).board
  const done = completeUnit(old, 'Rax', 1, 5).board
  const held = claimUnit(done, 'Jax', 6, { leaseMs: 60_000 })
  assert.equal(held.unit!.kind, undefined)
  const job = held.board.job!
  assert.ok(needsClearUnits(job))
  const m = migrateClearUnits(job, clear, { strips: 4, minWidth: 10, ...xr })
  assert.equal(m.spec.v, GROUP_SPEC_VERSION)
  assert.ok(!needsClearUnits(m))
  assert.equal(m.units[1]!.state, 'done')
  assert.equal(m.units[1]!.doneBy, 'Rax')
  assert.ok(m.units.some(u => u.kind === 'clear'))
  assert.equal(m.units[held.unit!.i]!.holder, undefined, 'the held build unit is let go')
  assert.equal(renewLease({ ...held.board, job: m }, 'Jax', held.unit!.i, 7).ok, false, 'its renewal is refused')
  assert.equal(claimUnit({ ...held.board, job: m }, 'Jax', 8).unit!.kind, 'clear')
  // a second load changes nothing
  assert.equal(migrateClearUnits(m, clear, { strips: 4, minWidth: 10, ...xr }), m)
})

test('old boards (version 1) read as version 2 with their job intact', () => {
  const b = normalizeBoard({ version: 1, group: 'g', job: { id: 'j', kind: 'build', units: units.slice(0, 2), spec: {} }, history: [] }, 'g')
  assert.equal(b.version, 2)
  assert.equal(b.job!.units.length, 2)
})

test('group order: another design by name, spelling slips allowed', async () => {
  const { designNamed, designWords, editDistance } = await import('../src/skills/groupBuildPlan.ts')
  const d = designWords(['colosseum', 'brasilia_cathedral', 'fortress'])
  assert.equal(d.cathedral, 'brasilia_cathedral')
  // live 2026-12-07: "jax rax build colloseum here" went nowhere: the group brain knew only the cathedral
  const o = parseGroupOrder('rax build colloseum here', ['cathedral', 'brasilia'], d)
  assert.deepEqual(o, { op: 'build', here: true, knobs: {}, design: 'colosseum' })
  assert.equal(designNamed('build a coliseum', d), 'colosseum')
  assert.equal(designNamed('build the colosseum at 1 2 3', d), 'colosseum')
  assert.equal(designNamed('build a house', d), null)
  assert.equal(designNamed('fort', d), null, 'short words need an exact name')
  assert.equal(editDistance('colloseum', 'colosseum'), 2)
  // the group's own design still wins, with no design field (its own ground layer and knobs)
  assert.deepEqual(parseGroupOrder('build the cathedral here', ['cathedral', 'brasilia'], d), { op: 'build', here: true, knobs: {} })
  // only build orders for other designs: "stop the colosseum" is not this group's
  assert.equal(parseGroupOrder('stop the colosseum', ['cathedral', 'brasilia'], d), null)
})

test('group order: "cologne" is Cologne Cathedral; "cathedral" alone stays the group\'s own', async () => {
  const { designNamed, designWords } = await import('../src/skills/groupBuildPlan.ts')
  const d = designWords(['colosseum', 'brasilia_cathedral', 'cologne_cathedral', 'fortress'])
  assert.equal(d.cologne, 'cologne_cathedral')
  assert.equal(d.brasilia, 'brasilia_cathedral')
  assert.equal(d.cathedral, undefined, 'a part two designs share names neither')
  const w = ['cathedral', 'brasilia']
  assert.deepEqual(parseGroupOrder('jax rax build cologne here', w, d), { op: 'build', here: true, knobs: {}, design: 'cologne_cathedral' })
  assert.deepEqual(parseGroupOrder('jax rax gex build cologne here', w, d), { op: 'build', here: true, knobs: {}, design: 'cologne_cathedral' })
  assert.deepEqual(parseGroupOrder('build the cologne cathedral here scale=0.8', w, d), { op: 'build', here: true, knobs: { scale: '0.8' }, design: 'cologne_cathedral' })
  assert.equal(designNamed('build the colgne here', d), 'cologne_cathedral', 'a slip allowed')
  // the group's own words still mean the group's own design, with no design field
  assert.deepEqual(parseGroupOrder('build the cathedral here', w, d), { op: 'build', here: true, knobs: {} })
  assert.deepEqual(parseGroupOrder('build the brasilia cathedral here', w, d), { op: 'build', here: true, knobs: {} })
  assert.deepEqual(parseGroupOrder('stop the cathedral', w, d), { op: 'stop' })
  assert.equal(designNamed('build a cathedral', d), null, 'cathedral alone is ambiguous')
})
