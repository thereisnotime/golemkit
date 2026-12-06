// The guarded steer helper (src/skills/steer.ts) and its lint rule (src/core/lint.ts
// steerLintSource): every executor that holds movement keys goes through drive(), which runs the
// step guard each tick (production Pax walked through a lava stream fighting a zombie, 06 Dec 2026).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { drive, halt, guardDenied, wants } from '../src/skills/steer.ts'
import { safeStep } from '../src/skills/fight.ts'
import { steerLintSource } from '../src/core/lint.ts'
import { steerLintTree } from '../scripts/steer-lint.ts'

const SOLID = new Set(['stone', 'cobblestone'])

/** A Mineflayer-shaped bot on flat stone (ground y 63) facing -z (yaw 0), with `blocks` overriding cells. */
function fakeBot (blocks: Record<string, string> = {}): any {
  const bot: any = new EventEmitter()
  bot.controlState = { forward: false, back: false, left: false, right: false, sprint: false, jump: false, sneak: false }
  bot.setControlState = (k: string, v: boolean) => { bot.controlState[k] = v }
  bot.entity = { position: new Vec3(0.5, 64, 0.5), velocity: new Vec3(0, 0, 0), yaw: 0, onGround: true, effects: {} }
  bot.health = 20
  bot.inventory = { slots: [] }
  bot.registry = { effectsByName: {} }
  bot.blockAt = (p: Vec3) => {
    if (p.y < -64) return null
    const n = blocks[`${p.x},${p.y},${p.z}`] ?? (p.y <= 63 ? 'stone' : 'air')
    return { name: n, boundingBox: SOLID.has(n) ? 'block' : 'empty', position: p }
  }
  return bot
}

test('safe ground: drive presses what was asked, halt lets go of everything', () => {
  const bot = fakeBot()
  drive(bot, { forward: true, sprint: true })
  assert.equal(bot.controlState.forward, true)
  assert.equal(bot.controlState.sprint, true)
  assert.equal(guardDenied(bot), null)
  drive(bot, { jump: true })
  assert.equal(bot.controlState.forward, true, 'only the keys named change')
  assert.equal(bot.controlState.jump, true)
  halt(bot)
  assert.deepEqual(Object.values(bot.controlState).filter(Boolean), [])
  assert.equal(wants(bot, 'forward'), false)
})

test('lava ahead: forward is not pressed (no way round within 90 degrees: a lava wall)', () => {
  // facing -z: lava along z = -1 for x -1..1
  const bot = fakeBot({ '-1,64,-1': 'lava', '0,64,-1': 'lava', '1,64,-1': 'lava', '-1,64,0': 'lava', '1,64,0': 'lava' })
  drive(bot, { forward: true, sprint: true })
  assert.equal(bot.controlState.forward, false)
  assert.equal(bot.controlState.sprint, false)
  assert.match(guardDenied(bot)!, /lava.*stopped/)
  assert.equal(wants(bot, 'forward'), true, 'the ask is kept: it comes back once the way is safe')
})

test('lava straight ahead with room beside: turned aside by the strafe keys, the head not turned', () => {
  const bot = fakeBot({ '0,64,-2': 'lava' })
  drive(bot, { forward: true })
  assert.equal(bot.entity.yaw, 0)
  assert.ok(bot.controlState.left || bot.controlState.right, 'a side step')
  assert.match(guardDenied(bot)!, /turned aside/)
})

test('redirect off: stopped instead', () => {
  const bot = fakeBot({ '0,64,-2': 'lava' })
  drive(bot, { forward: true }, { redirect: false })
  assert.equal(bot.controlState.forward, false)
  assert.equal(bot.controlState.left || bot.controlState.right, false)
})

test('the guard runs every physics tick: lava that appears stops the bot, and the keys come back after', () => {
  const blocks: Record<string, string> = {}
  const bot = fakeBot(blocks)
  drive(bot, { back: true }, { redirect: false })
  assert.equal(bot.controlState.back, true)
  blocks['0,64,1'] = 'lava' // behind it (yaw 0 faces -z, back is +z)
  bot.emit('physicsTick')
  assert.equal(bot.controlState.back, false)
  delete blocks['0,64,1']
  bot.emit('physicsTick')
  assert.equal(bot.controlState.back, true)
  halt(bot)
})

test('someone else changing a key (the pathfinder) ends the guarded steer: it never presses it again', () => {
  const bot = fakeBot()
  drive(bot, { forward: true })
  bot.controlState.forward = false // the pathfinder let go
  bot.emit('physicsTick')
  assert.equal(bot.controlState.forward, false)
  assert.equal(wants(bot, 'forward'), false)
})

test('unguarded (localMove: planned around hazards): pressed as asked', () => {
  const bot = fakeBot({ '0,64,-1': 'lava' })
  drive(bot, { forward: true }, { unguarded: 'test' })
  assert.equal(bot.controlState.forward, true)
  halt(bot)
})

test('in lava already: moving out is allowed', () => {
  const bot = fakeBot({ '0,64,0': 'lava', '0,64,-1': 'lava' })
  drive(bot, { forward: true })
  assert.equal(bot.controlState.forward, true)
  halt(bot)
})

test('fight safeStep: plain ground yes; lava beside, a drop onto lava, water, a wall, a 2 block drop no', () => {
  assert.equal(safeStep(fakeBot(), 'forward'), true)
  assert.equal(safeStep(fakeBot(), 'back', 2), true)
  assert.equal(safeStep(fakeBot({ '1,64,-2': 'lava' }), 'forward'), false, 'flowing lava beside the step')
  assert.equal(safeStep(fakeBot({ '0,63,-1': 'air', '0,62,-1': 'lava' }), 'forward'), false)
  assert.equal(safeStep(fakeBot({ '0,64,-1': 'water' }), 'forward'), false)
  assert.equal(safeStep(fakeBot({ '0,64,-1': 'stone', '0,65,-1': 'stone' }), 'forward'), false)
  assert.equal(safeStep(fakeBot({ '0,64,-1': 'stone' }), 'forward'), true, 'a step up')
  assert.equal(safeStep(fakeBot({ '0,63,-1': 'air', '0,62,-1': 'air' }), 'forward'), false)
  assert.equal(safeStep(fakeBot({ '0,63,-1': 'air' }), 'forward'), true, 'a 1 block drop')
})

test('steer lint: direct setControlState / clearControlStates fail outside steer.ts', () => {
  assert.equal(steerLintSource('src/skills/x.ts', "bot.setControlState('forward', true)").length, 1)
  assert.equal(steerLintSource('src/skills/x.ts', 'bot.clearControlStates()').length, 1)
  assert.equal(steerLintSource('src/skills/x.ts', "drive(bot, { forward: true })").length, 0)
  assert.equal(steerLintSource('src/skills/x.ts', "bot.setControlState('sneak', true) // steer-ok: test").length, 0)
  assert.equal(steerLintSource('src/skills/x.ts', '// bot.setControlState in a comment').length, 0)
  assert.equal(steerLintSource('src/skills/steer.ts', "bot.setControlState('forward', true)").length, 0)
  assert.deepEqual(steerLintTree(), [], 'the tree is clean')
})
