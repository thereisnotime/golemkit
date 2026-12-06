// The Minecraft Java adapter: one Mineflayer bot per session, with the pathfinder, the skills'
// plugins, the server platform (NeoForge handshake, registries) and the journal capture. The
// Agent (src/core/agent.ts) keeps the action lock, chat queue, storage and brains, and talks to
// this through the GameAdapter interface.
import mineflayer, { type Bot } from 'mineflayer'
import pf from 'mineflayer-pathfinder'
import type {
  GameAdapter, AdapterEvents, AdapterConnectOptions, Capability, Observation, SelfState, Pos,
  SeenEntity, InventoryStack, WorldTime
} from '../../core/adapter.ts'
import type { CalmFacts } from '../../core/reload/quiet.ts'
import { KNOWN_CAPABILITIES } from '../../core/adapter.ts'
import type { Agent } from '../../core/agent.ts'
import type { Logger } from '../../core/log.ts'
import { getPath } from '../../core/toggles.ts'
import type { PlatformContext, ServerPlatform } from './platform.ts'
import { platformFor } from './platforms/index.ts'
import { fmtPos, itemName, gameModeNote, isHostile, bindTravelSettings } from './helpers.ts'
import { travelWaterSettings } from '../../skills/travelWaterPlan.ts'
import { watchRefusedDigs } from './refusals.ts'
import { holdStill, fidget } from './humanize.ts'
import { inDanger, deathStepExclusion } from './danger.ts'
import { JournalCapture } from './journal-capture.ts'
import { watchDeaths } from './deaths.ts'
import { waterStepExclusion, trackOwnAir, headInWater } from './air.ts'
import { LIQUID_COST } from '../../skills/airPlan.ts'
import { hazardStepExclusion } from '../../skills/hazard.ts'
import { sprintAllowed, sprintAbove } from '../../skills/sprintPlan.ts'
import { resolveViewDistance, viewDistanceChunks } from './viewDistance.ts'
import { protectFromPathing } from './noBreak.ts'
import { watchRespawn } from './respawn.ts'
import './types.ts'

type EventName = keyof AdapterEvents
interface Sub {
  event: EventName
  fn: (...args: any[]) => void
  /** listeners on the current bot, to detach */
  offs: (() => void)[]
}

export class MinecraftJavaAdapter implements GameAdapter {
  readonly game = 'minecraft-java'
  readonly capabilities = new Set<Capability>(KNOWN_CAPABILITIES.filter(c => c !== 'mods'))
  private agent!: Agent
  private platform!: ServerPlatform
  private platformLog!: Logger
  private capture!: JournalCapture
  private bot: Bot | null = null
  private spawned = false
  private sessionCleanups: (() => void)[] = []
  private readonly subs: Sub[] = []
  private readonly spawnFns = new Set<() => void>()

  attach (agent: Agent): void {
    this.agent = agent
    this.platform = platformFor(agent.server)
    for (const c of this.platform.capabilities) this.capabilities.add(c)
    this.platformLog = agent.log.child(this.platform.name)
    this.capture = new JournalCapture(agent, agent.journal)
  }

  get client (): Bot | null {
    return this.bot
  }

  get connected (): boolean {
    return this.spawned && !!this.bot?.entity
  }

  start (): void {
    this.platform.install?.({ server: this.agent.server, settings: this.agent.settings, log: this.platformLog })
  }

  // ---------------------------------------------------------------- session

  async connect (opts: AdapterConnectOptions): Promise<void> {
    const agent = this.agent
    const server = agent.server
    const more = this.platform.describe?.()
    agent.log.info(`connecting to ${server.host}:${server.port} (${server.auth})${more ? `, ${more}` : ''}`)
    const bot = mineflayer.createBot({
      host: server.host,
      port: server.port,
      username: opts.username,
      auth: server.auth,
      version: server.version,
      profilesFolder: '.auth',
      checkTimeoutInterval: 60_000,
      hideErrors: true,
      viewDistance: resolveViewDistance(getPath(agent.settings, 'world.viewDistance')) as any
    })
    for (const s of this.subs) { for (const off of s.offs) off(); s.offs = [] }
    this.bot = bot
    this.spawned = false
    this.sessionCleanups = []
    const ctx: PlatformContext = {
      server,
      settings: agent.settings,
      log: this.platformLog,
      end: (reason, detail) => { if (this.bot === bot) for (const s of this.subs.filter(x => x.event === 'end')) s.fn(reason, detail) }
    }

    this.platform.attach?.(bot, ctx)
    // mineflayer-pathfinder calls removeAllListeners('diggingCompleted', fn) to remove fn; Node
    // ignores the second argument and dropped every dig listener, the refusal watcher's among them
    // (refused digs went unseen in spawn protection). Remove only the listener it names.
    const removeAll = bot.removeAllListeners.bind(bot)
    bot.removeAllListeners = ((event?: string | symbol, fn?: unknown) => typeof fn === 'function' && event !== undefined ? bot.off(event as never, fn as never) : removeAll(event as never)) as typeof bot.removeAllListeners
    bot.loadPlugin(pf.pathfinder)
    const loaded = new Set<unknown>()
    for (const skill of agent.definition.skills) {
      for (const plugin of skill.plugins ?? []) {
        if (!loaded.has(plugin)) { loaded.add(plugin); bot.loadPlugin(plugin as any) }
      }
    }
    this.platform.afterPlugins?.(bot, { ...ctx, settings: agent.settings })
    // mineflayer copies every entity's air into bot.oxygenLevel; keep the bot's own (air.ts)
    this.sessionCleanups.push(trackOwnAir(bot))
    // off the death screen, also when it logs in dead (respawn.ts, settings.respawn)
    this.sessionCleanups.push(watchRespawn(bot, {
      log: agent.log,
      settings: () => getPath(agent.settings, 'respawn'),
      reconnect: (why) => { if (this.bot === bot) { try { bot.quit(why) } catch {} } }
    }))
    // long trips across water: how fast water gets dearer after air breaks (settings.travel, travelWaterPlan.ts)
    bindTravelSettings(bot, () => travelWaterSettings(getPath(agent.settings, 'travel')))
    bot.once('login', () => this.platform.onLogin?.(bot, { ...ctx, settings: agent.settings }))

    bot.once('spawn', () => {
      this.spawned = true
      agent.log.info(`spawned at ${fmtPos(bot.entity.position)} (${bot.game.dimension}, ${bot.game.gameMode})`)
      const moves = new pf.Movements(bot)
      moves.canDig = agent.canDig
      moves.allow1by1towers = false
      moves.allowSprinting = true // explicit: travel sprints
      moves.allowParkour = true
      // Never plan long drops into water (the default allows any height): Pax died falling 32 blocks
      // into a ravine pool. Normal max drop (4) still applies.
      ;(moves as { infiniteLiquidDropdownDistance?: boolean }).infiniteLiquidDropdownDistance = false
      moves.exclusionAreasBreak.push(agent.protectedAreas.breakCost)
      // never tunnel through beds, storage, workstations, doors, torches or farmland (noBreak.ts)
      protectFromPathing(bot, moves)
      // Keep out of water when a dry path exists, and out from under ice above all: Pax drowned
      // under the frozen lake by its home on the way to its pantry (skills/airPlan.ts).
      ;(moves as { liquidCost?: number }).liquidCost = LIQUID_COST
      moves.exclusionAreasStep.push(waterStepExclusion(bot) as any)
      // powder snow (no collision box: the pathfinder sees air), fire, magma, cactus, cobwebs:
      // walk round them (hazardPlan.ts; Pax fled into powder snow and froze)
      moves.exclusionAreasStep.push(hazardStepExclusion(bot) as any)
      // around the spot of a recent death, not back through it (settings.deathSpots)
      moves.exclusionAreasStep.push(deathStepExclusion(agent as never) as any)
      bot.pathfinder.setMovements(moves)
      this.applyPathfinderSettings(bot)
      // walk, don't sprint, when food is low (sprintPlan.ts, settings pathfinder.sprintAbove)
      const sprintByFood = () => {
        const mv = (bot.pathfinder as any).movements
        if (mv) mv.allowSprinting = sprintAllowed(bot.food, sprintAbove(getPath(agent.settings, 'pathfinder.sprintAbove')))
      }
      sprintByFood()
      bot.on('health', sprintByFood)
      this.sessionCleanups.push(() => bot.off('health', sprintByFood))
      this.sessionCleanups.push(watchRefusedDigs(bot, (pos) => agent.markProtected(pos), (pos) => agent.markAllowed(pos)))
      try { this.sessionCleanups.push(this.capture.session(bot)) } catch (e) { agent.log.warn(`journal: ${(e as Error).message}`) }
      for (const fn of [...this.spawnFns]) fn()
    })
    // before the agent's listeners: the action holding the body is still set at the death event
    const unwatch = watchDeaths(bot, agent, r => {
      if (this.bot !== bot) return
      for (const s of this.subs.filter(x => x.event === 'deathCause')) { try { s.fn(r) } catch (e) { agent.log.warn(`deathCause: ${(e as Error).message}`) } }
    })
    bot.once('end', unwatch)
    for (const s of this.subs) this.bind(s, bot)
  }

  endSession (): void {
    for (const c of this.sessionCleanups.reverse()) { try { c() } catch {} }
    this.sessionCleanups = []
    const bot = this.bot
    try { bot?.quit() } catch {}
    this.bot = null
    this.spawned = false
  }

  async disconnect (): Promise<void> {
    this.bot?.quit()
  }

  // ---------------------------------------------------------------- events

  on<E extends EventName> (event: E, fn: AdapterEvents[E]): void {
    if (event === 'spawn') { this.spawnFns.add(fn as () => void); return }
    const s: Sub = { event, fn: fn as (...a: any[]) => void, offs: [] }
    this.subs.push(s)
    if (this.bot) this.bind(s, this.bot)
  }

  off<E extends EventName> (event: E, fn: AdapterEvents[E]): void {
    if (event === 'spawn') { this.spawnFns.delete(fn as () => void); return }
    const i = this.subs.findIndex(s => s.event === event && s.fn === fn)
    if (i < 0) return
    for (const off of this.subs[i]!.offs) off()
    this.subs.splice(i, 1)
  }

  /** Puts one subscription on the bot as Mineflayer listeners (so it keeps its place among the bot's other listeners). */
  private bind (s: Sub, bot: Bot): void {
    const fn = s.fn
    const add = (ev: string, l: (...a: any[]) => void) => {
      bot.on(ev as any, l)
      s.offs.push(() => bot.off(ev as any, l))
    }
    switch (s.event) {
      case 'chat':
        add('chat', (u: string, m: string) => { if (u !== bot.username) fn(u, m, false) })
        add('whisper', (u: string, m: string) => { if (u !== bot.username) fn(u, m, true) })
        break
      case 'serverMessage': add('messagestr', (m: string, position: string) => { if (position !== 'chat') fn(m, position) }); break
      case 'hurt': add('entityHurt', (e: unknown) => { if (e === bot.entity) fn(bot.health) }); break
      case 'health': add('health', () => fn(bot.health, bot.food)); break
      case 'death': add('death', () => fn()); break
      case 'deathCause': break // emitted by watchDeaths (connect)
      case 'respawn': add('spawn', () => fn()); break
      case 'playerJoined': add('playerJoined', (p: { username: string }) => { if (p.username !== bot.username) fn(p.username) }); break
      case 'playerLeft': add('playerLeft', (p: { username: string }) => { if (p.username !== bot.username) fn(p.username) }); break
      case 'gameMode': {
        let last = bot.game?.gameMode
        add('game', () => {
          if (bot.game.gameMode === last) return
          const previous = last
          last = bot.game.gameMode
          fn(last, previous)
        })
        break
      }
      case 'kicked': add('kicked', (reason: unknown) => fn(typeof reason === 'string' ? reason : JSON.stringify(reason))); break
      case 'error': add('error', (e: Error) => fn(e)); break
      case 'end': add('end', (why: string) => fn('ended', why)); break
    }
  }

  // ---------------------------------------------------------------- what the bot sees

  self (): SelfState | null {
    const bot = this.bot
    if (!this.spawned || !bot?.entity) return null
    return {
      username: bot.username,
      position: bot.entity.position,
      health: bot.health,
      food: bot.food,
      heldItem: bot.heldItem ? itemName(bot.heldItem) : null,
      sleeping: !!bot.isSleeping,
      game: {
        dimension: bot.game?.dimension,
        // World spawn (compass target); context packs use it for "don't dig near spawn" rules.
        spawnPoint: bot.spawnPoint ? fmtPos(bot.spawnPoint) : null,
        gameMode: bot.game?.gameMode,
        gameModeNote: gameModeNote(bot.game?.gameMode)
      }
    }
  }

  observe (): Observation | null {
    const self = this.self()
    const bot = this.bot
    if (!self || !bot) return null
    const pos = bot.entity.position
    const nearby = Object.values(bot.entities)
      .filter(e => e !== bot.entity && e.position.distanceTo(pos) < 24)
      .sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos))
      .slice(0, 12)
      .map(e => ({
        name: (e.type === 'player' ? e.username : (e.name ?? 'unknown')) as string,
        type: e.type,
        distance: e.position.distanceTo(pos),
        position: e.position
      }))
    const inventory: Record<string, number> = {}
    for (const i of bot.inventory.items()) inventory[itemName(i)] = (inventory[itemName(i)] ?? 0) + i.count
    return {
      version: 1,
      game: this.game,
      self,
      time: { timeOfDay: bot.time.timeOfDay, isDay: bot.time.timeOfDay < 13000 || bot.time.timeOfDay > 23000 },
      players: Object.keys(bot.players).filter(p => p !== bot.username),
      nearby,
      inventory
    }
  }

  entities (): SeenEntity[] {
    const bot = this.bot
    const pos = bot?.entity?.position
    if (!bot || !pos) return []
    const out: SeenEntity[] = []
    for (const e of Object.values(bot.entities ?? {})) {
      if (e === bot.entity || !e.position) continue
      out.push({ id: e.id, name: e.name ?? '', type: e.type, ...(e.username ? { username: e.username } : {}), position: e.position, distance: e.position.distanceTo(pos), hostile: isHostile(e) })
    }
    return out
  }

  inventory (): { items: InventoryStack[], slots: number } {
    const inv = this.bot?.inventory
    if (!inv) return { items: [], slots: 36 }
    const foods = (this.bot!.registry as any)?.foodsByName ?? {}
    return {
      items: inv.items().map(i => ({ name: i.name, label: itemName(i), count: i.count, food: !!foods[i.name] })),
      slots: inv.inventoryEnd - inv.inventoryStart || 36
    }
  }

  time (): WorldTime | null {
    const t = this.bot?.time
    if (!t) return null
    const timeOfDay = t.timeOfDay ?? 0
    const storm = (this.bot as any).thunderState > 0
    const cycle = (t as { doDaylightCycle?: boolean | null }).doDaylightCycle
    return { timeOfDay, day: t.day, isDay: timeOfDay < 13000 || timeOfDay > 23000, isNight: storm || (timeOfDay >= 12542 && timeOfDay <= 23459), ...(typeof cycle === 'boolean' ? { frozen: !cycle } : {}) }
  }

  players (): string[] {
    return Object.keys(this.bot?.players ?? {})
  }

  playerPosition (name: string): Pos | null {
    return this.bot?.players?.[name]?.entity?.position ?? null
  }

  inDanger (): boolean {
    return !!this.bot && inDanger(this.bot)
  }

  calm (): CalmFacts | null {
    const bot = this.bot
    const me = bot?.entity as (Bot['entity'] & { isInWater?: boolean, isInLava?: boolean, isInWeb?: boolean, metadata?: unknown[] }) | undefined
    if (!bot || !me?.position) return null
    let hostilesNear = 0
    for (const e of Object.values(bot.entities ?? {})) {
      if (e !== me && e.position && isHostile(e) && e.position.distanceTo(me.position) <= 10) hostilesNear++
    }
    const flags = typeof me.metadata?.[0] === 'number' ? me.metadata[0] as number : 0
    let submerged = false
    try { submerged = headInWater(bot) } catch {}
    return {
      airborne: !me.onGround && !me.isInWater && !me.isInLava && !me.isInWeb && !(bot as unknown as { entity: { isCollidedHorizontally?: boolean } }).entity.isCollidedHorizontally,
      submerged,
      burning: !!me.isInLava || (flags & 0x01) !== 0,
      hostilesNear,
      invulnerable: bot.game?.gameMode === 'creative' || bot.game?.gameMode === 'spectator'
    }
  }

  memStats (): Record<string, number> {
    const bot = this.bot
    if (!bot) return { session: 0 }
    const listeners = (em: { eventNames (): (string | symbol)[], listenerCount (e: string | symbol): number } | undefined): number =>
      em ? em.eventNames().reduce((n, e) => n + em.listenerCount(e), 0) : 0
    const columns = (bot.world as unknown as { async?: { columns?: Record<string, unknown> } })?.async?.columns
    return {
      chunks: columns ? Object.keys(columns).length : -1,
      viewDistance: viewDistanceChunks(bot.settings?.viewDistance) ?? -1,
      serverViewDistance: (bot.game as { serverViewDistance?: number })?.serverViewDistance ?? -1,
      entities: Object.keys(bot.entities ?? {}).length,
      players: Object.keys(bot.players ?? {}).length,
      botListeners: listeners(bot as unknown as Parameters<typeof listeners>[0]),
      clientListeners: listeners(bot._client as unknown as Parameters<typeof listeners>[0])
    }
  }

  // ---------------------------------------------------------------- chat and primitives

  chat (text: string, to?: string): Promise<void> {
    const bot = this.bot
    if (!bot) throw new Error('not connected')
    if (to) bot.whisper(to, text)
    else bot.chat(text)
    return Promise.resolve()
  }

  command (line: string): Promise<void> {
    const bot = this.bot
    if (!bot) throw new Error('not connected')
    // log what the server answers (system messages for 3 s): "Unknown or incomplete command",
    // "You don't have permission", "Set own game mode to Creative Mode"... A silent refusal was
    // invisible before (Gex sent /gamemode five times and nobody could tell why nothing changed).
    const onMsg = (msg: { toString (): string }, position?: string) => {
      if (position && position !== 'system' && position !== 'game_info') return
      const text = String(msg).trim()
      if (text) this.agent?.log?.info?.(`server reply to ${line.split(' ')[0]}: ${text.slice(0, 200)}`)
    }
    bot.on('message', onMsg as never)
    setTimeout(() => bot.off('message', onMsg as never), 3000)
    bot.chat(line)
    return Promise.resolve()
  }

  stopMotion (): void {
    this.bot?.pathfinder?.setGoal(null)
  }

  /**
   * Pathfinder planning budget. The library default (5 s) fails with "Took to long to decide
   * path" on a loaded machine, where each 40 ms think slice gets fewer ticks; 10 s by default,
   * `pathfinder.thinkTimeoutMs` in settings or live via config_set.
   */
  private applyPathfinderSettings (bot: any): void {
    const ms = Number(getPath(this.agent.settings, 'pathfinder.thinkTimeoutMs'))
    bot.pathfinder.thinkTimeout = Number.isFinite(ms) && ms >= 1000 ? ms : 10_000
  }

  settingsChanged (key: string): void {
    const bot = this.bot as any
    if (bot?.pathfinder?.movements && (key === 'canDig' || key === '*')) bot.pathfinder.movements.canDig = this.agent.canDig
    if (bot?.pathfinder && (key.startsWith('pathfinder') || key === '*')) this.applyPathfinderSettings(bot)
    if (this.spawned && bot?.setSettings && (key === 'world.viewDistance' || key === 'world' || key === '*')) {
      const vd = resolveViewDistance(getPath(this.agent.settings, 'world.viewDistance'))
      if (bot.settings?.viewDistance !== vd) { try { bot.setSettings({ viewDistance: vd }) } catch (e) { this.agent.log.warn(`viewDistance: ${(e as Error).message}`) } }
    }
  }

  worldSpawn (): { x: number, y: number, z: number } | null {
    const p = this.bot?.spawnPoint
    return p ? { x: p.x, y: p.y, z: p.z } : null
  }

  replan (): void {
    const bot = this.bot
    const goal = bot?.pathfinder?.goal
    if (bot && goal) bot.pathfinder.setMovements(bot.pathfinder.movements) // forces a re-plan with the new exclusion
  }

  holdStill (ms: number, speaker?: string): Promise<void> {
    const bot = this.bot!
    const target = speaker ? bot.players[speaker]?.entity : undefined
    const face = target ? target.position.offset(0, target.height ?? 1.6, 0) : undefined
    return holdStill(bot, ms, face)
  }

  fidget (): void {
    if (this.bot) fidget(this.bot)
  }

  isMoving (): boolean {
    return !!this.bot?.pathfinder?.isMoving?.()
  }
}

/** The adapter factory for Minecraft Java servers. */
export const minecraftJava = (): MinecraftJavaAdapter => new MinecraftJavaAdapter()
