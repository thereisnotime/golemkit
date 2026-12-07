// Can a dug shelter be sealed here (src/skills/sealPlan.ts): the snowy ground cases from production
// Pax's deaths on snowy slopes (6 Dec 2026), and the planner never digging in where nothing seals.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sealRead, dropOf, digSeconds, sealSpotOffsets, type SealCell, type SealKit } from '../src/skills/sealPlan.ts'
import { safetyPlan, type SafetySituation } from '../src/skills/safetyPlan.ts'

const col = (...names: string[]): SealCell[] => names.map(n => {
  const [name, layers] = n.split(':') as [string, string | undefined]
  return { name, solid: !/^(air|cave_air|snow|powder_snow|water|lava|short_grass)$/.test(name), ...(layers ? { layers: Number(layers) } : {}) }
})
const empty: SealKit = { blocks: 0, snowballs: 0, tools: [] }
const shovel: SealKit = { blocks: 0, snowballs: 0, tools: ['wooden_shovel'] }
const dirt3: SealKit = { blocks: 3, snowballs: 0, tools: [] }
const plains = (layers: number) => col(`snow:${layers}`, 'grass_block', 'dirt', 'dirt', 'dirt', 'stone')

test('a snow layer (1 or 8) at the feet over dirt: cleared first, not counted, the dirt seals', () => {
  for (const layers of [1, 8]) {
    const r = sealRead(plains(layers), empty)
    assert.equal(r.ok, true, r.why)
    assert.equal(r.clear, 1)
    assert.equal(r.depth, 3)
    assert.equal(r.source, 'floor')
    assert.equal(r.lid, 'dirt')
  }
})

test('thick snow: loose layers under the feet layer are cleared too, never depth', () => {
  const r = sealRead(col('snow:8', 'snow:8', 'grass_block', 'dirt', 'dirt', 'dirt'), empty)
  assert.equal(r.ok, true, r.why)
  assert.equal(r.clear, 2)
  assert.equal(r.depth, 3)
})

test('snow blocks over stone, bare hands: nothing seals, and the reason says why', () => {
  const r = sealRead(col('air', 'snow_block', 'snow_block', 'snow_block', 'stone', 'stone'), empty)
  assert.equal(r.ok, false)
  assert.equal(r.source, 'none')
  assert.match(r.why, /won't give me one/)
  assert.match(r.why, /shovel/)
})

test('snow blocks with a shovel: snowballs crafted into a snow block lid', () => {
  const r = sealRead(col('air', 'snow_block', 'snow_block', 'snow_block', 'stone', 'stone'), shovel)
  assert.equal(r.ok, true, r.why)
  assert.equal(r.source, 'snowballs')
  assert.equal(r.lid, 'snow_block')
  assert.equal(r.snowballs, 4)
})

test('snow blocks with carried dirt: the carried block seals', () => {
  const r = sealRead(col('air', 'snow_block', 'snow_block', 'snow_block', 'stone', 'stone'), dirt3)
  assert.equal(r.ok, true)
  assert.equal(r.source, 'carried')
})

test('snow blocks with 4 snowballs carried: enough for a lid by hand', () => {
  const r = sealRead(col('air', 'snow_block', 'snow_block', 'snow_block', 'stone', 'stone'), { ...empty, snowballs: 4 })
  assert.equal(r.source, 'snowballs')
})

test('a snow block over dirt by hand: the dirt below gives the lid', () => {
  const r = sealRead(col('air', 'snow_block', 'dirt', 'dirt', 'stone', 'stone'), empty)
  assert.equal(r.ok, true)
  assert.equal(r.lid, 'dirt')
})

test('powder snow under the surface: no spot, whatever it carries', () => {
  for (const kit of [empty, shovel, dirt3]) {
    for (const c of [col('air', 'snow_block', 'powder_snow', 'powder_snow', 'dirt', 'dirt'), col('snow:1', 'powder_snow', 'dirt', 'dirt', 'dirt'), col('air', 'snow_block', 'dirt', 'powder_snow', 'dirt', 'dirt')]) {
      const r = sealRead(c, kit)
      assert.equal(r.ok, false, `${c.map(x => x.name)}`)
      assert.match(r.why, /powder snow/)
    }
  }
  assert.match(sealRead(col('powder_snow', 'dirt', 'dirt', 'dirt', 'dirt'), dirt3).why, /standing in powder snow/)
})

test('ice and packed ice drop nothing; with carried blocks it can dig in', () => {
  for (const ice of ['ice', 'packed_ice', 'blue_ice']) {
    const c = col('air', ice, ice, ice, 'stone', 'stone')
    assert.equal(sealRead(c, { ...empty, tools: ['iron_pickaxe', 'iron_shovel'] }).ok, false)
    assert.match(sealRead(c, empty).why, /ice drops nothing/)
    assert.equal(sealRead(c, dirt3).ok, true)
  }
})

test('stone needs a pickaxe to drop cobblestone; a hollow under the floor stops the shaft', () => {
  assert.equal(sealRead(col('air', 'stone', 'stone', 'stone', 'stone'), empty).ok, false)
  assert.equal(sealRead(col('air', 'stone', 'stone', 'stone', 'stone'), { ...empty, tools: ['wooden_pickaxe'] }).lid, 'cobblestone')
  const thin = sealRead(col('air', 'dirt', 'air', 'stone', 'stone'), dirt3)
  assert.equal(thin.ok, false)
  assert.match(thin.why, /too thin/)
})

test('drops and dig times', () => {
  assert.equal(dropOf({ name: 'snow_block' }, []), null)
  assert.deepEqual(dropOf({ name: 'snow_block' }, ['stone_shovel']), { item: 'snowball', count: 4 })
  assert.deepEqual(dropOf({ name: 'snow', layers: 3 }, ['stone_shovel']), { item: 'snowball', count: 3 })
  assert.equal(dropOf({ name: 'snow' }, []), null)
  assert.deepEqual(dropOf({ name: 'grass_block' }, []), { item: 'dirt', count: 1 })
  assert.equal(dropOf({ name: 'sand' }, []), null) // it would fall on its head
  assert.ok(digSeconds({ name: 'stone' }, []) > 5 * digSeconds({ name: 'stone' }, ['wooden_pickaxe']))
  assert.ok(digSeconds({ name: 'snow_block' }, ['wooden_shovel']) < digSeconds({ name: 'snow_block' }, []))
})

test('spot offsets go nearest first', () => {
  const o = sealSpotOffsets(4)
  const d = o.map(([x, z]) => Math.hypot(x, z))
  assert.deepEqual(d, [...d].sort((a, b) => a - b))
  assert.ok(!o.some(([x, z]) => x === 0 && z === 0))
})

// ---------------------------------------------------------------- the planner on snowy ground

const sit = (o: Partial<SafetySituation> = {}): SafetySituation => ({
  health: 20, food: 20, defence: { points: 0, toughness: 0 }, weapon: { name: null, damage: 1, cooldownMs: 250 }, hasFood: false, blocks: 0,
  night: true, toDawnS: 400, home: null, threats: [{ name: 'zombie', dist: 14 }, { name: 'zombie', dist: 18 }], canDig: true, canPlace: true, ...o
})

test('never digs in where nothing seals (the seal source is none) and no ground near does', () => {
  const columns = [
    col('air', 'snow_block', 'snow_block', 'snow_block', 'stone', 'stone'),
    col('air', 'snow_block', 'powder_snow', 'powder_snow', 'dirt', 'dirt'),
    col('air', 'packed_ice', 'packed_ice', 'packed_ice', 'stone', 'stone')
  ]
  for (const c of columns) {
    for (const health of [6, 12, 20]) {
      for (const dist of [3, 8, 16]) {
        const r = sealRead(c, empty)
        const d = safetyPlan(sit({ health, diggable: r.ok, digS: r.ok ? r.digS : undefined, digSpot: null, threats: [{ name: 'zombie', dist }] }), undefined)
        const sh = d.scores.find(x => x.option === 'shelter')
        assert.notEqual(sh?.params.method, 'dig', `${c.map(x => x.name)} health ${health} dist ${dist}: ${sh?.why}`)
      }
    }
  }
})

test('nothing seals here but ground 5 blocks off does: digs there, the walk named', () => {
  const d = safetyPlan(sit({ diggable: false, digSpot: 5 }), undefined)
  const sh = d.scores.find(x => x.option === 'shelter')
  assert.equal(sh?.params.method, 'dig')
  assert.equal(sh?.params.spot, true)
  assert.match(sh?.why ?? '', /walk 5 to ground it can seal/)
})

test('a slow shaft costs more than a quick one', () => {
  const quick = safetyPlan(sit({ diggable: true, digS: 2 }), undefined).scores.find(x => x.option === 'shelter')!
  const slow = safetyPlan(sit({ diggable: true, digS: 20 }), undefined).scores.find(x => x.option === 'shelter')!
  assert.ok(slow.loss > quick.loss)
})

test('pitBreach: a sealed pit dug into is open (live 2026-12-07: Pax waited "sealed" while a zombie walked in)', async () => {
  const { pitBreach, PIT_WALLS } = await import('../src/skills/sealPlan.ts')
  assert.equal(PIT_WALLS.length, 9, 'four sides at the feet, four at the head, the lid')
  assert.equal(pitBreach(PIT_WALLS.map(() => true)), null)
  const side = PIT_WALLS.map((w, i) => !(w.dy === 1 && i === 4))
  assert.match(pitBreach(side)!.why, /a wall at my head is open/)
  const lid = PIT_WALLS.map(w => w.dy !== 2)
  assert.deepEqual(pitBreach(lid)!.open, [8])
  assert.match(pitBreach(PIT_WALLS.map(w => w.dy === 1))!.why, /wall at my feet and the lid are open/)
})
