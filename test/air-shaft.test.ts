// The air reflex while a furnace window is open, getAir closing that window, the bunker's flood check and dry footing for crafting/smelting.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { floodsIfDug } from '../src/skills/airPlan.ts'
import { getAir, describePlan, closeWindow } from '../src/adapters/minecraft-java/air.ts'
import { reflexes } from '../src/adapters/minecraft-java/brains/reflexes.ts'
import { inWaterAt } from '../src/skills/navigation.ts'
import { Scope } from '../src/core/reload/scope.ts'

test('bunker: water or ice beside a cell about to be dug floods it', () => {
  assert.equal(floodsIfDug(['dirt', 'stone', 'dirt', 'grass_block']), null)
  assert.match(floodsIfDug(['dirt', 'ice', undefined, 'dirt'])!, /ice/)
  assert.match(floodsIfDug(['water'])!, /water/)
})

test('dry footing: water at the feet or head, or afloat over water', () => {
  assert.equal(inWaterAt({ feet: 'water', head: 'air', below: 'stone', onGround: true }), true)
  assert.equal(inWaterAt({ feet: 'air', head: 'water', below: 'stone', onGround: false }), true)
  assert.equal(inWaterAt({ feet: 'air', head: 'air', below: 'water', onGround: false }), true)
  assert.equal(inWaterAt({ feet: 'air', head: 'air', below: 'stone', onGround: true }), false)
})

test('air: the plan in the debug log names the kind and the target', () => {
  assert.equal(describePlan({ act: 'up', to: { x: 1, y: 64, z: -2 }, cost: 0, why: 'air right above' }), 'up to 1 64 -2: air right above')
  assert.equal(describePlan({ act: 'break', block: { x: 1, y: 64, z: -2 }, name: 'ice', cost: 0, why: 'x' }), 'break ice at 1 64 -2: x')
  assert.match(describePlan({ act: 'swim', to: { x: 3, y: 64, z: 0 }, next: { x: 1, y: 63, z: 0 }, dist: 3, cost: 0, why: 'y' }), /^swim to 3 64 0 via 1 63 0/)
})

/** A bot standing in a flooded shaft: water at the eyes, stone below. */
function wetBot (o: { air: number, window?: boolean, eyesWet?: boolean } = { air: 20 }): any {
  const bot: any = new EventEmitter()
  bot.entity = { id: 1, position: new Vec3(0.5, 1, 0.5), eyeHeight: 1.62, onGround: true, velocity: new Vec3(0, 0, 0), effects: {} }
  bot.health = 20
  bot.food = 20
  bot.game = { gameMode: 'survival' }
  bot.oxygenLevel = o.air
  bot.entities = {}
  bot.players = {}
  bot.inventory = { items: () => [], slots: [] }
  bot.time = { timeOfDay: 6000 }
  bot.closed = 0
  bot.currentWindow = o.window ? { type: 'minecraft:furnace' } : null
  bot.closeWindow = () => { bot.closed++; bot.currentWindow = null }
  bot.clearControlStates = () => {}
  bot.setControlState = () => {}
  bot.look = async () => {}
  bot.pathfinder = { setGoal () {} }
  const wet = o.eyesWet !== false
  bot.blockAt = (p: Vec3) => {
    const y = Math.floor(p.y)
    if (y <= 0) return { name: 'stone', boundingBox: 'block', position: p.floored(), getProperties: () => ({}) }
    if (y <= 3 && wet) return { name: 'water', boundingBox: 'empty', position: p.floored(), getProperties: () => ({ level: 0 }) }
    return { name: 'air', boundingBox: 'empty', position: p.floored(), getProperties: () => ({}) }
  }
  return bot
}

test('air reflex: fires at the threshold while another action holds the body with a furnace window open', async () => {
  const bot = wetBot({ air: 10, window: true })
  const acted: string[] = []
  const agent: any = {
    settings: {},
    canDig: true,
    currentAction: { name: 'light_up', caller: { kind: 'brain', name: 'behaviors' } },
    getAction: (n: string) => (n === 'air' ? { name: 'air' } : undefined),
    act: (n: string) => { acted.push(n); return new Promise(() => {}) },
    log: { info () {}, debug () {}, warn () {} },
    protectedAreas: { isProtected: () => false }
  }
  const brain = reflexes()
  const scope = new Scope('test')
  scope.add((brain as any).session(agent, bot, scope))
  try {
    await new Promise(r => setTimeout(r, 400))
    assert.deepEqual(acted, ['air'])
  } finally {
    scope.dispose()
  }
})

test('air reflex: no air action above the threshold or with the eyes dry', async () => {
  for (const o of [{ air: 11 }, { air: 2, eyesWet: false }]) {
    const bot = wetBot(o)
    const acted: string[] = []
    const agent: any = {
      settings: {}, canDig: true, currentAction: null,
      getAction: (n: string) => (n === 'air' ? { name: 'air' } : undefined),
      act: (n: string) => { acted.push(n); return new Promise(() => {}) },
      log: { info () {}, debug () {}, warn () {} },
      protectedAreas: { isProtected: () => false }
    }
    const scope = new Scope('test')
    scope.add((reflexes() as any).session(agent, bot, scope))
    try {
      await new Promise(r => setTimeout(r, 400))
      assert.deepEqual(acted, [], JSON.stringify(o))
    } finally {
      scope.dispose()
    }
  }
})

test('getAir: closes an open furnace window first', async () => {
  const bot = wetBot({ air: 20, window: true })
  const r = await getAir(bot, new AbortController().signal, { maxMs: 500 })
  assert.equal(bot.closed, 1)
  assert.equal(r.ok, true)
  assert.equal(closeWindow(bot), false)
})
