// The generated fortress (`keep`) as the base of base projects, on a fake flat world: settling a
// fortress run anchors the base, approves its stages, and the survey finds the stages in the
// keep's working order, the gate and the farm plot it draws.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vec3 } from 'vec3'
import { Agent, defineVariant, Scope } from '../src/core/index.ts'
import { standardSkills, extendedSkills } from '../src/skills/index.ts'
import { planBase, gateOf, baseShell, baseProjects } from '../src/skills/projects.ts'
import { settleSite, siteCells, footprintColumns, groundOffsets, decideGate } from '../src/skills/fortress.ts'
import { knownGate } from '../src/skills/gate.ts'
import { ownBlocks } from '../src/skills/construction.ts'
import { sideOf } from '../src/skills/gatePlan.ts'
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

test('iron gate on Hard: decided from the difficulty, the wooden stand-in left for gate_upgrade, the gate remembered', () => {
  for (const difficulty of ['peaceful', 'easy', 'normal', 'hard'] as const) {
    const { agent, bot, st } = keepAgent('south')
    ;(bot as { game: Record<string, unknown> }).game = { ...(bot as { game?: Record<string, unknown> }).game, difficulty }
    const decided = decideGate(agent, bot as never, st)
    assert.equal(decided.gate, difficulty === 'hard' ? 'iron' : 'wood', difficulty)
    assert.equal(decided.difficulty, difficulty)
    agent.storage.set(FORTRESS_KEY, decided)
    settleSite(agent, bot as never, decided, 'owner1')
    const door = siteCells(agent, decided).find(c => c.role === 'door' && !c.passive)!
    // the walls stage put the wooden door in: its own block, so gate_upgrade may swap it
    const own = ownBlocks(agent); own.add(door); own.save()
    // the walls stand, a wooden door in the gate
    const walls = new Set(siteCells(agent, decided).filter(c => ['foundation', 'wall', 'lever_wall', 'lip'].includes(c.role)).map(c => `${c.x},${c.y},${c.z}`))
    const base = bot.blockAt
    bot.blockAt = (p: Vec3) => {
      const key = `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`
      if (key === `${door.x},${door.y},${door.z}`) return { name: 'oak_door', position: p, getProperties: () => ({ open: false }), boundingBox: 'block' }
      if (walls.has(key)) return { name: 'cobblestone', position: p, getProperties: () => ({}), boundingBox: 'block' }
      return base(p)
    }
    const p = planBase(agent, bot as never)
    if (typeof p === 'string') throw new Error(p)
    const by = Object.fromEntries(p.survey.projects.map(x => [x.info.name, x.info]))
    assert.equal(by.walls!.left, 0, difficulty)
    if (difficulty === 'hard') {
      // the door to swap and the two levers; approved with the rest, its door role strict
      assert.equal(by.gate_upgrade!.left, 3)
      const up = p.survey.projects.find(x => x.info.name === 'gate_upgrade')!
      assert.equal(up.roles!.door!.item, 'iron_door')
      assert.ok(p.queue.find(e => e.info.name === 'gate_upgrade')!.status !== 'needs_ok')
    } else assert.equal(by.gate_upgrade, undefined)
    // the gate go_home walks through: the door, the yard side inside the box
    const g = knownGate(agent)!
    assert.deepEqual(g.door, { x: door.x, y: door.y, z: door.z })
    assert.equal(sideOf(g.inside, g.box), 'inside')
    assert.equal(sideOf(g.outside, g.box), 'outside')
  }
})

test('the shell: once the gate is known, the pathfinder may not break or place in the wall, lip, gate or levers', () => {
  const { agent, bot, st } = keepAgent('south')
  const iron = { ...st, gate: 'iron' as const }
  agent.storage.set(FORTRESS_KEY, iron)
  settleSite(agent, bot as never, iron, 'owner1')
  const cells = siteCells(agent, iron)
  const door = cells.find(c => c.role === 'door' && !c.passive)!
  const levers = cells.filter(c => c.role === 'lever')
  const wall = cells.find(c => c.role === 'wall')!
  const lip = cells.find(c => c.role === 'lip')!
  const floor = cells.find(c => c.role === 'floor')!
  const movements = { exclusionAreasBreak: [] as ((b: { position: unknown }) => number)[], exclusionAreasPlace: [] as ((b: { position: unknown }) => number)[] }
  ;(bot as { pathfinder?: unknown }).pathfinder = { movements, setGoal () {} }
  const scope = new Scope('test')
  const off = baseProjects().setup!(agent, bot as never, scope) as () => void
  const brk = (p: { x: number, y: number, z: number }) => movements.exclusionAreasBreak.reduce((n, f) => n + f({ position: p }), 0)
  const plc = (p: { x: number, y: number, z: number }) => movements.exclusionAreasPlace.reduce((n, f) => n + f({ position: p }), 0)
  // no gate known yet: the walls only cost a lot, as before
  assert.equal(knownGate(agent), null)
  assert.equal(brk(wall), 40)
  // the survey remembers the gate: from then on the shell is forbidden
  const p = planBase(agent, bot as never)
  if (typeof p === 'string') throw new Error(p)
  assert.ok(knownGate(agent))
  const sh = baseShell(agent)
  for (const c of [door, wall, lip, ...levers]) assert.ok(sh.block.has(`${c.x},${c.y},${c.z}`), `${c.role} at ${c.x} ${c.y} ${c.z}`)
  assert.ok(!sh.block.has(`${floor.x},${floor.y},${floor.z}`))
  const g = knownGate(agent)!
  assert.ok(sh.place.has(`${g.outside.x},${g.outside.y},${g.outside.z}`))
  // the pathfinder's own cache of the shell is 30 s: a fresh setup reads it now
  off(); scope.dispose()
  movements.exclusionAreasBreak.length = 0; movements.exclusionAreasPlace.length = 0
  const scope2 = new Scope('test2')
  const off2 = baseProjects().setup!(agent, bot as never, scope2) as () => void
  assert.equal(brk(wall), Infinity)
  assert.equal(brk(levers[0]!), Infinity)
  assert.equal(plc(g.outside), Infinity)
  assert.equal(brk(floor), 40, 'the yard floor still only costs')
  off2(); scope2.dispose()
})
