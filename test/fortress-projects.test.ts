// The generated fortress (`keep`) as the base of base projects, on a fake flat world: settling a
// fortress run anchors the base, approves its stages, and the survey finds the stages in the
// keep's working order, the gate and the farm plot it draws.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vec3 } from 'vec3'
import { Agent, defineVariant } from '../src/core/index.ts'
import { standardSkills, extendedSkills } from '../src/skills/index.ts'
import { planBase, gateOf } from '../src/skills/projects.ts'
import { settleSite, siteCells, footprintColumns, groundOffsets } from '../src/skills/fortress.ts'
import { FORTRESS_KEY } from '../src/skills/fortressDesign.ts'
import { fakeBot, WORLDS } from './fake-world.ts'
import { attachFakeBot } from './fake-attach.ts'
import type { FortressState } from '../src/skills/fortressPlan.ts'

const SERVER = { host: 'golden.invalid', port: 25565, auth: 'offline' as const, version: '1.21.1' }
const tmp = mkdtempSync(join(tmpdir(), 'golemkit-keep-'))

function keepAgent (facing: 'south' | 'east' | 'north' | 'west') {
  const agent = new Agent(defineVariant({ name: 'keep-test', skills: [...standardSkills(), ...extendedSkills()], brains: [] }), SERVER, {
    username: 'Keeper', owners: ['owner1'], dataDir: join(tmp, facing), canDig: true,
    settings: { projects: { template: 'keep' }, fortress: { farmSize: 9 } }
  })
  const bot = fakeBot({ ...WORLDS[Object.keys(WORLDS)[0]!]!, username: 'Keeper', position: [200.5, 65, 300.5], gameMode: 'survival', health: 20, food: 20, timeOfDay: 1000, players: [], mobs: [] })
  bot.blockAt = (p: Vec3) => {
    const y = Math.floor(p.y)
    const name = y < 64 ? 'dirt' : y === 64 ? 'grass_block' : 'air'
    return { name, position: new Vec3(Math.floor(p.x), y, Math.floor(p.z)), getProperties: () => ({}), boundingBox: y <= 64 ? 'block' : 'empty' }
  }
  attachFakeBot(agent, bot)
  agent.storage.set('home', { x: 0, y: 70, z: 0, dimension: 'overworld' })
  const st: FortressState = { phase: 'settling', run: '1', startedAt: 0, site: { x: 200, y: 64, z: 300, facing, why: 'test', score: 1 } }
  // flat: every column's ground is the yard floor
  st.ground = groundOffsets({ heights: footprintColumns({ width: 21, depth: 21 }, { x: 200, z: 300 }, facing).map(r => r.map(() => 64)), wet: 0 })
  agent.storage.set(FORTRESS_KEY, st)
  return { agent, bot, st }
}

for (const facing of ['south', 'east', 'north', 'west'] as const) {
  test(`keep facing ${facing}: settled, approved, surveyed in its own order`, () => {
    const { agent, bot, st } = keepAgent(facing)
    const notes = settleSite(agent, bot as never, st, 'owner1')
    assert.match(notes.join(' '), /approved/)
    assert.deepEqual(agent.storage.get('home'), { x: 200, y: 65, z: 300, dimension: 'overworld' })
    const p = planBase(agent, bot as never)
    assert.equal(typeof p, 'object', String(p))
    if (typeof p === 'string') return
    const b = p.survey.base
    assert.equal(b.bp.name, 'keep')
    assert.equal(b.facing, facing)
    assert.equal(b.interior?.y, 64)
    // the yard floor is grass already; the walls are all to build
    const by = Object.fromEntries(p.survey.projects.map(x => [x.info.name, x.info]))
    assert.equal(by.floor!.left, 0)
    assert.ok(by.walls!.left > 400)
    assert.equal(by.walls!.left, by.walls!.total)
    // the plot is the one the keep draws
    const plot = p.survey.projects.find(x => x.info.name === 'farm_plot')!
    assert.equal((plot.fit as { size: number }).size, 9)
    // the keep's order: walls, then integrity, lights, lighting, floor, farm, farm_plot, house
    const names = p.survey.projects.map(x => x.info.name)
    assert.ok(names.indexOf('walls') < names.indexOf('lights') && names.indexOf('lights') < names.indexOf('farm') && names.indexOf('farm') < names.indexOf('house'), names.join(','))
    // approved for the owner: the walls are ready, not waiting for an ok
    assert.equal(p.step.kind, 'work')
    assert.equal(p.step.kind === 'work' && p.step.entry.info.name, 'walls')
    // the gate: a door with ground to stand on either side, the inside one in the yard
    const gate = gateOf(b)
    assert.ok(gate)
    assert.equal(gate.door.y, 65)
    // the bed spot the run puts the bed on is inside the house
    const bed = siteCells(agent, st).find(c => c.role === 'bed' && !c.passive)!
    assert.equal(bed.y, 65)
  })
}

test('a night that never ends does not hold the walls back; an ordinary night does', () => {
  for (const frozen of [false, true]) {
    const { agent, bot, st } = keepAgent('south')
    settleSite(agent, bot as never, st, 'owner1')
    ;(bot as { time: { timeOfDay: number, doDaylightCycle?: boolean } }).time.timeOfDay = 18_000
    ;(bot as { time: { timeOfDay: number, doDaylightCycle?: boolean } }).time.doDaylightCycle = !frozen
    const p = planBase(agent, bot as never)
    if (typeof p === 'string') throw new Error(p)
    assert.equal(p.step.kind === 'work' && p.step.entry.info.name === 'walls', frozen, `frozen ${frozen}: ${p.step.kind === 'none' ? p.step.why : p.step.kind}`)
  }
})
