// Group builds, the pure parts (src/skills/groupBuildPlan.ts): units from the cathedral's
// sections, their dependencies, the spread score, the same-job check and the owner's order.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripBounds, splitUnits, inArea, spreadScore, sameBuild, parseGroupOrder, originFor } from '../src/skills/groupBuildPlan.ts'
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
