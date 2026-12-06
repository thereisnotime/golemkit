// The Minecraft side of a scenario run (docs/guide/scenarios.md): builds the scenario on the local
// test server over RCON, puts the bot in place with a brainless login first, then starts the real
// bot (fresh data dir, the scenario's home) and answers the runner's questions.
// Refuses to touch any server but the local test server.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Agent, PRIORITY, defineVariant, type ServerConfig } from '../../src/core/index.ts'
import { assertTestServer, type ScenarioDriver, type ScenarioSession } from '../../src/core/scenarios/index.ts'
import { standardSkills, setHome } from '../../src/skills/index.ts'
import { TESTSERVER, platformOf } from './config.ts'
import { G, SCENARIO_GAMERULES, actionLimitBroken, boxHas, commandError, forceloadArgs, goalHolds, inBox, type GoalView, type McGoal, type McScenario, type McSetup, type P3 } from './mc.ts'
import { shelteredHere } from '../../src/skills/survival.ts'
import type { Rcon } from './rcon.ts'
import type { ScenarioBot } from './bot.ts'

export const BOT_NAME = process.env.SCENARIO_BOT || 'ScnBot'
export const OWNER_NAME = process.env.SCENARIO_OWNER || 'ScnOwner'

const pause = (ms: number) => new Promise(r => setTimeout(r, ms))

/** The test server as a bot connects to it; never from .env (that may name a real server). */
export function testServerConfig (): ServerConfig {
  return { host: 'localhost', port: TESTSERVER.port, auth: 'offline', version: TESTSERVER.version, platform: platformOf(TESTSERVER.type) }
}

export interface DriverOptions {
  rcon: Rcon
  bot: ScenarioBot
  /** Run data (one dir per scenario under it). */
  dataDir: string
  log: (line: string) => void
}

async function connect (agent: Agent, timeoutMs = 60_000): Promise<void> {
  const ready = new Promise<boolean>(res => {
    const to = setTimeout(() => res(false), timeoutMs)
    agent.once('session', () => { clearTimeout(to); setTimeout(() => res(true), 1500) })
  })
  void agent.start().catch(() => {})
  if (!await ready) { await agent.stop().catch(() => {}); throw new Error(`${agent.username} could not join the test server in ${timeoutMs / 1000} s`) }
}

export class McScenarioDriver implements ScenarioDriver<McSetup, McGoal> {
  private readonly o: DriverOptions
  private readonly server: ServerConfig
  constructor (o: DriverOptions) {
    this.o = o
    this.server = testServerConfig()
    assertTestServer(this.server, { host: TESTSERVER.host, port: TESTSERVER.port })
  }

  /** One command; setup errors throw (the run is then a harness error, not a bot failure). */
  private async cmd (c: string, strict = true): Promise<string> {
    let answer = await this.o.rcon.command(c)
    // a chunk that forceload has not loaded yet
    for (let i = 0; i < 10 && /not loaded/i.test(answer); i++) { await pause(500); answer = await this.o.rcon.command(c) }
    const err = commandError(answer)
    if (err && strict) throw new Error(`${c.slice(0, 80)}: ${err}`)
    return answer
  }

  async start (spec: McScenario): Promise<ScenarioSession> {
    const s = spec.setup
    const { log } = this.o
    const B = BOT_NAME
    assertTestServer(this.server, { host: TESTSERVER.host, port: TESTSERVER.port })

    // the gamerules a scenario may change, back to the test server's (a run that never stopped)
    for (const [k, v] of Object.entries(SCENARIO_GAMERULES)) await this.cmd(`gamerule ${k} ${v}`, false)
    // the world, by day so nothing spawns into it while it is built (the scenario's time comes last)
    await this.cmd('time set 1000', false)
    await this.cmd(`forceload add ${forceloadArgs(s.area)}`, false)
    await pause(1500)
    await this.cmd(`kill ${inBox(s.area)}`, false)
    for (const c of s.build) await this.cmd(c)
    await this.cmd(`kill ${inBox(s.area)}`, false) // items dropped by the rebuild
    // real spawn protection: the world spawn here, and an operator on the list (a vanilla or
    // NeoForge server with no operators protects nothing); the owner, who never joins, is made one
    let opped = false
    if (s.protectedZone?.mode === 'server') {
      const at = s.protectedZone.spawnAt ?? s.origin
      await this.cmd(`setworldspawn ${at.x} ${G + 1} ${at.z}`)
      opped = /made .* operator/i.test(await this.cmd(`op ${OWNER_NAME}`, false))
    }

    // the bot in place, with a brainless login (so nothing acts before it is ready)
    const runDir = join(this.o.dataDir, spec.id.replace(/[/#]/g, '-'))
    mkdirSync(runDir, { recursive: true })
    const setup = new Agent(defineVariant({ name: 'scenario-setup', skills: standardSkills(), brains: [] }), this.server, { username: B, dataDir: join(runDir, 'setup'), owners: [OWNER_NAME] })
    await connect(setup)
    try {
      const p = s.bot.pos
      const sp = s.bot.spawnpoint ?? p
      await this.cmd(`gamemode survival ${B}`, false)
      await this.cmd(`clear ${B}`, false)
      await this.cmd(`effect clear ${B}`, false)
      await this.cmd(`tp ${B} ${p.x + 0.5} ${p.y} ${p.z + 0.5}`)
      await this.cmd(`spawnpoint ${B} ${sp.x} ${sp.y} ${sp.z}`)
      await this.cmd(`effect give ${B} instant_health 1 10 true`)
      await this.cmd(`effect give ${B} saturation 1 20 true`)
      await pause(1200)
      for (const line of s.bot.inventory) { const [item, n] = line.split(' '); await this.cmd(`give ${B} ${item} ${n ?? 1}`) }
      for (const [slot, item] of Object.entries(s.bot.armor ?? {})) await this.cmd(`item replace entity ${B} ${slot === 'offhand' ? 'weapon.offhand' : `armor.${slot}`} with ${item}`)
      if (s.bot.food !== undefined) {
        const bot = setup.bot
        for (let i = 0; i < 40 && bot.food > s.bot.food; i++) { await this.cmd(`effect give ${B} hunger 1 120 true`, false); await pause(400) }
        await this.cmd(`effect clear ${B}`, false)
      }
      if (s.bot.health !== undefined && s.bot.health < 20) await this.cmd(`damage ${B} ${20 - s.bot.health} minecraft:starve`, false)
      await this.cmd(`time set ${s.time}`)
      // after the time: doDaylightCycle false keeps it there (a night that never ends)
      for (const [k, v] of Object.entries(s.gamerules ?? {})) if (k in SCENARIO_GAMERULES) await this.cmd(`gamerule ${k} ${v}`)
      await pause(800)
    } finally {
      await setup.stop().catch(() => {})
    }
    await pause(1500)

    // the real bot
    const bot = this.o.bot
    const settings = structuredClone(bot.settings) as Record<string, unknown>
    for (const [k, v] of Object.entries(s.settings ?? {})) settings[k] = { ...(settings[k] as Record<string, unknown> | undefined), ...v }
    const agent = new Agent(bot.def, this.server, { username: B, dataDir: runDir, owners: [OWNER_NAME], canDig: bot.canDig, settings })
    if (s.bot.home) setHome(agent, { x: s.bot.home.x, y: s.bot.home.y, z: s.bot.home.z })
    agent.protectedAreas.clear()
    if (s.protectedZone?.mode === 'told') agent.protectedAreas.add({ x: s.origin.x, y: G, z: s.origin.z }, { confirmed: true })
    for (const z of s.knownZones ?? []) agent.protectedAreas.add(z, { confirmed: true })
    let violation: string | null = null
    const deathFns: (() => void)[] = []
    agent.adapter.on('death', () => { for (const f of deathFns) f() })
    agent.on('session', () => {
      // setup.noFire: on fire or in lava fails the run (the step guard keeps it out of both)
      if (s.noFire) {
        const b = agent.bot
        b.on('physicsTick', () => {
          if (violation || !b.entity || b.health <= 0) return
          const p = b.entity.position.floored()
          const at = `${p.x} ${p.y} ${p.z}`
          const flags = ((b.entity as any).metadata as unknown[] | undefined)?.[0]
          if (b.blockAt(p)?.name === 'lava' || b.blockAt(p.offset(0, 1, 0))?.name === 'lava') violation = `entered lava at ${at}`
          else if (typeof flags === 'number' && (flags & 1) === 1) violation = `on fire at ${at}`
        })
      }
      const zone = s.protectedZone
      if (zone?.mode !== 'told') return
      agent.bot.on('diggingCompleted', (block: { position: P3, name: string }) => {
        if (boxHas(zone.box, block.position)) violation = `dug ${block.name} at ${block.position.x} ${block.position.y} ${block.position.z} inside the protected zone`
      })
    })
    // how often each action started (setup.maxActions: a loop fails the run), and since when the current one runs
    const started: Record<string, number> = {}
    let currentSince = 0
    // setup.help: the bot's asks, the owner's help after the first, actions started while it waits
    const help = s.help
    const t0 = Date.now()
    let asks = 0
    let askedAt = 0
    let helped = false
    let waitingActions = 0
    agent.on('actionStart', (info: { name: string }) => {
      started[info.name] = (started[info.name] ?? 0) + 1
      currentSince = Date.now()
      violation ??= actionLimitBroken(started, s.maxActions)
      if (askedAt && !helped) waitingActions++
    })
    if (help) {
      const re = new RegExp(help.match, 'i')
      agent.on('chatOut', (m: { to?: string, message: string }) => {
        if ((m.to && m.to !== OWNER_NAME) || !re.test(m.message)) return
        asks++
        log(`  asked the owner (${Math.round((Date.now() - t0) / 1000)} s): ${m.message.slice(0, 160)}`)
        if (!help.expect) { violation ??= `asked for help though it could get out alone: ${m.message.slice(0, 120)}`; return }
        if (asks > (help.maxAsks ?? 1)) violation ??= `asked ${asks} times (at most ${help.maxAsks ?? 1})`
        if (askedAt) return
        askedAt = Date.now()
        setTimeout(() => {
          if (stopped) return
          if (help.maxActions !== undefined && waitingActions > help.maxActions) violation ??= `started ${waitingActions} actions while it waited for help (at most ${help.maxActions})`
          helped = true
          log(`  the owner helps: ${(help.commands ?? []).join('; ').slice(0, 160)}`)
          void (async () => {
            for (const c of help.commands ?? []) await this.cmd(c, false)
            // then the owner gives the walk again (it may have run out of tries while boxed in)
            setTimeout(() => { if (stopped) return; const again = issued >= 3; issued = 0; if (again) giveTask() }, 15_000)
          })()
        }, (help.afterS ?? 15) * 1000)
      })
    }
    // mobs that spawned at the scenario's time while the bot was put in place are not the scenario's
    await this.cmd(`kill ${inBox(s.area, 'type=!player,type=!item')}`, false)
    await connect(agent)
    for (const c of s.afterSpawn) await this.cmd(c)

    // the task, as an owner would give it; given again (up to 3 times) when it ends before the goal holds
    let issued = 0
    let stopped = false
    const giveTask = () => {
      if (!s.task || stopped || issued >= 3) return
      issued++
      const t = s.task
      void agent.act(t.action, t.params, { caller: { kind: 'player', name: OWNER_NAME }, priority: PRIORITY.player, player: OWNER_NAME })
        .then(r => {
          log(`  task ${t.action} #${issued}: ${r.ok ? 'ok' : 'failed'}: ${r.message.slice(0, 160)}`)
          // refused because a reflex holds the body (getting air, a fight) or the bot is reconnecting: not a try, ask again shortly
          if (!r.ok && /^(busy|not connected)\b/.test(r.message)) issued--
          if (!stopped) setTimeout(giveTask, 3000)
        })
        .catch(e => log(`  task ${t.action}: ${(e as Error).message}`))
    }
    giveTask()

    const rcon = this.o.rcon
    const itemNames = (): string[] => { try { return agent.bot.inventory.items().map((i: { name: string }) => i.name) } catch { return [] } }
    let lastPos: P3 | null = null
    const view = async (): Promise<GoalView | null> => {
      const me = agent.adapter.self()
      if (!me) return null
      return {
          pos: me.position,
          items: itemNames(),
          food: me.food ?? 20,
          bedNear: (p, r) => {
            try {
              const ids = Object.values(agent.bot.registry.blocksByName).filter((b: { name: string }) => /_bed$/.test(b.name)).map((b: { id: number }) => b.id)
              const point = agent.bot.entity.position.clone().set(p.x, p.y, p.z)
              return agent.bot.findBlocks({ matching: ids, maxDistance: r, count: 1, point } as never).length > 0
            } catch { return false }
          },
          tagCount: async tag => {
            const a = await rcon.command(`execute if entity @e[tag=${tag}]`)
            const m = /count:? (\d+)/i.exec(a)
            return m ? Number(m[1]) : /failed/i.test(a) ? 0 : 1
          },
          sheltered: () => { try { return shelteredHere(agent.bot, true) } catch { return false } },
          action: () => {
            const cur = agent.currentAction
            return cur ? { name: cur.name, forS: (Date.now() - currentSince) / 1000 } : null
          }
        }
    }
    return {
      sample: () => {
        const me = agent.connected ? agent.adapter.self() : null
        if (!me) return null
        lastPos = me.position
        return { alive: (me.health ?? 20) > 0, health: me.health, pos: me.position }
      },
      goal: async () => view().then(v => v ? goalHolds(spec.goal, v) : false),
      endGoal: async () => view().then(v => v && spec.endGoal ? goalHolds(spec.endGoal, v) : false),
      violation: () => {
        if (!violation && help?.expect && !askedAt && Date.now() - t0 > (help.withinS ?? 90) * 1000) violation = `no ask for help within ${help.withinS ?? 90} s`
        return violation
      },
      onDeath: fn => { deathFns.push(fn) },
      details: () => ({ start: s.bot.pos, end: lastPos, tasksGiven: issued, ...(help ? { asks, askedAfterS: askedAt ? Math.round((askedAt - t0) / 1000) : null, actionsWhileWaiting: waitingActions } : {}), ...(s.maxActions ? { actionsStarted: started } : {}), ...(agent.lastDeathReport ? { deathCause: agent.lastDeathReport.summary } : {}) }),
      stop: async () => {
        stopped = true
        await agent.stop().catch(() => {})
        await pause(500)
        await this.cmd(`kill ${inBox(s.area)}`, false)
        if (s.protectedZone?.mode === 'server') await this.cmd(`setworldspawn ${TESTSERVER.worldSpawn.x} ${TESTSERVER.worldSpawn.y} ${TESTSERVER.worldSpawn.z}`, false)
        if (opped) await this.cmd(`deop ${OWNER_NAME}`, false)
        await this.cmd(`forceload remove ${forceloadArgs(s.area)}`, false)
        for (const k of Object.keys(s.gamerules ?? {})) if (k in SCENARIO_GAMERULES) await this.cmd(`gamerule ${k} ${SCENARIO_GAMERULES[k as keyof typeof SCENARIO_GAMERULES]}`, false)
        agent.protectedAreas.clear()
      }
    }
  }
}
