// golemkit CLI.
//   node src/cli.ts run <profile|variant|instance-dir> [--username NAME] [--owners a,b] [--dig]
//                                                  (no name: $GOLEM_INSTANCE; docs/guide/instances.md)
//   node src/cli.ts check <instance-dir> [--only profile,lint,typecheck,test]   the instance's gate
//   node src/cli.ts fleet <name|file.yaml>        (fleets/<name>.yaml)
//   node src/cli.ts list
//   node src/cli.ts actions <profile|variant>
//   node src/cli.ts status [name] [--json] [--watch]   (reads data/bots/**/status.json)
//   node src/cli.ts reload [name]                  (hot reload a running bot's process: SIGHUP)
//   node src/cli.ts blueprints serve [--port 8787] [--host 0.0.0.0] [--bot NAME]   the blueprint viewer
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { flushCompileCache } from 'node:module'
import { parseArgs } from 'node:util'
import { Agent, Fleet, serverFromEnv, createLogger, configureLogging, installCrashHandlers, type BotDefinition, type InstanceOptions, type ServerConfig } from './core/index.ts'
import { parseFleetFile, resolveUsername, fleetServerConfig, fleetAddresses } from './core/fleetFile.ts'
import { loadProfile, mergeOptions, parseProfile, PROFILES_DIR, type LoadedProfile } from './core/profile.ts'
import { controlSocketPath, type ControlRequest, type ControlAnswer } from './core/control.ts'
import { findInstanceDir, instanceLoader, instancePaths, variantFileFor, type InstancePaths } from './core/instance.ts'
import { checkInstance, validateProfile } from './core/instanceCheck.ts'
import { installReloadHooks, addReloadRoot } from './core/reload/hooks.ts'
import { AutonomySupervisor } from './core/autonomy/supervisor.ts'
import { memlogInterval, startMemLog } from './core/memlog.ts'
import { formatStatus, staleAfter, fmtDuration, type BotStatus } from './core/status.ts'
import { CodeReloader } from './core/reload/reloader.ts'

const ROOT = resolve(import.meta.dirname, '..')
const VARIANTS_DIR = join(ROOT, 'variants')
const FLEETS_DIR = join(ROOT, 'fleets')
const log = createLogger('golemkit')

/** Where a variant name points (variants/<name>.ts, variants/<name>/index.ts or a path, relative to `base`). */
function variantFile (name: string, base = process.cwd()): string {
  return variantFileFor(name, ROOT, base)
}

async function loadVariant (name: string): Promise<BotDefinition> {
  const file = variantFile(name)
  const mod = await import(pathToFileURL(file).href)
  const def = mod.default as BotDefinition
  if (!def?.name || !Array.isArray(def.skills)) throw new Error(`${file} must default-export defineVariant({...})`)
  return def
}

interface Target {
  def: BotDefinition
  profile: LoadedProfile | null
  /** The variant file, or for an instance its profile file (the reloader's key). */
  file: string
  /** Builds the definition for a code generation (instances: variant + instance code). */
  load?: (gen: number) => Promise<BotDefinition>
  instance?: InstancePaths
}

/** fail before connecting: unknown behaviour names and bad options are config errors (every brain's validate()) */
function checkBehaviors (profile: LoadedProfile, def: BotDefinition): void {
  validateProfile(profile, def)
  if (profile.profile.behaviors && !def.brains.some(b => b.name === 'behaviors')) log.warn(`${profile.file} sets behaviors but variant ${def.name} has no behaviorsBrain(); they will not run`)
}

/** An instance directory: its golem.yaml, the variant, and its src/index.ts on top (docs/guide/instances.md). */
async function resolveInstance (dir: string): Promise<Target> {
  const paths = instancePaths(dir)
  // `golemkit` imports from the instance code, and its src/ following the code generations
  installReloadHooks(ROOT)
  addReloadRoot(paths.dir)
  const profile = parseProfile(readFileSync(paths.profileFile, 'utf8'), paths.name, paths.profileFile, { contextDir: paths.contextDir, dataDir: paths.dataDir })
  paths.name = profile.name
  const vfile = variantFile(profile.profile.variant, paths.dir)
  const load = instanceLoader(vfile, paths.entry)
  const def = await load(0)
  checkBehaviors(profile, def)
  profile.options.settings = { ...profile.options.settings, instance: { name: paths.name, dir: paths.dir } }
  return { def, profile, file: paths.profileFile, load, instance: paths }
}

/** An instance directory (or its golem.yaml), else a profile if profiles/<name>.yaml exists, otherwise a variant. */
async function resolveTarget (name: string): Promise<Target> {
  const inst = findInstanceDir(name)
  if (inst) return resolveInstance(inst)
  const profile = loadProfile(name, join(ROOT, PROFILES_DIR))
  if (profile) {
    const def = await loadVariant(profile.profile.variant)
    const file = variantFile(profile.profile.variant)
    checkBehaviors(profile, def)
    return { def, profile, file }
  }
  return { def: await loadVariant(name), profile: null, file: variantFile(name) }
}

function listDir (dir: string, ext: RegExp): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(d => (d.isFile() && ext.test(d.name)) || (d.isDirectory() && existsSync(join(dir, d.name, 'index.ts'))))
    .map(d => d.name.replace(ext, ''))
    .sort()
}

function fleetPath (name: string): string {
  for (const f of [join(FLEETS_DIR, `${name}.yaml`), join(FLEETS_DIR, `${name}.yml`), name]) if (existsSync(f)) return f
  throw new Error(`no fleet "${name}" (looked in ${FLEETS_DIR})`)
}

function runFleet (fleet: Fleet, staggerMs: number | ((server: string) => number), reloader: CodeReloader, autonomy: AutonomySupervisor[] = []): void {
  let stopping = false
  const shutdown = async () => {
    if (stopping) process.exit(1)
    stopping = true
    log.info('shutting down')
    reloader.stop()
    for (const a of autonomy) a.stop()
    await fleet.stop()
    setTimeout(() => process.exit(0), 300)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
  // hot reload (docs/guide/hot-reload.md): `node src/cli.ts reload` or `kill -HUP <pid>`
  process.on('SIGHUP', () => { void reloader.request({ reason: 'SIGHUP' }) })
  reloader.start()
  const memEvery = memlogInterval(process.env.GOLEM_MEMLOG)
  if (memEvery) {
    log.info(`memlog every ${memEvery}s (pid ${process.pid})`)
    startMemLog({ intervalS: memEvery, log: createLogger('memlog'), sources: () => fleet.agents.map(a => ({ name: a.username, counts: () => a.memStats() })) })
  }
  fleet.start(staggerMs)
  for (const a of autonomy) a.start()
  // With NODE_COMPILE_CACHE set (the justfile does), write the cache once the bots are up, so the
  // next start skips the TypeScript stripper even when this process is killed instead of stopped.
  if (process.env.NODE_COMPILE_CACHE) setTimeout(() => { try { flushCompileCache() } catch {} }, 60_000).unref()
}

/**
 * Every status.json under data/bots/ (data/bots/<bot>/ and data/bots/<server>/<bot>/), relative to
 * the working directory like the agents' data, plus $GOLEM_INSTANCE's data/status.json.
 */
function findStatusFiles (root = join('data', 'bots')): string[] {
  const inst = findInstanceDir(process.env.GOLEM_INSTANCE)
  const extra = inst && existsSync(join(inst, 'data', 'status.json')) ? [join(inst, 'data', 'status.json')] : []
  return [...extra, ...botStatusFiles(root)]
}

function botStatusFiles (root: string): string[] {
  if (!existsSync(root)) return []
  const out: string[] = []
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const dir = join(root, d.name)
    if (existsSync(join(dir, 'status.json'))) out.push(join(dir, 'status.json'))
    for (const sub of readdirSync(dir, { withFileTypes: true })) {
      if (sub.isDirectory() && existsSync(join(dir, sub.name, 'status.json'))) out.push(join(dir, sub.name, 'status.json'))
    }
  }
  return out.sort()
}

function readStatus (file: string): BotStatus | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as BotStatus } catch { return null }
}

/** `status [name]`: one bot in detail (by username, profile or data dir name), or one line per bot. */
function printStatus (name: string | undefined, json: boolean): boolean {
  const inst = findInstanceDir(name)
  if (inst) { process.env.GOLEM_INSTANCE = inst; name = undefined }
  const all = findStatusFiles().map(f => ({ file: f, s: readStatus(f) })).filter((x): x is { file: string, s: BotStatus } => !!x.s)
  const now = Date.now()
  const want = name?.toLowerCase()
  const hits = want ? all.filter(x => x.s.bot.toLowerCase() === want || x.s.profile?.toLowerCase() === want || x.file.split(/[\\/]/).at(-2)?.toLowerCase() === want) : all
  if (!hits.length) {
    console.error(want ? `no status for "${name}" (looked in data/bots/*/status.json; is the bot running with settings.status.file on?)` : 'no status files under data/bots/ (no bot has run with settings.status.file on)')
    return false
  }
  if (json) {
    console.log(JSON.stringify(want && hits.length === 1 ? hits[0]!.s : hits.map(x => x.s), null, 2))
    return true
  }
  if (!want && hits.length > 1) {
    for (const { s } of hits) {
      const stale = now - s.updatedAt > staleAfter(s)
      console.log(`${s.bot.padEnd(14)} ${(stale ? 'not running' : s.state).padEnd(11)} ${stale ? `last update ${fmtDuration(now - s.updatedAt)} ago` : s.summary}`)
    }
    return true
  }
  for (const [i, { s, file }] of hits.entries()) {
    if (i) console.log('')
    for (const line of formatStatus(s, now)) console.log(line)
    console.log(`  file      ${file}`)
  }
  return true
}

/** `reload [name]`: SIGHUP to the process of each running bot that matches (by its status file). */
/**
 * Talks to a running bot's control socket (core/control.ts): ctl <instance-dir|bot> act <action> [json]
 * | say <text> | cmd </command> | status | actions. Prints the answer; false when it failed.
 */
async function controlCli (name: string | undefined, rest: string[]): Promise<boolean> {
  const inst = findInstanceDir(name)
  const dataDir = inst ? join(inst, 'data') : name ? join('data', 'bots', name) : ''
  const file = dataDir ? controlSocketPath(dataDir) : ''
  const [op, ...args] = rest
  if (!file || !op) { console.error('usage: ctl <instance-dir|bot> act <action> [json params] | say <text> | cmd </command> | status | actions'); return false }
  if (!existsSync(file)) { console.error(`no control socket at ${file} (is the bot running this code?)`); return false }
  let req: ControlRequest
  if (op === 'act') req = { op, action: args[0] ?? '', params: args[1] ? JSON.parse(args.slice(1).join(' ')) : {} }
  else if (op === 'say' || op === 'cmd') req = { op, text: args.join(' ') }
  else if (op === 'status' || op === 'actions') req = { op }
  else { console.error(`unknown ctl op "${op}" (act, say, cmd, status, actions)`); return false }
  const { connect } = await import('node:net')
  return await new Promise<boolean>(resolve => {
    const sock = connect(file)
    let buf = ''
    sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'))
    sock.on('data', c => {
      buf += c.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl < 0) return
      const a = JSON.parse(buf.slice(0, nl)) as ControlAnswer
      console.log(a.data !== undefined ? JSON.stringify(a.data, null, 2) : a.message)
      if (a.data !== undefined && a.message && a.message !== op) console.log(a.message)
      sock.end()
      resolve(a.ok)
    })
    sock.on('error', e => { console.error(`control socket: ${e.message}`); resolve(false) })
  })
}

function signalReload (name: string | undefined): boolean {
  const inst = findInstanceDir(name)
  if (inst) { process.env.GOLEM_INSTANCE = inst; name = undefined }
  const now = Date.now()
  const want = name?.toLowerCase()
  const live = findStatusFiles().map(f => ({ file: f, s: readStatus(f) }))
    .filter((x): x is { file: string, s: BotStatus } => !!x.s && now - x.s.updatedAt <= staleAfter(x.s))
    .filter(x => !want || x.s.bot.toLowerCase() === want || x.s.profile?.toLowerCase() === want || x.file.split(/[\\/]/).at(-2)?.toLowerCase() === want)
  const pids = [...new Set(live.map(x => x.s.pid))]
  if (!pids.length) {
    console.error(want ? `no running bot "${name}" (no fresh data/bots/*/status.json)` : 'no running bots (no fresh data/bots/*/status.json)')
    return false
  }
  let ok = true
  for (const pid of pids) {
    const bots = live.filter(x => x.s.pid === pid).map(x => x.s.bot).join(', ')
    try {
      process.kill(pid, 'SIGHUP')
      console.log(`asked pid ${pid} (${bots}) to reload; it reloads at the next quiet moment, see its log`)
    } catch (e) {
      ok = false
      console.error(`pid ${pid} (${bots}): ${(e as Error).message}`)
    }
  }
  return ok
}

async function main (): Promise<void> {
  // ctl takes everything after `ctl <name>` raw, so `cmd /spreadplayers 114 -176 ...` needs no `--`
  const argv = process.argv.slice(2)
  const ctlArgs = argv[0] === 'ctl' ? argv.slice(1) : null
  if (ctlArgs?.[0] === '--') ctlArgs.shift()
  const { positionals, values } = parseArgs({
    args: ctlArgs ? ['ctl', ...ctlArgs.slice(0, 1)] : argv,
    allowPositionals: true,
    options: {
      username: { type: 'string', short: 'u' },
      owners: { type: 'string' },
      dig: { type: 'boolean' },
      host: { type: 'string' },
      port: { type: 'string' },
      'log-level': { type: 'string', short: 'l' },
      'log-format': { type: 'string' },
      'log-file': { type: 'string' },
      'log-dir': { type: 'string' },
      verbose: { type: 'boolean', short: 'v' },
      quiet: { type: 'boolean', short: 'q' },
      json: { type: 'boolean' },
      watch: { type: 'boolean', short: 'w' },
      only: { type: 'string' },
      bot: { type: 'string' }
    }
  })
  installCrashHandlers(log)
  const cliLogging = {
    level: values['log-level'] ?? (values.verbose ? 'debug' : values.quiet ? 'warn' : undefined),
    format: values['log-format'] as 'pretty' | 'plain' | 'json' | undefined,
    file: values['log-file'],
    dir: values['log-dir']
  }
  configureLogging(cliLogging)
  const [cmd, argIn] = positionals
  // run / check / status / reload with no name: the instance in $GOLEM_INSTANCE
  const arg = argIn ?? (cmd && ['run', 'check', 'actions'].includes(cmd) ? process.env.GOLEM_INSTANCE || undefined : undefined)
  /** --host/--port: they beat the environment, profiles and fleet files. */
  const serverFlags: Partial<ServerConfig> = {
    ...(values.host ? { host: values.host } : {}),
    ...(values.port ? { port: Number(values.port) } : {})
  }
  const server: ServerConfig = { ...serverFromEnv(), ...serverFlags }

  switch (cmd) {
    case 'run': {
      if (!arg) throw new Error('usage: run <profile|variant|instance-dir> (or set GOLEM_INSTANCE)')
      const { def, profile, file, load, instance } = await resolveTarget(arg)
      const flags: InstanceOptions = {
        username: values.username,
        owners: values.owners?.split(',').map(s => s.trim()).filter(Boolean),
        canDig: values.dig
      }
      // env < profile < CLI flags
      if (profile?.profile.logging) configureLogging({ ...profile.profile.logging, file: profile.profile.logging.file ?? undefined, dir: profile.profile.logging.dir ?? undefined })
      configureLogging(cliLogging)
      const target: ServerConfig = { ...serverFromEnv(), ...profile?.server, ...serverFlags }
      if (instance) log.info(`instance ${instance.name} at ${instance.dir} (variant ${def.name}${instance.entry ? ', with its own code' : ''})`)
      else if (profile) log.info(`profile ${profile.name} (variant ${def.name})`)
      const fleet = new Fleet()
      const reloader = new CodeReloader({ root: ROOT, agents: () => fleet.agents, instanceDirs: instance ? [instance.dir] : [] })
      const agent = new Agent(def, target, mergeOptions(profile?.options, flags))
      reloader.manage(agent, file, load)
      fleet.add(agent)
      const autonomy = instance ? [new AutonomySupervisor({ agent, instance: { name: instance.name, dir: instance.dir }, golemkitRoot: ROOT })] : []
      if (!instance && (profile?.options.settings?.autonomy as { enabled?: boolean } | undefined)?.enabled) log.warn('autonomy needs an instance directory (docs/guide/autonomy.md); it stays off for an in-repo profile')
      runFleet(fleet, 0, reloader, autonomy)
      break
    }
    case 'check': {
      const dir = findInstanceDir(arg)
      if (!dir) throw new Error(`usage: check <instance-dir> (no golem.yaml in ${arg ?? '(none)'})`)
      const steps = await checkInstance(dir, ROOT, values.only?.split(',').map(x => x.trim()).filter(Boolean))
      for (const st of steps) console.log(`${st.ok ? 'ok  ' : 'FAIL'} ${st.name.padEnd(9)} ${(st.ms / 1000).toFixed(1)} s  ${st.ok ? st.output.split('\n')[0] : `\n${st.output}`}`)
      if (steps.some(st => !st.ok)) process.exitCode = 1
      break
    }
    case 'fleet': {
      if (!arg) throw new Error('usage: fleet <name|file.yaml>')
      const file = fleetPath(arg)
      // env < profile server: < fleet servers: entry < --host/--port (same as run: flags win)
      const plan = parseFleetFile(readFileSync(file, 'utf8'), serverFromEnv(), file)
      // Fleet file logging first, then CLI flags on top.
      if (plan.logging) configureLogging({ ...plan.logging, file: plan.logging.file ?? undefined, dir: plan.logging.dir ?? undefined })
      configureLogging(cliLogging)
      const fleet = new Fleet()
      const targets: (Target & { entry: typeof plan.agents[number] })[] = []
      for (const p of plan.agents) {
        const t: Target = p.profile ? await resolveTarget(p.profile) : { def: await loadVariant(p.variant!), profile: null, file: variantFile(p.variant!) }
        targets.push({ ...t, entry: p })
      }
      const reloader = new CodeReloader({ root: ROOT, agents: () => fleet.agents, instanceDirs: [...new Set(targets.flatMap(t => t.instance ? [t.instance.dir] : []))] })
      for (const { def, profile, file, load, entry: p } of targets) {
        const merged = mergeOptions(profile?.options, p.options)
        const opts = resolveUsername(p, merged.username ?? def.username ?? def.name, plan.multiServer, merged)
        const agent = new Agent(def, fleetServerConfig(p, profile?.server, serverFlags), opts)
        reloader.manage(agent, file, load)
        fleet.add(agent, p.server)
      }
      // the address each bot really connects to (after profiles and flags), grouped
      for (const name of fleet.servers) log.info(`${name}: ${fleetAddresses(fleet.onServer(name))}`)
      // Logins are staggered per server; servers start in parallel.
      runFleet(fleet, (name) => plan.servers[name]?.staggerMs ?? plan.staggerMs, reloader)
      break
    }
    case 'list': {
      console.log('variants:')
      for (const name of listDir(VARIANTS_DIR, /\.ts$/)) {
        const def = await loadVariant(name)
        console.log(`  ${name.padEnd(14)} ${def.description ?? ''}`)
      }
      console.log('profiles:')
      for (const name of listDir(join(ROOT, PROFILES_DIR), /\.ya?ml$/)) {
        const p = loadProfile(name, join(ROOT, PROFILES_DIR))!
        console.log(`  ${name.padEnd(14)} ${p.profile.variant.padEnd(10)} ${p.profile.username ?? ''}${p.profile.description ? `  ${p.profile.description}` : ''}`)
      }
      console.log('fleets:')
      for (const name of listDir(FLEETS_DIR, /\.ya?ml$/)) console.log(`  ${name}`)
      break
    }
    case 'actions': {
      if (!arg) throw new Error('usage: actions <profile|variant>')
      const { def, profile } = await resolveTarget(arg)
      const agent = new Agent(def, server, profile?.options)
      for (const a of agent.listActions()) {
        const keys = Object.keys(a.params.shape)
        console.log(`${a.name.padEnd(14)} ${keys.map(k => `<${k}>`).join(' ').padEnd(28)} ${a.description}${a.internal ? ' (internal)' : ''}`)
      }
      break
    }
    case 'status': {
      if (values.watch) {
        const draw = () => { process.stdout.write('\x1b[2J\x1b[H'); printStatus(arg, !!values.json) }
        draw()
        setInterval(draw, 2000)
        await new Promise(() => {})
      }
      if (!printStatus(arg, !!values.json)) process.exitCode = 1
      break
    }
    case 'ctl': {
      const rest = (ctlArgs ?? []).slice(1)
      if (rest[0] === '--') rest.shift()
      if (!await controlCli(arg, rest)) process.exitCode = 1
      break
    }
    case 'reload': {
      if (!signalReload(arg)) process.exitCode = 1
      break
    }
    case 'blueprints': {
      if (arg !== 'serve') throw new Error('usage: blueprints serve [--port 8787] [--host 127.0.0.1] [--bot NAME]')
      // the viewer is Minecraft blueprints: loaded only for this command
      const { serveViewer } = await import('./skills/blueprint-viewer.ts')
      const port = Number(values.port ?? 8787)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`bad port ${values.port}`)
      const { urls } = await serveViewer({ host: values.host ?? '127.0.0.1', port, ...(values.bot ? { bot: values.bot } : {}) })
      console.log(`blueprint viewer (read only), open:\n${urls.map(u => `  ${u}`).join('\n')}\nCtrl-C stops it`)
      break
    }
    default:
      console.log([
        'usage: cli.ts <command> [options]',
        '  run <profile|variant|instance-dir>  [--username X] [--owners a,b] [--dig] [--host H] [--port P]   (no name: $GOLEM_INSTANCE)',
        '  check <instance-dir>   the instance\'s gate: reload/adapter rules, typecheck against this checkout, its tests [--only lint,typecheck,test]',
        '  fleet <name|file>      run fleets/<name>.yaml or a file',
        '  list                   variants, profiles and fleets',
        '  actions <name>         a profile\'s or variant\'s actions',
        '  status [name]          what a running bot is doing and why (data/bots/**/status.json) [--json] [-w|--watch]',
        '  reload [name]          load new code into a running bot without leaving the server (sends its process SIGHUP)',
        '  ctl <instance-dir|bot> act <action> [json] | say <text> | cmd </command> | status | actions   puppeteer a running bot through its control socket',
        '  blueprints serve       the blueprint viewer in a browser [--port 8787] [--host 127.0.0.1, 0.0.0.0 for the LAN] [--bot NAME: its learned library]',
        'logging: [-l|--log-level SPEC] [--log-format pretty|plain|json] [--log-file F] [--log-dir D] [-v|--verbose] [-q|--quiet]'
      ].join('\n'))
      process.exitCode = cmd ? 1 : 0
  }
}

main().catch((e) => {
  log.error(e instanceof Error ? e.message : String(e))
  process.exit(1)
})
