// Live test of group builds on the LOCAL TEST SERVER only (just testserver up): two instance bots
// of one group (copies of their instance dirs, a board in a temp dir) build a scaled-down Brasilia
// cathedral together from the owner's chat order; halfway one bot is killed and the other must
// take its unit over after the lease runs out and finish the job; then every planned block is
// read back. Operator commands (op, gamemode, tp, fill) are setup and only ever go to the test
// server over RCON (src/core/scenarios/guard.ts).
//   node scripts/group-build-test.ts <instance-a> <instance-b> [scale=0.6] [x=400] [z=0]
//   GROUP_KEEP=1 keeps the cathedral standing afterwards (default: the area is reset)
//   GROUP_KILL_PCT=35 kills the second bot at that percent (0: no kill)
import { join, resolve, basename } from 'node:path'
import { mkdtempSync, cpSync, rmSync, readFileSync, writeFileSync, existsSync, openSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawn, type ChildProcess } from 'node:child_process'
import { Agent, defineVariant } from '../src/core/index.ts'
import { assertTestServer } from '../src/core/scenarios/index.ts'
import { standardSkills } from '../src/skills/index.ts'
import { normalizeBoard, groupProgress, type Board } from '../src/core/group/boardPlan.ts'
import { rotate, placeCells, resolveRoles, roleAccepts, solidCells } from '../src/skills/blueprint.ts'
import { brasiliaBlueprint, designBrasilia, brasiliaOptions } from '../src/skills/brasiliaCathedralPlan.ts'
import { TESTSERVER, rconPassword, platformOf } from './scenarios/config.ts'
import { Rcon } from './scenarios/rcon.ts'
import { G, fill, resetGround, forceloadArgs } from './scenarios/mc.ts'
import { testServerConfig } from './scenarios/driver.ts'

const ROOT = resolve(import.meta.dirname, '..')
const [aDir, bDir, scaleS = '0.6', xs = '400', zs = '0'] = process.argv.slice(2)
if (!aDir || !bDir) throw new Error('usage: group-build-test.ts <instance-a> <instance-b> [scale] [x] [z]')
const SCALE = Number(scaleS)
const C = { x: Number(xs), z: Number(zs) }
const OWNER = 'GroupOwner'
const GROUP = 'testgroup'
const KILL_PCT = Number(process.env.GROUP_KILL_PCT ?? 35)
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

const design = designBrasilia(brasiliaOptions({ scale: SCALE, pool: false }))
const half = Math.ceil(Math.max(design.width, design.depth) / 2) + 10
const area = { x1: C.x - half, y1: G - 10, z1: C.z - half, x2: C.x + half, y2: G + design.height + 4, z2: C.z + half }
log(`cathedral ${design.width}x${design.depth}x${design.height} at ${C.x} ${C.z}; preparing the ground`)
await cmd('time set 1000')
await cmd('gamerule doDaylightCycle false')
await cmd(`forceload add ${forceloadArgs(area)}`)
await pause(2000)
for (const c of fill(area, 'air')) await cmd(c)
for (const c of resetGround(area, 10, design.height + 4)) await cmd(c)

// copies of the instances (not git repos, so no hot reload pulls), a private board, faster hands
const work = mkdtempSync(join(tmpdir(), 'group-build-test-'))
const groupsDir = join(work, 'groups')
const boardFile = join(groupsDir, GROUP, 'board.json')
const copy = (dir: string) => {
  const to = join(work, basename(resolve(dir)))
  cpSync(resolve(dir), to, { recursive: true, filter: s => !/\/(\.git|data|\.golem|node_modules)(\/|$)/.test(s) })
  const y = join(to, 'golem.yaml')
  writeFileSync(y, readFileSync(y, 'utf8').replace(/handDelayMs: \d+/, 'handDelayMs: 40').replace(/reload: \{ git: true/, 'reload: { git: false'))
  return to
}
const dirs = [copy(aDir), copy(bDir)]
const names = dirs.map(d => /^username:\s*(\S+)/m.exec(readFileSync(join(d, 'golem.yaml'), 'utf8'))![1]!)
const procs = new Map<string, ChildProcess>()
const startBot = (dir: string, name: string) => {
  const out = openSync(join(work, `${name}.log`), 'a')
  const p = spawn(process.execPath, ['src/cli.ts', 'run', dir], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, MC_HOST: 'localhost', MC_PORT: String(TESTSERVER.port), MC_AUTH: 'offline', MC_VERSION: TESTSERVER.version, MC_PLATFORM: String(platformOf(TESTSERVER.type)), MC_OWNER: OWNER, MC_GROUP: GROUP, GOLEMKIT_GROUPS_DIR: groupsDir }
  })
  procs.set(name, p)
  log(`started ${name} (pid ${p.pid}), log ${join(work, `${name}.log`)}`)
}
const kill = (name: string) => { const p = procs.get(name); if (p?.pid) { try { process.kill(-p.pid, 'SIGKILL') } catch {} } procs.delete(name) }
const board = (): Board | null => existsSync(boardFile) ? normalizeBoard(JSON.parse(readFileSync(boardFile, 'utf8')), GROUP) : null

// the owner: a plain player that only talks
const owner = new Agent(defineVariant({ name: 'group-owner', skills: standardSkills(), brains: [] }), server, { username: OWNER, owners: [], dataDir: join(work, 'owner') })
const ready = new Promise<void>(res => owner.once('session', () => setTimeout(res, 1500)))
void owner.start()
await ready
await cmd(`tp ${OWNER} ${C.x + 0.5} ${G + 1} ${C.z + 0.5}`)

let failures = 0
const fail = (m: string) => { failures++; log(`FAIL: ${m}`) }
try {
  for (let i = 0; i < 2; i++) startBot(dirs[i]!, names[i]!)
  // wait for both to join, then op them and put them in creative (setup, test server only)
  for (let i = 0; i < 120; i++) {
    const list = await rcon.command('list')
    if (names.every(n => list.includes(n))) break
    await pause(1000)
  }
  // from world spawn, whatever an earlier run left them in
  for (const n of names) { await cmd(`op ${n}`); await cmd(`gamemode creative ${n}`); await cmd(`tp ${n} ${TESTSERVER.worldSpawn.x} ${TESTSERVER.worldSpawn.y + 1} ${TESTSERVER.worldSpawn.z}`) }
  await pause(5000)
  const order = `${names.map(n => n.toLowerCase()).join(' ')} build the cathedral here scale=${SCALE}`
  log(`owner: ${order}`)
  owner.say(order)

  const seenTogether = new Set<string>()
  const doneBy = new Map<string, number>()
  let killed: { name: string, unit?: number, at: number } | null = null
  let takenOver = false
  const deadline = Date.now() + 3 * 3_600_000
  let lastLine = ''
  for (;;) {
    await pause(5000)
    if (Date.now() > deadline) { fail('timed out'); break }
    const b = board()
    const job = b?.job
    if (!b) continue
    if (!job) {
      const h = b.history.at(-1)
      if (h?.status === 'done') { log(`job done: ${h.final?.result} (final check by ${h.final?.holder})`); break }
      if (h) { fail(`job ended ${h.status}`); break }
      continue
    }
    const p = groupProgress(job, Date.now())
    const holders = p.workers.map(w => w.bot)
    if (holders.length >= 2 && new Set(p.workers.map(w => w.unit)).size === holders.length) seenTogether.add(holders.sort().join('+'))
    const line = `${p.done}/${p.total} units, ${p.pct}%, ${p.workers.map(w => `${w.bot}@${w.unit + 1}`).join(' ') || '-'}${p.etaMin !== null ? `, ETA ${p.etaMin} min` : ''}${job.final?.holder ? `, final check by ${job.final.holder}` : ''}`
    if (line !== lastLine) { log(line); lastLine = line }
    doneBy.clear()
    for (const u of job.units) if (u.doneBy) doneBy.set(u.doneBy, (doneBy.get(u.doneBy) ?? 0) + 1)
    // the kill: the second bot, while it holds a unit, once it has done some
    if (!killed && KILL_PCT > 0 && p.pct >= KILL_PCT) {
      const victim = names[1]!
      const held = job.units.find(u => u.holder === victim && u.state === 'todo')
      if (held && (doneBy.get(victim) ?? 0) > 0) {
        kill(victim)
        killed = { name: victim, unit: held.i, at: Date.now() }
        log(`killed ${victim} while it held unit ${held.i + 1} (lease until +${Math.round(((held.leaseUntil ?? 0) - Date.now()) / 1000)} s)`)
      }
    }
    if (killed?.unit !== undefined && !takenOver) {
      const u = job.units[killed.unit]!
      if (u.holder && u.holder !== killed.name) { takenOver = true; log(`unit ${killed.unit + 1} taken over by ${u.holder} ${Math.round((Date.now() - killed.at) / 1000)} s after the kill`) }
      else if (u.state === 'done' && u.doneBy !== killed.name) { takenOver = true; log(`unit ${killed.unit + 1} done by ${u.doneBy} after the kill`) }
    }
  }
  log(`worked side by side: ${[...seenTogether].join(', ') || 'never'}; units done by: ${[...doneBy].map(([n, c]) => `${n} ${c}`).join(', ')}`)
  if (!seenTogether.size) fail('the two bots never held different units at the same time')
  if (KILL_PCT > 0 && !killed) fail('nobody was killed')
  if (killed && !takenOver) fail(`unit ${killed.unit! + 1} of ${killed.name} was never taken over`)

  // read every planned block back (the owner flies over the middle)
  const last = board()?.history.at(-1)
  if (last?.status === 'done') {
    const spec = last.spec as { origin: { x: number, y: number, z: number }, facing: 'south' | 'north' | 'east' | 'west', knobs: Record<string, unknown> }
    await cmd(`gamemode spectator ${OWNER}`)
    await cmd(`tp ${OWNER} ${spec.origin.x} ${G + 20} ${spec.origin.z}`)
    await pause(8000)
    const bp = rotate(brasiliaBlueprint(designBrasilia(brasiliaOptions({ scale: Number(spec.knobs.scale), pool: false, bellTower: spec.knobs.bell_tower !== false, statues: spec.knobs.statues !== false }))), spec.facing)
    const cells = solidCells(placeCells(bp, spec.origin))
    const roles = resolveRoles(bp, {})
    let right = 0
    const wrong: string[] = []
    for (const c of cells) {
      const b = owner.bot.blockAt(owner.bot.entity.position.floored().set(c.x, c.y, c.z))
      if (b && roleAccepts(roles[c.role]!, b.name)) right++
      else if (wrong.length < 8) wrong.push(`${c.x} ${c.y} ${c.z} ${c.role} (${b?.name ?? 'unloaded'})`)
    }
    log(`read back: ${right}/${cells.length} blocks right${wrong.length ? `; e.g. ${wrong.join(', ')}` : ''}`)
    if (right < cells.length * 0.98) fail('fewer than 98% of the blocks are right')
  }
} finally {
  for (const n of [...procs.keys()]) kill(n)
  await owner.stop().catch(() => {})
  if (!process.env.GROUP_KEEP) { for (const c of fill(area, 'air')) await cmd(c); for (const c of resetGround(area, 10, 4)) await cmd(c) }
  await cmd(`forceload remove ${forceloadArgs(area)}`)
  for (const n of names) await cmd(`deop ${n}`)
  rcon.close()
  log(`logs and board kept in ${work}`)
}
log(failures ? `FAILED (${failures})` : 'PASSED')
process.exit(failures ? 1 : 0)
