// Live test of the ice palace on the LOCAL TEST SERVER only (just testserver up): refuses in
// survival, scouts a site, takes the owner's yes, builds a scaled-down palace in creative, then
// reads every planned block back. Operator commands (gamemode, tp, time, fill) are setup, and
// only ever go to the test server over RCON (src/core/scenarios/guard.ts).
//   node scripts/palace-test.ts [scale=0.35] [x=3000] [z=3000]
//   PALACE_KEEP=1 keeps the palace standing afterwards (default: the area is reset)
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { Agent, PRIORITY, defineVariant, type ActionResult } from '../src/core/index.ts'
import { assertTestServer } from '../src/core/scenarios/index.ts'
import { standardSkills, construction, icePalace, palaceDesign, palaceState } from '../src/skills/index.ts'
import { palaceBlueprint } from '../src/skills/icePalacePlan.ts'
import { rotate, placeCells, resolveRoles, roleAccepts, solidCells } from '../src/skills/blueprint.ts'
import { TESTSERVER, rconPassword } from './scenarios/config.ts'
import { Rcon } from './scenarios/rcon.ts'
import { G, fill, resetGround, forceloadArgs } from './scenarios/mc.ts'
import { testServerConfig } from './scenarios/driver.ts'

const [scaleS = '0.35', xs = '3000', zs = '3000'] = process.argv.slice(2)
const SCALE = Number(scaleS)
const C = { x: Number(xs), z: Number(zs) }
const BOT = 'PalaceBot'
const OWNER = 'PalaceOwner'
const t0 = Date.now()
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`)
const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

const server = testServerConfig()
assertTestServer(server, { host: TESTSERVER.host, port: TESTSERVER.port })
const pw = rconPassword()
if (!pw) throw new Error('no test server rcon secret: just testserver up first')
const rcon = new Rcon({ host: TESTSERVER.host, port: TESTSERVER.rconPort, password: pw })
await rcon.connect()
const cmd = async (c: string) => { const a = await rcon.command(c); if (/unknown|incorrect|error/i.test(a)) log(`rcon: ${c.slice(0, 60)} -> ${a.slice(0, 120)}`); return a }

const design = palaceDesign(SCALE)
const half = Math.ceil(design.width / 2) + 12
const area = { x1: C.x - half, y1: G - 8, z1: C.z - half, x2: C.x + half, y2: G + design.height + 4, z2: C.z + half }
log(`palace ${design.width}x${design.depth}x${design.height} at ${C.x} ${C.z}; preparing the ground`)
await cmd('time set 1000')
await cmd(`forceload add ${forceloadArgs(area)}`)
await pause(2000)
for (const c of resetGround(area, 8, design.height + 4)) await cmd(c)

const def = defineVariant({ name: 'palace-test', skills: [...standardSkills(), construction(), icePalace()], brains: [] })
const agent = new Agent(def, server, {
  username: BOT,
  owners: [OWNER],
  canDig: true,
  dataDir: mkdtempSync(join(tmpdir(), 'palace-test-')),
  settings: { palace: { scale: SCALE, biomes: ['plains'], spawn: { x: TESTSERVER.worldSpawn.x, z: TESTSERVER.worldSpawn.z, radius: 300 }, rings: 1, ringStep: 64, playerRadius: 0, reportMinMinutes: 0 }, build: { handDelayMs: 0 } }
})
const ready = new Promise<void>(res => agent.once('session', () => setTimeout(res, 2000)))
void agent.start()
await ready
const act = async (name: string, params: Record<string, unknown>): Promise<ActionResult> => {
  const r = await agent.act(name, params, { caller: { kind: 'system', name: 'palace-test' }, priority: PRIORITY.player }).catch(e => ({ ok: false, message: (e as Error).message }) as ActionResult)
  log(`${r.ok ? 'OK  ' : 'FAIL'} ${name} ${JSON.stringify(params)}: ${r.message.slice(0, 300)}`)
  return r
}
let failures = 0
try {
  await cmd(`gamemode survival ${BOT}`)
  await cmd(`tp ${BOT} ${C.x + 0.5} ${G + 1} ${C.z + half - 4 + 0.5}`)
  await pause(2000)
  const refused = await act('palace_build', { x: C.x, y: G, z: C.z })
  if (refused.ok || !/creative/.test(refused.message)) { failures++; log('expected a refusal in survival') }

  await cmd(`gamemode creative ${BOT}`)
  await pause(1500)
  const scout = await act('palace_scout', { x: C.x, z: C.z, restart: true })
  const st = palaceState(agent)
  if (!scout.ok || st.phase !== 'awaiting') { failures++; throw new Error('no site proposed') }
  const answer = await act('palace_answer', { answer: 'yes' })
  if (!answer.ok) failures++

  // read every planned block back
  const spot = palaceState(agent).site!
  const bp = rotate(palaceBlueprint(design), spot.facing)
  const cells = placeCells(bp, { x: spot.x, y: spot.y - design.groundLayer - 1, z: spot.z })
  const roles = resolveRoles(bp, {})
  let right = 0
  const wrong: string[] = []
  for (const c of solidCells(cells)) {
    const b = agent.bot.blockAt(agent.bot.entity.position.floored().set(c.x, c.y, c.z))
    if (b && roleAccepts(roles[c.role]!, b.name)) right++
    else if (wrong.length < 8) wrong.push(`${c.x} ${c.y} ${c.z} ${c.role} (${b?.name ?? 'unloaded'})`)
  }
  const total = solidCells(cells).length
  log(`read back: ${right}/${total} blocks right${wrong.length ? `; e.g. ${wrong.join(', ')}` : ''}`)
  if (right < total * 0.98) failures++
} finally {
  await agent.stop().catch(() => {})
  if (!process.env.PALACE_KEEP) for (const c of fill(area, 'air')) await cmd(c)
  if (!process.env.PALACE_KEEP) for (const c of resetGround(area, 8, 4)) await cmd(c)
  await cmd(`forceload remove ${forceloadArgs(area)}`)
  rcon.close()
}
log(failures ? `FAILED (${failures})` : 'PASSED')
process.exit(failures ? 1 : 0)
