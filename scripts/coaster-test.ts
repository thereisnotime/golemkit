// Live test of the rollercoaster on the LOCAL TEST SERVER only (just testserver up): a creative
// bot builds the default coaster with the build action like any design, the rails are read back
// (block and shape), then the bot puts a minecart on the stop, gets in, presses the button and
// rides; the cart's position is logged every half second until it stands at the station again.
// Two laps. Operator commands (gamemode, tp, time, fill, give) are setup and only ever go to the
// test server over RCON (src/core/scenarios/guard.ts).
//   node scripts/coaster-test.ts [x=3000] [z=-3000] [facing=south]
//   COASTER_KEEP=1 keeps the coaster standing afterwards (default: the area is reset)
//   COASTER_KNOBS='{"height":18}' builds other knob values (generated with settings.rollercoaster)
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Agent, PRIORITY, defineVariant, type ActionResult } from '../src/core/index.ts'
import { assertTestServer } from '../src/core/scenarios/index.ts'
import { standardSkills, construction, buildJobs } from '../src/skills/index.ts'
import { designCoaster, coasterBlueprint, type TrackCell } from '../src/skills/rollercoasterPlan.ts'
import { rotate, placeCells, resolveRoles, roleAccepts, solidCells, type Facing } from '../src/skills/blueprint.ts'
import { TESTSERVER, rconPassword } from './scenarios/config.ts'
import { Rcon } from './scenarios/rcon.ts'
import { G, fill, resetGround, forceloadArgs } from './scenarios/mc.ts'
import { testServerConfig } from './scenarios/driver.ts'

const [xs = '3000', zs = '-3000', facingArg = 'south'] = process.argv.slice(2)
const C = { x: Number(xs), z: Number(zs) }
const FACING = facingArg as Facing
const KNOBS = JSON.parse(process.env.COASTER_KNOBS || '{}') as Record<string, unknown>
const BOT = 'CoasterBot'
const t0 = Date.now()
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`)
const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

const server = testServerConfig()
assertTestServer(server, { host: TESTSERVER.host, port: TESTSERVER.port })
const pw = rconPassword()
if (!pw) throw new Error('no test server rcon secret: just testserver up first')
const rcon = new Rcon({ host: TESTSERVER.host, port: TESTSERVER.rconPort, password: pw })
await rcon.connect()
const cmd = async (c: string) => { const a = await rcon.command(c); if (/unknown|incorrect|error/i.test(a)) log(`rcon: ${c.slice(0, 60)} -> ${a.slice(0, 120)}`); return a }

const design = designCoaster(KNOBS)
const bp = coasterBlueprint(design)
const origin = { x: C.x, y: G - design.groundLayer, z: C.z }
const turned = rotate(bp, FACING)
const cells = placeCells(turned, origin)
// the track in world cells, in travel order (the local cell of each rail maps to its turned world cell)
const worldOf = new Map(cells.map(c => [c.local, c]))
const localAt = new Map(bp.cells.map((c, i) => [`${c.x},${c.y},${c.z}`, turned.cells[i]!]))
const track = design.track.map((r: TrackCell) => {
  const w = worldOf.get(localAt.get(`${r.x},${r.y},${r.z}`)!)!
  return { x: w.x, y: w.y, z: w.z, kind: r.kind, shape: w.state!.shape! }
})
const stop = track[design.stop]!
const bLocal = localAt.get(`${design.button.x},${design.button.y},${design.button.z}`)!
const button = worldOf.get(bLocal)!
const half = Math.ceil(Math.max(design.width, design.depth) / 2) + 8
const area = { x1: C.x - half, y1: G - 6, z1: C.z - half, x2: C.x + half, y2: G + design.height + 4, z2: C.z + half }
log(`rollercoaster ${design.width}x${design.depth}x${design.height}, ${track.length} rails, facing ${FACING}, at ${C.x} ${C.z}; preparing the ground`)
await cmd('time set 1000')
await cmd('gamerule doDaylightCycle false')
await cmd(`forceload add ${forceloadArgs(area)}`)
await pause(2000)
for (const c of fill(area, 'air')) await cmd(c)
for (const c of resetGround(area, 6, design.height + 4)) await cmd(c)
// carts left by an earlier run (entities load a moment after their chunks: again before building)
const carts = `@e[type=minecart,x=${area.x1},y=${area.y1},z=${area.z1},dx=${area.x2 - area.x1},dy=${area.y2 - area.y1},dz=${area.z2 - area.z1}]`
log(`old carts: ${await cmd(`kill ${carts}`)}`)

const def = defineVariant({ name: 'coaster-test', skills: [...standardSkills(), construction(), buildJobs()], brains: [] })
const agent = new Agent(def, server, {
  username: BOT,
  owners: ['CoasterOwner'],
  canDig: true,
  dataDir: mkdtempSync(join(tmpdir(), 'coaster-test-')),
  // a build job in sections, as a group builds it unit by unit (restocked from the creative menu per section)
  settings: { build: { handDelayMs: 0, jobMinBlocks: 100, sectionBlocks: Number(process.env.COASTER_SECTION ?? 150) }, rollercoaster: KNOBS }
})
const ready = new Promise<void>(res => agent.once('session', () => setTimeout(res, 2000)))
void agent.start()
await ready
const bot = agent.bot
const riding = () => !!(bot as unknown as { vehicle?: unknown }).vehicle
const act = async (name: string, params: Record<string, unknown>): Promise<ActionResult> => {
  const r = await agent.act(name, params, { caller: { kind: 'system', name: 'coaster-test' }, priority: PRIORITY.player }).catch(e => ({ ok: false, message: (e as Error).message }) as ActionResult)
  log(`${r.ok ? 'OK  ' : 'FAIL'} ${name} ${JSON.stringify(params)}: ${r.message.slice(0, 400)}`)
  return r
}
const blockAt = (p: { x: number, y: number, z: number }) => bot.blockAt(bot.entity.position.floored().set(p.x, p.y, p.z))
const props = (p: { x: number, y: number, z: number }) => (blockAt(p)?.getProperties() ?? {}) as Record<string, unknown>

let failures = 0
try {
  await cmd(`gamemode creative ${BOT}`)
  await cmd(`tp ${BOT} ${C.x + 0.5} ${G + 1} ${C.z + half - 3 + 0.5}`)
  await pause(2000)
  log(`old carts: ${await cmd(`kill ${carts}`)}`)
  const tb = Date.now()
  const built = await act('build', { template: 'rollercoaster', x: C.x, y: origin.y, z: C.z, facing: FACING, path: false })
  log(`build took ${((Date.now() - tb) / 1000).toFixed(0)} s; inventory: ${bot.inventory.items().map(i => `${i.count} ${i.name}`).join(', ') || 'empty'}`)
  if (!built.ok) failures++

  // read back every block, and every rail's shape and power
  const roles = resolveRoles(turned, {})
  let right = 0
  const wrong: string[] = []
  for (const c of solidCells(cells)) {
    const b = blockAt(c)
    if (b && roleAccepts(roles[c.role]!, b.name)) right++
    else if (wrong.length < 10) wrong.push(`${c.x} ${c.y} ${c.z} ${c.role} (${b?.name ?? 'unloaded'})`)
  }
  const total = solidCells(cells).length
  log(`read back: ${right}/${total} blocks right${wrong.length ? `; e.g. ${wrong.join(', ')}` : ''}`)
  if (right < total) failures++
  const shapes: string[] = []
  let unpowered = 0
  let poweredBrakes = 0
  for (const [i, r] of track.entries()) {
    const p = props(r)
    if (p.shape !== r.shape) shapes.push(`${i} ${r.x} ${r.y} ${r.z}: ${String(p.shape)} not ${r.shape}`)
    if (r.kind === 'booster' && p.powered !== true) unpowered++
    if (r.kind === 'brake' && p.powered === true) poweredBrakes++
  }
  log(`rails: ${track.length - shapes.length}/${track.length} shapes as drawn${shapes.length ? `; wrong: ${shapes.slice(0, 8).join('; ')}` : ''}; boosters unpowered ${unpowered}, brakes powered ${poweredBrakes}`)
  if (shapes.length || unpowered || poweredBrakes) failures++

  // the ride: a minecart on the stop, get in, press the button
  await cmd(`give ${BOT} minecart 1`)
  await bot.waitForTicks(10)
  // stand on the platform beside the stop
  const board = worldOf.get(localAt.get(`${design.boarding.x},${design.boarding.y},${design.boarding.z}`)!)!
  await cmd(`tp ${BOT} ${board.x + 0.5} ${board.y} ${board.z + 0.5}`)
  await bot.waitForTicks(20)
  const cart = bot.inventory.items().find(i => i.name === 'minecart')
  if (!cart) throw new Error('no minecart in the inventory')
  await bot.equip(cart, 'hand')
  await bot.activateBlock(blockAt(stop)!)
  await bot.waitForTicks(10)
  const minecart = Object.values(bot.entities).filter(e => e.name === 'minecart').sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0]
  if (!minecart) throw new Error('no minecart on the stop')
  log(`minecart at ${minecart.position.x.toFixed(2)} ${minecart.position.y.toFixed(2)} ${minecart.position.z.toFixed(2)} (stop ${stop.x} ${stop.y} ${stop.z})`)
  bot.mount(minecart)
  await pause(1500) // no physics ticks while riding: wait by the clock
  if (!riding()) throw new Error('could not get into the minecart')
  log('in the minecart')

  const nearest = (p: { x: number, y: number, z: number }) => {
    let best = -1
    let bd = Infinity
    for (const [i, r] of track.entries()) {
      const d = Math.hypot(r.x + 0.5 - p.x, (r.y - p.y) * 1.5, r.z + 0.5 - p.z)
      if (d < bd) { bd = d; best = i }
    }
    return { i: best, d: bd }
  }
  const lap = async (n: number): Promise<boolean> => {
    const pressAt = Date.now()
    // activateBlock waits for its look to go out on a physics tick, and there are none while
    // riding: look first with force, so its own look is no change and returns at once
    await bot.lookAt(bot.entity.position.floored().set(button.x, button.y, button.z).offset(0.5, 0.5, 0.5), true)
    await bot.activateBlock(blockAt(button)!)
    const visited = new Set<number>()
    let still = 0
    let last = minecart.position.clone()
    let lastAt = Date.now()
    let maxGap = 0
    let prev = nearest(minecart.position).i
    let progress = 0 // rails passed in travel order (a step back counts against it)
    let maxJump = 0
    let lastPrint = 0
    for (let k = 0; k < 1200; k++) {
      await pause(100)
      const p = minecart.position
      const now = Date.now()
      const moved = p.distanceTo(last)
      const speed = moved / ((now - lastAt) / 1000)
      last = p.clone()
      lastAt = now
      const { i, d } = nearest(p)
      visited.add(i)
      maxGap = Math.max(maxGap, d)
      const step = (i - prev + track.length) % track.length
      const ahead = step <= track.length / 2 ? step : step - track.length
      progress += ahead
      maxJump = Math.max(maxJump, Math.abs(ahead))
      prev = i
      if (now - lastPrint >= 500) {
        lastPrint = now
        console.log(`lap ${n} t=${((now - pressAt) / 1000).toFixed(1)}s cart ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)} rail ${i} (${track[i]!.kind}, ${d.toFixed(2)} off) ${speed.toFixed(1)} b/s${riding() ? '' : ' NOT RIDING'}`)
      }
      if (moved < 0.005) still++
      else still = 0
      if (still >= 20 && k > 30) {
        const atStation = track[i]!.kind === 'brake'
        const secs = ((now - pressAt) / 1000 - 2).toFixed(1)
        log(`lap ${n}: stopped at rail ${i} (${track[i]!.kind}) about ${secs} s after the press, ${progress} rails forward (${track.length} a lap), ${visited.size}/${track.length} rails seen, most rails between samples ${maxJump}, furthest off the track ${maxGap.toFixed(2)}`)
        return atStation && progress >= track.length - 2 && progress <= track.length + 2 && visited.size >= track.length * 0.9 && maxGap < 1.5
      }
    }
    log(`lap ${n}: still moving after 120 s`)
    return false
  }
  for (const n of [1, 2]) if (!await lap(n)) failures++
  bot.dismount()
} catch (e) {
  failures++
  log(`error: ${(e as Error).message}`)
} finally {
  await agent.stop().catch(() => {})
  if (!process.env.COASTER_KEEP) await cmd(`kill ${carts}`)
  if (!process.env.COASTER_KEEP) for (const c of fill(area, 'air')) await cmd(c)
  if (!process.env.COASTER_KEEP) for (const c of resetGround(area, 6, 4)) await cmd(c)
  await cmd(`forceload remove ${forceloadArgs(area)}`)
  rcon.close()
}
log(failures ? `FAILED (${failures})` : 'PASSED')
process.exit(failures ? 1 : 0)
