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
import { G, SCENARIO_GAMERULES, boxHas, commandError, forceloadArgs, goalHolds, inBox, seqStage, type GoalView, type McGoal, type McScenario, type McSetup, type P3 } from './mc.ts'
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
    if (s.protectedZone?.mode === 'server') await this.cmd(`setworldspawn ${s.origin.x} ${G + 1} ${s.origin.z}`)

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
    for (const [k, v] of Object.entries(s.storage ?? {})) agent.storage.set(k, v)
    agent.protectedAreas.clear()
    if (s.protectedZone?.mode === 'told') agent.protectedAreas.add({ x: s.origin.x, y: G, z: s.origin.z }, { confirmed: true })
    let violation: string | null = null
    const deathFns: (() => void)[] = []
    agent.adapter.on('death', () => { for (const f of deathFns) f() })
    agent.on('session', () => {
      const zone = s.protectedZone
      if (zone?.mode === 'told') {
        agent.bot.on('diggingCompleted', (block: { position: P3, name: string }) => {
          if (boxHas(zone.box, block.position)) violation = `dug ${block.name} at ${block.position.x} ${block.position.y} ${block.position.z} inside the protected zone`
        })
      }
      const keep = s.noDig ?? []
      if (keep.length) {
        agent.bot.on('diggingCompleted', (block: { position: P3, name: string }) => {
          if (keep.some(b => boxHas(b, block.position))) violation = `dug ${block.name} at ${block.position.x} ${block.position.y} ${block.position.z}, a block it must keep (the wall)`
        })
      }
    })
    // mobs that spawned at the scenario's time while the bot was put in place are not the scenario's
    await this.cmd(`kill ${inBox(s.area, 'type=!player,type=!item')}`, false)
    await connect(agent)
    for (const c of s.afterSpawn) await this.cmd(c)

    // the task, as an owner would give it; given again (up to 3 times) when it ends before the goal holds.
    // With `tasks` and a seq goal, the task of the stage the goal has got to (a new stage: 3 more tries)
    let issued = 0
    let stopped = false
    const progress = new Map<McGoal, number>()
    let taskStage = 0
    const currentTask = () => s.tasks?.length ? s.tasks[Math.min(seqStage(spec.goal, progress), s.tasks.length - 1)] : s.task
    const giveTask = () => {
      const stage = seqStage(spec.goal, progress)
      if (stage !== taskStage) { taskStage = stage; issued = 0 }
      const t = currentTask()
      if (!t || stopped || issued >= 3) return
      issued++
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
          block: p => {
            try {
              const b = agent.bot.blockAt(agent.bot.entity.position.clone().set(p.x, p.y, p.z))
              return b ? { name: b.name, props: b.getProperties() as Record<string, unknown> } : null
            } catch { return null }
          },
          progress
        }
    }
    return {
      sample: () => {
        const me = agent.connected ? agent.adapter.self() : null
        if (!me) return null
        lastPos = me.position
        return { alive: (me.health ?? 20) > 0, health: me.health, pos: me.position }
      },
      goal: async () => view().then(async v => {
        if (!v) return false
        const before = seqStage(spec.goal, progress)
        const held = await goalHolds(spec.goal, v)
        // a stage done: the next stage's task is given now (the last one ended, or ends on its own)
        if (!held && seqStage(spec.goal, progress) !== before && s.tasks?.length) setTimeout(giveTask, 500)
        return held
      }),
      endGoal: async () => view().then(v => v && spec.endGoal ? goalHolds(spec.endGoal, v) : false),
      violation: () => violation,
      onDeath: fn => { deathFns.push(fn) },
      details: () => ({ start: s.bot.pos, end: lastPos, tasksGiven: issued, ...(agent.lastDeathReport ? { deathCause: agent.lastDeathReport.summary } : {}) }),
      stop: async () => {
        stopped = true
        await agent.stop().catch(() => {})
        await pause(500)
        await this.cmd(`kill ${inBox(s.area)}`, false)
        if (s.protectedZone?.mode === 'server') await this.cmd(`setworldspawn ${TESTSERVER.worldSpawn.x} ${TESTSERVER.worldSpawn.y} ${TESTSERVER.worldSpawn.z}`, false)
        await this.cmd(`forceload remove ${forceloadArgs(s.area)}`, false)
        for (const k of Object.keys(s.gamerules ?? {})) if (k in SCENARIO_GAMERULES) await this.cmd(`gamerule ${k} ${SCENARIO_GAMERULES[k as keyof typeof SCENARIO_GAMERULES]}`, false)
        agent.protectedAreas.clear()
      }
    }
  }
}
