// The parametric fortress (src/skills/fortressPlan.ts): the design, its proof, the blueprint,
// materials, the site rules and the run's state machine.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TOGGLES, getPath } from '../src/core/toggles.ts'
import {
  generateFortress, validateFortress, fortressBlueprint, fortressBill, stoneNeeded, fortressSettings, FORTRESS_DEFAULTS, FORTRESS_TEMPLATE,
  spawnCells, lightMap, floorLevel, flatness, fortressSiteVerdict, scoutTargets, fortressStep, applyFortressLook, fortressNews, footprint,
  type FortressModel, type FortressState, type FortressSite
} from '../src/skills/fortressPlan.ts'
import { rotate, placeCells } from '../src/skills/blueprint.ts'
import { blueprintStages, stageCells, interiorOf } from '../src/skills/basePlan.ts'
import { START_OVER_DEFAULTS, type SiteFacts } from '../src/skills/startOverPlan.ts'

const at = (m: FortressModel, x: number, y: number, z: number) => m.cells.get(`${x},${y},${z}`)

test('settings: every key has a toggle, defaults pass their schemas, sizes made odd', () => {
  const keys = (o: object, pre = ''): string[] => Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${pre}${k}.`) : [`${pre}${k}`])
  const toggles = TOGGLES.filter(t => t.key.startsWith('fortress.')).map(t => t.key.slice('fortress.'.length)).sort()
  assert.deepEqual(keys(FORTRESS_DEFAULTS).sort(), toggles)
  for (const t of TOGGLES.filter(t => t.key.startsWith('fortress.'))) assert.ok(t.schema.safeParse(getPath(FORTRESS_DEFAULTS as never, t.key.slice(9))).success, t.key)
  assert.equal(fortressSettings({ farmSize: 8 }).farmSize, 7)
  assert.equal(fortressSettings({ wallHeight: 2 }).wallHeight, 4)
  assert.equal(fortressSettings({ spawnMin: 100, spawnMax: 50 }).spawnMax, 116)
})

test('default fortress on flat ground passes every check', () => {
  const m = generateFortress()
  const v = validateFortress(m)
  assert.deepEqual(v.problems, [])
  assert.equal(m.w, 25)
  assert.equal(m.top, 4)
  // the lip: every outer ring cell at the top course, corners too
  for (const [x, z] of [[0, 0], [24, 0], [0, 24], [24, 24], [12, 0], [0, 12]]) assert.equal(at(m, x!, 4, z!)?.role, 'lip', `${x} ${z}`)
  // the gate: door at the south wall, lip over it
  assert.equal(at(m, 12, 1, 23)?.role, 'door')
  assert.equal(at(m, 12, 3, 23)?.role, 'wall')
  assert.equal(at(m, 12, 4, 24)?.role, 'lip')
  // the farm: a 9x9 plot, water in the middle, fence round it with one gap
  assert.deepEqual(m.plot, { x0: 13, z0: 3, size: 9 })
  assert.deepEqual(m.water, [{ x: 17, z: 7 }])
  // the house with a bed, two chests, a table and a furnace
  const roles = [...m.cells.values()].map(c => c.role)
  for (const r of ['bed', 'chest', 'table', 'furnace', 'house_door', 'roof']) assert.ok(roles.includes(r), r)
  assert.ok(m.lights.length > 3 && m.lights.length < 30, `${m.lights.length} lights`)
})

test('lights: every spawnable cell is lit; without them it is dark', () => {
  const m = generateFortress()
  const dark = (sources: typeof m.lights) => { const lit = lightMap(m, sources); return spawnCells(m).filter(c => (lit.get(`${c.x},${c.y},${c.z}`) ?? 0) < 1).length }
  assert.equal(dark(m.lights), 0)
  assert.ok(dark([]) > 100)
  // the wall top and the roof count as spawnable and are covered
  assert.ok(spawnCells(m).some(c => c.y === m.top + 1))
  assert.ok(spawnCells(m).some(c => c.y === 5))
  // a lantern design needs no more lights than a torch one
  assert.ok(generateFortress({ light: 'lantern' }).lights.length <= m.lights.length)
})

test('validator catches a gap, a missing lip corner, a dark corner and a dry farm', () => {
  const m = generateFortress()
  m.cells.delete('5,1,1')
  m.cells.delete('5,2,1')
  m.cells.delete('0,4,0')
  m.lights.pop()
  m.water = []
  const p = validateFortress(m).problems.join('; ')
  assert.match(p, /gap in the wall at 5 1 1/)
  assert.match(p, /no lip at 0 0/)
  assert.match(p, /dark cells/)
  assert.match(p, /dry/)
})

test('uneven ground: foundation down to the ground, yard filled and dug, walls high enough outside', () => {
  // a slope: west side 2 lower, a bump of 2 in the middle of the yard, a hole under the east wall
  const ground = (x: number, z: number) => x < 6 ? -2 : (x === 10 && z === 16) ? 2 : (x === 23 && z === 10) ? -3 : x === 24 ? 1 : 0
  const m = generateFortress({}, ground)
  assert.deepEqual(validateFortress(m).problems, [])
  // the top course clears the highest ground under the walls and the lip by wallHeight
  assert.equal(m.top, 5)
  // west wall column: foundation from -2 up
  for (let y = -2; y <= 0; y++) assert.equal(at(m, 1, y, 10)?.role, 'foundation')
  // east wall over the hole
  for (let y = -3; y <= 0; y++) assert.equal(at(m, 23, y, 10)?.role, 'foundation')
  // yard dips filled, the bump dug away
  assert.equal(at(m, 3, -1, 12)?.role, 'fill')
  assert.ok(['air', 'light'].includes(at(m, 10, 1, 16)?.role ?? ''))
  assert.equal(at(m, 10, 2, 16)?.role, 'air')
  assert.equal(m.minY, -3)
})

test('sizes and options: rectangles, no farm, a pen, taller walls', () => {
  for (const o of [{ width: 15, depth: 27 }, { farmSize: 0 }, { penSize: 4 }, { wallHeight: 6 }, { houseWidth: 0 }, { width: 11, depth: 11, farmSize: 5 }]) {
    const m = generateFortress(o)
    assert.deepEqual(validateFortress(m).problems, [], JSON.stringify(o))
  }
  assert.equal(generateFortress({ farmSize: 0 }).plot, null)
  assert.ok([...generateFortress({ penSize: 4 }).cells.values()].some(c => c.role === 'pen_gate'))
})

test('blueprint: base projects read its stages, interior, gate and farm plot', () => {
  const m = generateFortress({}, (x, z) => x < 4 ? -1 : 0)
  const bp = fortressBlueprint(m)
  assert.equal(bp.name, FORTRESS_TEMPLATE)
  assert.equal(bp.meta!.floorLayer, 1)
  const stages = blueprintStages(bp)
  assert.deepEqual(stages.map(s => s.name), ['walls', 'lights', 'floor', 'farm', 'pen', 'house'])
  for (const facing of ['south', 'east', 'north', 'west'] as const) {
    const cells = placeCells(rotate(bp, facing), { x: 100, y: 63, z: -50 })
    const walls = stageCells(cells, stages[0]!, stages)
    assert.ok(walls.some(c => c.role === 'lip') && walls.some(c => c.role === 'door'))
    const interior = interiorOf(cells, ['floor'])
    assert.ok(interior, facing)
    assert.equal(interior.y, 64, 'the yard floor is the layer floorLayer above the origin')
    // the farm plot cells, by glyph
    assert.equal(cells.filter(c => c.local.glyph === 'p' || c.local.glyph === 'w').length, 81)
  }
  // every cell is in exactly one stage (air cells aside)
  const all = placeCells(bp, { x: 0, y: 0, z: 0 }).filter(c => c.role !== 'air')
  const counted = stages.reduce((n, s) => n + stageCells(all, s, stages).length, 0)
  assert.equal(counted, all.length)
})

test('materials: stone for the walls, the lip and the roof', () => {
  const bill = fortressBill(generateFortress())
  // 88 wall columns x 4 high minus the door's two cells, and 96 lip cells
  assert.equal(bill.wall, 88 * 4 - 2)
  assert.equal(bill.lip, 96)
  assert.equal(bill.door, 1)
  assert.ok(stoneNeeded(bill) > 500 && stoneNeeded(bill) < 700, String(stoneNeeded(bill)))
})

const facts = (o: Partial<SiteFacts> = {}): SiteFacts => ({ biome: 'plains', cold: false, grass: 120, logs: 20, water: 3, animals: 4, buildBlocks: 0, protected: false, food: { animals: { cow: 3 }, seeds: 10, crops: 0, berries: 0, fish: 3, village: 0 }, ...o })

test('site: flatness, the spawn band, protection, water', () => {
  const flat = { heights: Array.from({ length: 25 }, () => Array.from({ length: 25 }, () => 64)), wet: 0 }
  assert.equal(floorLevel(flat), 64)
  assert.deepEqual(flatness(flat), { floor: 64, step: 0, earthwork: 0, wet: 0, unknown: 0 })
  const s = fortressSettings({})
  const ok = fortressSiteVerdict({ site: facts(), flat: flatness(flat), spawnDist: 120 }, s)
  assert.ok(ok.ok, ok.why)
  const hilly = { heights: flat.heights.map((r, z) => r.map((h, x) => h + Math.floor((x + z) / 6))), wet: 0 }
  assert.match(fortressSiteVerdict({ site: facts(), flat: flatness(hilly), spawnDist: 120 }, s).why, /too steep|digging/)
  assert.match(fortressSiteVerdict({ site: facts(), flat: flatness(flat), spawnDist: 30 }, s).why, /too close to spawn/)
  assert.match(fortressSiteVerdict({ site: facts(), flat: flatness(flat), spawnDist: 120, protectedFootprint: true }, s).why, /protected/)
  assert.match(fortressSiteVerdict({ site: facts(), flat: { ...flatness(flat)!, wet: 4 }, spawnDist: 120 }, s).why, /water under it/)
  assert.match(fortressSiteVerdict({ site: facts({ biome: 'snowy_slopes' }), flat: flatness(flat), spawnDist: 120 }, s).why, /bad biome/)
  // beyond spawnMax it may still pass, but scores less
  const far = fortressSiteVerdict({ site: facts(), flat: flatness(flat), spawnDist: 400 }, s)
  assert.ok(far.ok && far.score < ok.score)
  assert.equal(footprint(s).w, 25)
  void START_OVER_DEFAULTS
})

test('scouting: ring targets in the band, nearest first', () => {
  const t = scoutTargets({ x: 0, z: 0 }, { x: 200, z: 0 }, fortressSettings({}))
  assert.equal(t.length, 24)
  for (const p of t) { const d = Math.hypot(p.x, p.z); assert.ok(d >= 85 && d <= 175, String(d)) }
  assert.ok(Math.hypot(t[0]!.x - 200, t[0]!.z) < 40)
})

test('run: scout, settle (bed first), build, done', () => {
  const s = fortressSettings({ maxLooks: 3 })
  const f = { canWalk: true, hasBed: true, hasChestMaterial: true }
  let st: FortressState = { phase: 'scouting', run: '1', startedAt: 0, targets: [{ x: 1, z: 1 }, { x: 2, z: 2 }, { x: 3, z: 3 }, { x: 4, z: 4 }] }
  assert.deepEqual(fortressStep(st, f, s), { do: 'scout', target: { x: 1, z: 1 }, index: 0 })
  assert.equal(fortressStep(st, { ...f, canWalk: false }, s).do, 'wait')
  const site: FortressSite = { x: 1, y: 64, z: 1, facing: 'south', why: '', score: 0 }
  st = applyFortressLook(st, { at: site, verdict: { ok: false, score: 5, why: 'meh' } })
  assert.equal(st.phase, 'scouting')
  st = applyFortressLook(st, { at: { ...site, x: 2 }, verdict: { ok: false, score: 9, why: 'better' } })
  st = applyFortressLook(st, { at: { ...site, x: 3 }, verdict: { ok: false, score: 1, why: 'worse' } })
  const settle = fortressStep(st, f, s)
  assert.equal(settle.do, 'settle')
  assert.equal((settle as { site: FortressSite }).site.x, 2)
  // a passing look settles at once
  const passed = applyFortressLook({ phase: 'scouting', run: '1', startedAt: 0, targets: [] }, { at: site, verdict: { ok: true, score: 3, why: 'good' } })
  assert.equal(passed.phase, 'settling')
  assert.equal(fortressStep(passed, f, s).do, 'bed')
  assert.equal(fortressStep({ ...passed, bed: true }, f, s).do, 'spawn')
  assert.equal(fortressStep({ ...passed, bed: true, spawn: true }, f, s).do, 'chest')
  assert.equal(fortressStep({ ...passed, bed: true, spawn: true, chest: true }, f, s).do, 'build')
  // no bed yet: build (the requirements planner gets one) instead of stalling
  assert.equal(fortressStep(passed, { ...f, hasBed: false }, s).do, 'build')
  // a bed later: down first, then the spawn
  assert.equal(fortressStep({ ...passed, phase: 'building' }, f, s).do, 'bed')
  assert.equal(fortressStep({ ...passed, phase: 'building', bed: true }, f, s).do, 'spawn')
  assert.equal(fortressStep({ ...passed, phase: 'building', bed: true, spawn: true }, { ...f, stages: { walls: 0, house: 0 } }, s).do, 'done')
  assert.equal(fortressStep({ phase: 'scouting', run: '1', startedAt: 0, targets: [] }, f, s).do, 'give_up')
})

test('news: milestones once, progress rate limited', () => {
  const stages = { walls: { left: 0, total: 400 }, lights: { left: 12, total: 12 } }
  const n = fortressNews({ told: [] }, stages, 1000, { tellMinutes: 20 })
  assert.deepEqual(n.milestones, ['walls'])
  assert.match(n.progress!, /97% built/)
  assert.deepEqual(fortressNews({ told: ['walls'], toldAt: 0 }, stages, 60_000, { tellMinutes: 20 }), { milestones: [], progress: null })
})
