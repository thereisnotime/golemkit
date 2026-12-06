// Big builds in sections (src/skills/bigBuildPlan.ts): sections, the creative restock, progress and whispers.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planSections, inSection, stacksFor, creativeRestock, nextSection, percentDone, shouldReport, hoursLeft, type PlanCell } from '../src/skills/bigBuildPlan.ts'
import { designIcePalace, palaceBlueprint } from '../src/skills/icePalacePlan.ts'
import { placeCells, solidCells } from '../src/skills/blueprint.ts'

const palaceCells = placeCells(palaceBlueprint(designIcePalace()), { x: 1000, y: 60, z: -500 })

test('every cell of the palace is in exactly one section; sections stay under the limits', () => {
  const sections = planSections(palaceCells, { maxBlocks: 1400 })
  assert.ok(sections.length > 10)
  const counts = new Map<number, number>()
  for (const c of palaceCells) {
    const hits = sections.filter(s => inSection(s, c))
    assert.equal(hits.length, 1, `${c.x} ${c.y} ${c.z} in ${hits.length}`)
    if (c.role !== 'air') counts.set(hits[0]!.index, (counts.get(hits[0]!.index) ?? 0) + 1)
  }
  for (const s of sections) {
    assert.ok(s.blocks <= 1400, `section ${s.index}: ${s.blocks}`)
    assert.equal(counts.get(s.index) ?? 0, s.blocks)
  }
  assert.equal(sections.reduce((n, s) => n + s.blocks, 0), solidCells(palaceCells).length)
  // bottom-up
  for (let i = 1; i < sections.length; i++) assert.ok(sections[i]!.y0 >= sections[i - 1]!.y0)
})

test('a big layer is split into strips; a stack limit splits too', () => {
  const cells: PlanCell[] = []
  for (let x = 0; x < 40; x++) for (let z = 0; z < 40; z++) cells.push({ x, y: 0, z, role: x % 2 ? 'a' : 'b' })
  const s = planSections(cells, { maxBlocks: 500 })
  assert.ok(s.length >= 4)
  assert.ok(s.every(q => q.y0 === 0 && q.blocks <= 500))
  assert.equal(s[0]!.x0, 0)
  assert.equal(s[s.length - 1]!.x1, 39)
  const many: PlanCell[] = []
  for (let i = 0; i < 40; i++) many.push({ x: i, y: 0, z: 0, role: `r${i}` })
  assert.ok(planSections(many, { maxStacks: 10 }).length >= 4)
  assert.equal(stacksFor({ a: 65, b: 1 }), 3)
})

test('creative restock: clears what the section does not need, keeps tools, takes the biggest needs first', () => {
  const slots: ({ name: string, count: number } | null)[] = Array(46).fill(null)
  slots[9] = { name: 'dirt', count: 64 }
  slots[10] = { name: 'packed_ice', count: 10 }
  slots[36] = { name: 'diamond_pickaxe', count: 1 }
  for (let i = 11; i < 36; i++) slots[i] = { name: 'cobblestone', count: 64 }
  const r = creativeRestock(slots, { packed_ice: 200, glass: 30 }, { keep: /_pickaxe$/ })
  assert.ok(r.clear.includes(9) && !r.clear.includes(10) && !r.clear.includes(36))
  assert.equal(r.take.packed_ice, 190)
  assert.equal(r.take.glass, 30)
  assert.deepEqual(r.short, {})
  // no room: what doesn't fit is short
  const full = Array(46).fill(null).map((_, i) => (i >= 9 ? { name: 'diamond_pickaxe', count: 1 } : null))
  const s = creativeRestock(full, { packed_ice: 100 }, { keep: /_pickaxe$/ })
  assert.deepEqual(s.take, {})
  assert.equal(s.short.packed_ice, 100)
})

test('progress: next section, percent, whispers every 10% at most every 10 minutes, the end always', () => {
  assert.equal(nextSection({ done: [0, 1, 3], sections: 5 }), 2)
  assert.equal(nextSection({ done: [0, 1, 2], sections: 3 }), -1)
  assert.equal(percentDone([{ blocks: 100 }, { blocks: 300 }], [0]), 25)
  const t = 1_000_000_000
  assert.equal(shouldReport(9, t, {}), false)
  assert.equal(shouldReport(12, t, {}), true)
  assert.equal(shouldReport(19, t, { pct: 12, at: t - 1000 }), false)
  assert.equal(shouldReport(21, t, { pct: 12, at: t - 1000 }), false) // too soon
  assert.equal(shouldReport(21, t, { pct: 12, at: t - 11 * 60_000 }), true)
  assert.equal(shouldReport(100, t, { pct: 95, at: t - 1000 }), true)
  assert.equal(shouldReport(100, t, { pct: 100, at: t - 1000 }), false)
  assert.equal(hoursLeft(50, t - 3_600_000, t), 1)
  assert.equal(hoursLeft(0, t, t), null)
})
