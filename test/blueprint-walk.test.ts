// The walking checks on blueprints (src/skills/blueprintWalk.ts, run by blueprint-check): the
// shipped fortress passes them all, and each check catches the design that breaks it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadBlueprints, parseBlueprint, type Blueprint } from '../src/skills/blueprint.ts'
import { walkReport, walkProblems, walkChecksOf } from '../src/skills/blueprintWalk.ts'
import { checkBlueprintFile } from '../src/skills/blueprint-check.ts'

const { blueprints } = loadBlueprints()
const fortress = blueprints.get('fortress')!
const without = (bp: Blueprint, drop: (c: Blueprint['cells'][number]) => boolean): Blueprint => ({ ...bp, cells: bp.cells.filter(c => !drop(c)) })

test('fortress v3: walkable, every room with a door, stairs with head room, spider proof, lit', () => {
  assert.deepEqual(walkChecksOf(fortress), { walkable: true, spider: true, lit: true })
  const r = walkReport(fortress)
  assert.deepEqual(r.unreachable, [])
  assert.deepEqual(r.doorless, [])
  assert.equal(r.stairsNoHeadRoom, 0)
  assert.equal(r.spider, null)
  assert.deepEqual(r.dark, [])
  assert.ok(r.inside > 300, 'the yard, the walk and the towers are inside')
  assert.deepEqual(walkProblems(fortress), [])
})

test('every shipped blueprint that says walkable passes', () => {
  const opted = [...blueprints.values()].filter(bp => walkChecksOf(bp).walkable)
  assert.ok(['fortress', 'cabin', 'cottage', 'small_house', 'tower', 'watchtower'].every(n => opted.some(b => b.name === n)))
  for (const bp of opted) assert.deepEqual(walkProblems(bp), [], bp.name)
})

test('catch: no stairs to the walk leaves the walk and the tower tops out of reach', () => {
  const p = walkProblems(without(fortress, c => c.role === 'stairs'))
  assert.ok(p.some(l => /can't be walked to from outside/.test(l)), p.join('\n'))
})

test('catch: a room walled up all round is a room without a door', () => {
  // the shelter is sealed on purpose (walkable: false); said walkable, it fails
  const shelter = blueprints.get('shelter')!
  assert.equal(walkChecksOf(shelter).walkable, false)
  const bp = { ...shelter, meta: { ...shelter.meta, walkable: true } }
  assert.equal(walkReport(bp).doorless.length, 1)
  assert.ok(walkProblems(bp).some(l => /1 enclosed room without a door/.test(l)))
  // the hut with its door walled up too; with the door it has none
  const hut = blueprints.get('hut')!
  const door = hut.cells.find(c => c.role === 'door')!
  const walled = { ...hut, cells: [...hut.cells.filter(c => c !== door), { ...door, role: 'wall', state: undefined }, { ...door, y: door.y + 1, role: 'wall', state: undefined }] }
  assert.equal(walkReport(hut).doorless.length, 0)
  assert.equal(walkReport(walled).doorless.length, 1)
})

test('catch: stairs with a block over them have no head room', () => {
  const bp = parseBlueprint(`
name: low_steps
description: a stair under a slab of stone
facing: south
site: near
meta: { tags: [house], walkable: true }
roles:
  floor: { default: cobblestone }
  step: { default: cobblestone_stairs }
palette: { "#": floor, s: "step[facing=north]" }
layers:
  - ["s"]
  - [" "]
  - ["#"]
`, 'low_steps.yaml')
  assert.equal(walkReport(bp).stairsNoHeadRoom, 1)
  assert.ok(walkProblems(bp).some(l => /1 stair without head room/.test(l)))
})

test('catch: without the lip a spider climbs the wall and gets in by the battlements', () => {
  const bp = without(fortress, c => c.role === 'lip')
  const r = walkReport(bp)
  assert.ok(r.spider, 'a way in')
  assert.ok(r.spider.y >= 3, 'over the top of the wall')
  assert.ok(walkProblems(bp).some(l => /spider proof: a spider climbs in/.test(l)))
  // the outpost has no lip: it says walkable: false, and would fail if it said true
  const outpost = blueprints.get('outpost')!
  assert.equal(walkChecksOf(outpost).walkable, false)
  assert.ok(walkReport(outpost).spider)
  // spiderproof: false opts a defence blueprint out of that one check
  assert.equal(walkChecksOf({ meta: { tags: ['defence'], walkable: true, spiderproof: false } }).spider, false)
})

test('catch: without its torches the fortress is dark inside', () => {
  const p = walkProblems(without(fortress, c => c.role === 'light'))
  assert.ok(p.some(l => /^lit: \d+ dark spots inside/.test(l)), p.join('\n'))
})

test('blueprint-check: our own house or defence blueprint must say whether it is walkable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'golemkit-walk-'))
  const text = (meta: string) => `name: box\ndescription: a box\nfacing: south\nsite: near\nmeta: ${meta}\nroles:\n  wall: { default: cobblestone }\npalette: { "#": wall }\nlayers:\n  - ["#"]\n`
  const known = () => true
  writeFileSync(join(dir, 'a.yaml'), text('{ tags: [house] }'))
  assert.ok(checkBlueprintFile(join(dir, 'a.yaml'), false, { known }).problems.some(p => /meta.walkable is missing/.test(p)))
  writeFileSync(join(dir, 'b.yaml'), text('{ tags: [house], walkable: false }'))
  assert.deepEqual(checkBlueprintFile(join(dir, 'b.yaml'), false, { known }).problems, [])
  writeFileSync(join(dir, 'c.yaml'), text('{ tags: [decoration] }'))
  assert.deepEqual(checkBlueprintFile(join(dir, 'c.yaml'), false, { known }).problems, [])
})
