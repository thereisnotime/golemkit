// The private local test server for scenarios (docs/guide/scenarios.md#the-test-server), rootless
// podman only (never docker):
//   node scripts/scenarios/testserver.ts up        create or start it, wait until RCON answers, set the gamerules
//   node scripts/scenarios/testserver.ts down      stop and remove the container (the world volume stays)
//   node scripts/scenarios/testserver.ts down --purge   ... and remove the world volume too
//   node scripts/scenarios/testserver.ts reset     a fresh world: down --purge, then up
//   node scripts/scenarios/testserver.ts status    running? RCON? who is online?
//   node scripts/scenarios/testserver.ts rcon "<command>"   one command, for debugging scenarios
// Everything binds to 127.0.0.1. The RCON password lives in data/testserver/rcon.secret.
import { spawnSync } from 'node:child_process'
import { FLAT_WORLD, TESTSERVER as T, platformOf, rconPassword } from './config.ts'
import { Rcon } from './rcon.ts'

const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

function podman (args: string[], opts: { env?: Record<string, string>, quiet?: boolean } = {}): { code: number, out: string, err: string } {
  const r = spawnSync('podman', args, { encoding: 'utf8', env: { ...process.env, ...opts.env } })
  if (r.error) throw new Error(`podman: ${r.error.message} (rootless podman is required; docker is not used)`)
  return { code: r.status ?? 1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() }
}

/** running | exited | ... | null when there is no container. */
export function containerState (): string | null {
  const r = podman(['container', 'inspect', '--format', '{{.State.Status}}', T.container])
  return r.code === 0 ? r.out : null
}

/** An RCON connection to the test server, or null when it doesn't answer. */
export async function connectRcon (timeoutMs = 5000): Promise<Rcon | null> {
  const password = rconPassword()
  if (!password) return null
  const r = new Rcon({ host: T.host, port: T.rconPort, password, timeoutMs })
  try { await r.connect(); return r } catch { r.close(); return null }
}

const GAMERULES: [string, string][] = [
  ['doWeatherCycle', 'false'],
  ['announceAdvancements', 'false'],
  ['doInsomnia', 'false'],
  ['spawnRadius', '0'],
  ['doImmediateRespawn', 'false'],
  ['keepInventory', 'false'],
  ['logAdminCommands', 'false'],
  ['sendCommandFeedback', 'true']
]

async function up (): Promise<void> {
  const password = rconPassword(true)!
  const state = containerState()
  if (state === 'running') console.log(`${T.container} is already running`)
  else if (state) {
    console.log(`starting ${T.container} (${state})`)
    const r = podman(['start', T.container])
    if (r.code !== 0) throw new Error(`podman start: ${r.err}`)
  } else {
    console.log(`creating ${T.container}: ${T.type} ${T.version}${T.type === 'NEOFORGE' ? ` (NeoForge ${T.neoforgeVersion})` : ''}, flat world, seed ${T.seed}, 127.0.0.1:${T.port} (RCON ${T.rconPort})`)
    const args = [
      'run', '-d', '--name', T.container, '--label', 'golemkit=testserver', '--memory', T.memoryLimit,
      '-p', `${T.host}:${T.port}:25565`, '-p', `${T.host}:${T.rconPort}:25575`,
      '-v', `${T.volume}:/data`,
      '-e', 'EULA=TRUE', '-e', `TYPE=${T.type}`, '-e', `VERSION=${T.version}`,
      ...(T.type === 'NEOFORGE' ? ['-e', `NEOFORGE_VERSION=${T.neoforgeVersion}`] : []),
      '-e', 'ONLINE_MODE=FALSE', '-e', 'ENFORCE_SECURE_PROFILE=FALSE', '-e', `SEED=${T.seed}`,
      '-e', 'LEVEL_TYPE=minecraft:flat', '-e', `GENERATOR_SETTINGS=${JSON.stringify(FLAT_WORLD)}`,
      '-e', 'DIFFICULTY=normal', '-e', `SPAWN_PROTECTION=${T.spawnProtection}`, '-e', 'MODE=survival',
      '-e', 'ALLOW_FLIGHT=TRUE', '-e', 'MAX_PLAYERS=10', '-e', 'VIEW_DISTANCE=8', '-e', 'SIMULATION_DISTANCE=8',
      '-e', 'SPAWN_NPCS=FALSE', '-e', 'GENERATE_STRUCTURES=FALSE', '-e', 'MOTD=golemkit test server',
      '-e', 'ENABLE_RCON=true', '-e', 'RCON_PASSWORD', '-e', 'BROADCAST_RCON_TO_OPS=false',
      '-e', `MEMORY=${T.memory}`, '-e', 'TZ=UTC', '-e', 'ENABLE_AUTOPAUSE=FALSE',
      T.image
    ]
    // RCON_PASSWORD comes from the environment, so it is not on the command line
    const r = podman(args, { env: { RCON_PASSWORD: password } })
    if (r.code !== 0) throw new Error(`podman run: ${r.err}`)
  }
  console.log('waiting for the server (the first start installs the server and makes the world: a few minutes)')
  const until = Date.now() + 15 * 60_000
  let rcon: Rcon | null = null
  let lastLog = ''
  while (Date.now() < until) {
    if (containerState() !== 'running') {
      console.log(podman(['logs', '--tail', '30', T.container]).out)
      throw new Error(`${T.container} stopped while starting`)
    }
    rcon = await connectRcon(3000)
    if (rcon) break
    const line = podman(['logs', '--tail', '1', T.container]).out.split('\n').at(-1) ?? ''
    if (line && line !== lastLog) { console.log(`  ${line.slice(0, 160)}`); lastLog = line }
    await pause(5000)
  }
  if (!rcon) throw new Error('the test server did not answer RCON within 15 minutes')
  for (const [k, v] of GAMERULES) await rcon.command(`gamerule ${k} ${v}`)
  await rcon.command(`setworldspawn ${T.worldSpawn.x} ${T.worldSpawn.y} ${T.worldSpawn.z}`)
  await rcon.command('weather clear')
  rcon.close()
  console.log(`ready: localhost:${T.port} (MC_PLATFORM=${platformOf(T.type)}, offline mode); run: just scenarios`)
}

function down (purge: boolean): void {
  const state = containerState()
  if (state) {
    podman(['stop', '-t', '20', T.container])
    const r = podman(['rm', '-f', '-v', T.container])
    console.log(r.code === 0 ? `removed ${T.container}` : `podman rm: ${r.err}`)
  } else console.log(`no ${T.container} container`)
  if (purge) {
    const v = podman(['volume', 'rm', '-f', T.volume])
    console.log(v.code === 0 ? `removed volume ${T.volume}` : `no volume ${T.volume}`)
  }
}

async function status (): Promise<boolean> {
  const state = containerState()
  const vol = podman(['volume', 'exists', T.volume]).code === 0
  const img = podman(['image', 'inspect', '--format', '{{.Size}}', T.image])
  console.log(`container ${T.container}: ${state ?? 'none'}`)
  console.log(`volume    ${T.volume}: ${vol ? 'present' : 'none'}`)
  console.log(`image     ${T.image}: ${img.code === 0 ? `${Math.round(Number(img.out) / 1e6)} MB` : 'not pulled'}`)
  console.log(`address   localhost:${T.port} (RCON 127.0.0.1:${T.rconPort}), ${T.type} ${T.version}`)
  if (state !== 'running') return false
  const r = await connectRcon()
  if (!r) { console.log('rcon      not answering (still starting?)'); return false }
  console.log(`rcon      ok; ${await r.command('list')}`)
  r.close()
  return true
}

async function main (): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2)
  switch (cmd) {
    case 'up': await up(); break
    case 'down': down(rest.includes('--purge')); break
    case 'reset': down(true); await up(); break
    case 'status': process.exitCode = await status() ? 0 : 3; break
    case 'rcon': {
      const r = await connectRcon()
      if (!r) throw new Error('the test server is not running (just testserver up)')
      console.log(await r.command(rest.join(' ')))
      r.close()
      break
    }
    default:
      console.log('usage: testserver.ts up | down [--purge] | reset | status | rcon "<command>"')
      process.exitCode = 2
  }
}

if (import.meta.main) main().catch(e => { console.error(`testserver: ${(e as Error).message}`); process.exit(1) })
