// Reflexes: things the bot does on its own regardless of other brains: fight back when hit,
// eat when hungry. They run at reflex priority, so they briefly preempt everything else and
// long-running actions (follow, guard) resume afterwards.
// Mobs shooting at the bot get their own reflex (ranged_defense, skills/ranged.ts): it starts on
// an arrow or bolt on course for the bot, a hit from range, or a shooter in range looking at it,
// and picks shoot back / shield up / cover / back off by health and gear. It preempts whatever
// job runs (scouting for food, chopping), which resumes afterwards.
// Underground (settings.mining): at mining.retreatBelow health or with mining.retreatHostiles
// hostiles close, it climbs out (climb_out) instead of standing to fight, unless the safety
// planner would fight the mobs on it there; a melee mob right on it still gets fought (keepClimbing).
// Fight or get away is the safety planner's call (skills/safety.ts, safetyPlan.ts): when hit or
// with a mob close it scores fighting, running, going home, sheltering and taking cover against
// the mobs around, its health and gear, the night and the ground, and the reflex starts defend,
// retreat (which takes the planner's best escape route) or ranged_defense accordingly.
// Creepers have a watch of their own (every 250 ms, creeperPlan.creeperWatch): during any action
// a lit fuse in blast range is run from (or blocked with a shield), and one walking up is hit
// (defend) or baited (the creeper action), whatever else runs. Stuck in powder snow, fire or a
// cobweb for over a second, it steps out (leave_hazard), whatever runs.
import { defineBrain, PRIORITY, nearestHostile, isHostile, FLYING, needsSurvival, fmtPos, type ActionInfo, type ActionResult } from '../../../core/index.ts'
import { bestFood, isClimbingOut, keepClimbing, shelteredHere, surroundingsText, burnNeed } from '../../../skills/survival.ts'
import { situationHere, boxedHere } from '../../../skills/localMove.ts'
import { POCKET_REACH } from '../../../skills/localPlan.ts'
import { newStuckWatch, noteStuckResult, noteStuckSample, unstickDue, afterUnstick, unstickSettings, boxedCheckDue } from '../../../skills/unstickPlan.ts'
import { isRangedMob } from '../../../skills/weapons.ts'
import { threats, leftMobs } from '../../../skills/combat.ts'
import { stillLeft } from '../../../skills/tactics.ts'
import { creeperFuseLit, shieldDisabled } from '../../../skills/fight.ts'
import { creeperWatch } from '../../../skills/creeperPlan.ts'
import { creeperSettingsOf, litFor } from '../../../skills/creeper.ts'
import { safetyNow, readSituation, safetyOf, registerAgent, ESCAPES, noteSafetyOutcome } from '../../../skills/safety.ts'
import { retreatOption, type SafetyOption } from '../../../skills/safetyPlan.ts'
import { creeperHow } from '../../../skills/creeperPlan.ts'
import { stuckIn } from '../../../skills/hazard.ts'
import { isEscaping } from '../../../skills/escape.ts'
import { gearPlan, hasGearUpgrade } from '../../../skills/gear.ts'
import { escorting } from '../../../skills/bodyguard.ts'
import { rangedSituation, onRangedAlarm, noteUnexplainedHit } from '../../../skills/ranged.ts'
import { isShooter } from '../../../skills/ranged-plan.ts'
import { clutchInputs, extinguishInputs, hasWaterBucket, burning } from '../../../skills/clutch.ts'
import { totemSwap } from '../../../skills/techniques.ts'
import { pvpAllowed } from '../../../skills/defense.ts'
import { pvpCandidate, PVP_ACTIONS } from '../../../skills/pvp-actions.ts'
import { mayReplace } from '../../../skills/reflexPlan.ts'
import { airTrigger, airSettings } from '../../../skills/airPlan.ts'
import { headInWater, oxygen } from '../air.ts'
import { undergroundNow } from '../../../skills/mining.ts'
import { phantomSettings, phantomStep } from '../../../skills/phantomPlan.ts'
import { miningSettings, undergroundRetreat } from '../../../skills/minePlan.ts'

export interface ReflexOptions {
  selfDefense?: boolean
  autoEat?: boolean
  /** Eat when food drops below this. */
  eatBelow?: number
  /** React to mobs shooting at the bot (ranged_defense). Default true. */
  rangedDefense?: boolean
  /** Get air when drowning (the `air` action). Default true. */
  air?: boolean
  /** ...at or below this much air (of 20), earlier at low health. Default 10. */
  airBelow?: number
  /** After getting air: look for dry land this far out, blocks (12-128). Default 48. */
  airShoreRadius?: number
}

/** Actions the ranged reflex never interrupts. */
/** The actions stay_safe runs for a safety planner option. */
const SAFETY_OPTION_OF: Record<string, SafetyOption> = { shelter: 'shelter', go_home: 'go_home', flee: 'flee', sleep: 'sleep', eat: 'eat', defend: 'fight' }
/** The reflexes' actions as the safety options they carry out (ranged_defense is its cover). */
const REFLEX_OPTION_OF: Record<string, SafetyOption> = { ...SAFETY_OPTION_OF, ranged_defense: 'cover' }

const RANGED_KEEP = new Set(['creeper', 'ranged_defense', 'retreat', 'bunker', 'pillar', 'climb_out', 'eat', 'water_bucket', 'air', 'defend_player', 'pvp_engage', 'hunt_player'])

export const reflexes = (defaults: ReflexOptions = {}) => {
  const caller = { kind: 'reflex', name: 'reflexes' } as const

  return defineBrain({
    name: 'reflexes',
    session (agent, bot, scope) {
      // Profile `reflexes:` (settings.reflexes) overrides the variant's defaults. Read on every
      // use, so in-game changes (config_set reflexes.*) apply immediately.
      const cfg = () => {
        const o: ReflexOptions = { ...defaults, ...(agent.settings.reflexes as ReflexOptions | undefined) }
        return { selfDefense: o.selfDefense ?? true, autoEat: o.autoEat ?? true, eatBelow: o.eatBelow ?? 15, rangedDefense: o.rangedDefense ?? true, air: airSettings(o) }
      }
      registerAgent(bot, agent)
      let busy = false
      let gearTriedAt = 0
      const combatCfg = () => (agent.settings.combat ?? {}) as { autoArmor?: boolean, disengageToHeal?: boolean, totem?: boolean, waterClutch?: boolean }
      // ---- arbitration: one reflex holds the body for a while (reflexPlan.ts) ----
      let started = { name: '', at: 0, health: 20 }
      /** When it last lost health (0: not since the session started); the referee lets a player's command go first when calm. */
      let hurtAt = 0
      const meleeDist = (): number => {
        let d = Infinity
        for (const e of Object.values(bot.entities)) {
          if (e === bot.entity || !isHostile(e) || FLYING.has(e.name ?? '') || isRangedMob(e.name) || !e.position) continue
          d = Math.min(d, e.position.distanceTo(bot.entity.position))
        }
        return d
      }
      /** True when `next` may take the body now (and notes it as started). */
      const arbitrate = (next: string, urgent = false): boolean => {
        const cur = agent.currentAction
        const mine = !!cur && started.name === cur.name
        const why = mayReplace({
          current: cur?.name ?? null, currentIsReflex: cur?.caller.kind === 'reflex', sinceStartMs: mine ? Date.now() - started.at : Infinity,
          healthDrop: mine ? started.health - bot.health : 0, next, meleeDist: meleeDist(), urgent,
          currentIsPlayer: cur?.caller.kind === 'player', health: bot.health, hurtAgoMs: hurtAt ? Date.now() - hurtAt : Infinity
        })
        if (why) { agent.log.debug(`reflex ${next} held back: ${why}`); return false }
        started = { name: next, at: Date.now(), health: bot.health }
        return true
      }
      const reflex = async (action: string, force = false, params: Record<string, unknown> = {}) => {
        if (busy && !force) return
        if (!arbitrate(action)) return
        busy = true
        try { await agent.act(action, params, { caller, priority: PRIORITY.reflex }) } finally { busy = false }
      }

      // ---- totem: into the offhand the moment health gets low (gear_up runs beside the current action) ----
      let totemTriedAt = 0
      const totemCheck = (lethalFall = false) => {
        if (!needsSurvival(bot) || bot.currentWindow || !agent.getAction('gear_up') || Date.now() - totemTriedAt < 1000) return
        const off = bot.inventory.slots[45]?.name ?? null
        // on fire (shared flags bit 0): the totem goes in at 10 health instead of 8
        const onFire = burning(bot)
        if (!totemSwap({ enabled: combatCfg().totem !== false, hasTotem: bot.inventory.items().some(i => i.name === 'totem_of_undying'), offhand: off, health: bot.health, lethalFall, burning: onFire })) return
        totemTriedAt = Date.now()
        // danger: gear_up keeps the totem over a shield whatever the health
        void agent.act('gear_up', lethalFall || onFire ? { danger: true } : {}, { caller, priority: PRIORITY.reflex })
      }

      // ---- water bucket: a damaging fall (MLG clutch) or burning ----
      let fallStartY: number | null = null
      let waterBusy = false
      let fireTriedAt = 0
      const water = (params: Record<string, unknown>) => {
        if (waterBusy || !agent.getAction('water_bucket')) return
        waterBusy = true
        void agent.act('water_bucket', params, { caller, priority: PRIORITY.reflex }).finally(() => { waterBusy = false })
      }
      const onTick = () => {
        try {
          if (!bot.entity || bot.health <= 0 || !needsSurvival(bot)) { fallStartY = null; return }
          const e = bot.entity as any
          const y = bot.entity.position.y
          if (bot.entity.onGround || e.isInWater || e.isInLava || e.onClimbable) { fallStartY = y; return }
          if (fallStartY === null || y > fallStartY) fallStartY = y
          const enabled = combatCfg().waterClutch !== false
          if (bot.entity.velocity.y < -0.5 && !waterBusy) {
            const d = clutchInputs(bot, fallStartY, enabled && hasWaterBucket(bot))
            if (d.act !== 'none') water({ reason: 'fall', fallStartY })
            // a fall that kills without water: a totem in the offhand at least
            if (d.damage >= bot.health || (!hasWaterBucket(bot) && clutchInputs(bot, fallStartY, true).damage >= bot.health)) totemCheck(true)
          }
          if (enabled && Date.now() - fireTriedAt > 3000 && burning(bot) && extinguishInputs(bot, true)) { fireTriedAt = Date.now(); water({ reason: 'fire' }) }
        } catch {}
      }
      scope.on(bot, 'physicsTick', onTick)

      // ---- air: head under water and the air running low (airPlan.ts). Before anything else:
      // Pax drowned under the frozen lake by its home while eat and prepare_trip took turns. ----
      let airBusy = false
      const airCheck = () => {
        if (airBusy || !bot.entity || bot.health <= 0 || !needsSurvival(bot) || !agent.getAction('air')) return
        if (agent.currentAction?.name === 'air') return
        const why = airTrigger({ settings: cfg().air, headInWater: headInWater(bot), oxygen: oxygen(bot), health: bot.health })
        if (!why || !arbitrate('air')) return
        airBusy = true
        agent.log.info(`out of air: ${why}, stopping ${agent.currentAction?.name ?? 'nothing'} to get air`)
        void agent.act('air', {}, { caller, priority: PRIORITY.reflex }).finally(() => { airBusy = false })
      }
      scope.interval(() => { try { airCheck() } catch {} }, 250)

      // ---- PvP (combat.pvp defend or above): fight back a player who hits the bot or the player it guards ----
      let pvpBusy = false
      const onPlayerHit = (entity: any, source: any) => {
        if (!source || source.type !== 'player' || source === bot.entity || pvpBusy || !cfg().selfDefense) return
        const who = source.username as string | undefined
        if (!who) return
        const guarded = escorting(agent)
        const victimMe = entity === bot.entity
        if (!victimMe && !(guarded && entity?.username?.toLowerCase() === guarded.toLowerCase())) return
        if (pvpAllowed(agent, bot, who)) return
        if (PVP_ACTIONS.has(agent.currentAction?.name ?? '') || !agent.getAction('defend_player') || !arbitrate('defend_player')) return
        pvpBusy = true
        setImmediate(() => {
          void agent.act('defend_player', guarded ? { player: who, protect: guarded } : { player: who }, { caller, priority: PRIORITY.reflex })
            .finally(() => { pvpBusy = false })
        })
      }
      scope.on(bot, 'entityHurt', onPlayerHit)

      // ---- PvP (combat.pvp revenge/targets/all): engage an allowed player in range (policy in pvp.ts) ----
      let engaging = false
      const pvpBusyActions = new Set([...PVP_ACTIONS, 'creeper', 'retreat', 'bunker', 'pillar', 'climb_out', 'eat', 'water_bucket', 'air', 'ranged_defense'])
      scope.interval(() => {
        try {
          if (engaging || pvpBusy || !bot.entity || bot.health <= 0 || !needsSurvival(bot) || !agent.getAction('pvp_engage')) return
          if (pvpBusyActions.has(agent.currentAction?.name ?? '')) return
          const pick = pvpCandidate(agent, bot)
          if (!pick || !arbitrate('pvp_engage')) return
          engaging = true
          agent.log.info(`pvp: engaging ${pick.player} (${pick.why}, ${pick.dist.toFixed(0)} blocks)`)
          void agent.act('pvp_engage', { player: pick.player }, { caller, priority: PRIORITY.reflex }).finally(() => { engaging = false })
        } catch {}
      }, 500)

      // what the safety planner says about the mobs around (cached 250 ms)
      const plan = () => safetyNow(bot, agent)
      const standing = () => plan().option === 'fight'
      /**
       * The running action is the safety planner's own pick and it still picks it (with the usual
       * stick for the option already running): leave it be. Seen in the scenarios: stay_safe was
       * digging in at night, a zombie came within 4, the defend reflex stopped the dig half done
       * and the bot died in its own unsealed hole.
       */
      const plannerRunning = (cur: string): boolean => {
        const opt = SAFETY_OPTION_OF[cur]
        return !!opt && safetyNow(bot, agent, { current: opt }).option === opt
      }
      /** Start what the plan says about the mobs around; false when it says nothing to do. */
      const follow = (cur: string): boolean => {
        const d = plan()
        if (ESCAPES.has(d.option)) {
          if (cur !== 'retreat' && agent.getAction('retreat')) { agent.log.debug(`reflex: ${d.why}`); void reflex('retreat') }
          return true
        }
        if (d.option === 'cover' && cfg().rangedDefense && agent.getAction('ranged_defense')) {
          if (cur !== 'ranged_defense' && !(cur === 'protect' && bot.health > 6)) { rangedTriedAt = Date.now(); void reflex('ranged_defense', true) }
          return true
        }
        return false
      }

      // Climbing out of a cave (climb_out, or goto starting underground): going on up beats
      // stopping to fight unless a melee mob is right on us (keepClimbing). Fighting underground
      // and chasing archers through caves is how a climb got cancelled and the bot died.
      const climbingAway = (mob: any) => {
        if (!mob || !isClimbingOut(bot)) return false
        const p = bot.entity.position
        const q = mob.position
        return keepClimbing({ dist: Math.hypot(q.x - p.x, q.z - p.z), dy: q.y - p.y, ranged: isRangedMob(mob.name) || FLYING.has(mob.name ?? ''), creeper: mob.name === 'creeper' })
      }

      // ---- underground and losing: climb out instead of standing to fight ----
      let climbTriedAt = 0
      let escaping = false
      const undergroundEscape = (): boolean => {
        if (!cfg().selfDefense || !needsSurvival(bot) || !bot.entity || bot.health <= 0 || escaping) return false
        const cur = agent.currentAction?.name ?? ''
        if (cur === 'climb_out' || cur === 'bunker' || cur === 'water_bucket' || isClimbingOut(bot) || !agent.getAction('climb_out') || !agent.canDig) return false
        if (Date.now() - climbTriedAt < 15_000) return false
        const s = miningSettings(agent.settings.mining)
        if (!s.safe) return false
        const u = undergroundNow(bot, s)
        const why = undergroundRetreat({ ...u, health: bot.health }, s)
        if (!why) return false
        // zombies on it: climbing turns its back on them all the way up; fight them where it is
        if (!/air/.test(why) && nearestHostile(bot, bot.entity.position, 4) && standing()) return false
        if (!arbitrate('climb_out')) return false
        climbTriedAt = Date.now()
        escaping = true
        agent.log.info(`underground retreat: ${why}, climbing out`)
        void agent.act('climb_out', {}, { caller, priority: PRIORITY.reflex }).finally(() => { escaping = false })
        return true
      }

      // ---- ranged: something is shooting at us ----
      let rangedTriedAt = 0
      const rangedCheck = () => {
        const c = cfg()
        if (!c.selfDefense || !c.rangedDefense || !needsSurvival(bot) || !bot.entity || bot.health <= 0) return
        if (!agent.getAction('ranged_defense') || Date.now() - rangedTriedAt < 1500) return
        const cur = agent.currentAction?.name ?? ''
        if (RANGED_KEEP.has(cur) || isEscaping(bot)) return
        const s = rangedSituation(bot)
        if (!s.active.length || !(s.underFire || s.aimed)) return
        if (climbingAway(s.active[0]!.e)) return
        // the safety planner would hide (cover) or get away from them
        const d = plan()
        const mustHide = d.option === 'cover' || ESCAPES.has(d.option)
        // a fight already running (defend, attack) goes for archers itself; only take over to hide
        if ((cur === 'defend' || cur === 'attack') && !mustHide) return
        // a melee mob on us: defend deals with it first (it ranks archers with a shot right after);
        // hiding behind cover with a zombie on it is free hits (Pax lost 13 health that way)
        const melee = nearestHostile(bot, bot.entity.position, 3)
        if (melee && !isShooter(melee.name, (melee as any).heldItem?.name) && d.option !== 'cover') return
        // a bodyguard fights archers for its player; take over only when it is about to die
        if (cur === 'protect' && bot.health > 6) return
        rangedTriedAt = Date.now()
        void reflex('ranged_defense', true)
      }
      const unalarm = onRangedAlarm(bot, () => setImmediate(() => { try { rangedCheck() } catch {} }))
      scope.interval(() => { try { rangedCheck() } catch {} }, 500)

      const onHurt = (entity: any) => {
        if (!cfg().selfDefense || entity !== bot.entity || !needsSurvival(bot)) return
        // next tick: the combat skill notes who hit us first (neutral mobs count only then)
        setImmediate(() => { try { onHurtNow() } catch {} })
      }
      const onHurtNow = () => {
        // Flyers (phantoms) hit and climb away, so look further for them; archers shoot from afar.
        const mob = threats(bot, 20)[0] ?? nearestHostile(bot, bot.entity.position, 8) ??
          bot.nearestEntity((e: any) => isHostile(e) && FLYING.has(e.name ?? '') && e.position.distanceTo(bot.entity.position) < 20)
        if (!mob) return
        const cur = agent.currentAction?.name
        if (cur === 'bunker' || cur === 'shelter' || cur === 'creeper' || PVP_ACTIONS.has(cur ?? '') || cur === 'water_bucket' || cur === 'air' || isEscaping(bot)) return
        if (plannerRunning(cur ?? '')) return
        if (climbingAway(mob)) return
        if (undergroundEscape()) return
        // a shooter out of reach: the ranged reflex picks shoot back / shield / cover / back off by health and gear
        const shooter = cfg().rangedDefense && isShooter(mob.name, mob.heldItem?.name) && mob.position.distanceTo(bot.entity.position) > 4 && agent.getAction('ranged_defense')
        if (follow(cur ?? '')) return
        if (shooter) {
          if (cur !== 'ranged_defense' && !(cur === 'protect' && bot.health > 6)) { rangedTriedAt = Date.now(); void reflex('ranged_defense', true) }
          return
        }
        // protect (bodyguard) fights for itself and picks targets around the player: don't take over
        if (cur === 'defend' || cur === 'attack' || cur === 'retreat' || cur === 'protect') return
        void reflex('defend')
      }
      scope.on(bot, 'entityHurt', onHurt)
      // Health going down is a hit too. entityHurt for our own entity was seen missing after a
      // respawn (the bot stood idle for 5 s while two mobs hit it), so this is the backstop.
      let lastHealth = bot.health
      let lastDropAt = 0
      const onHealth = () => {
        const dropped = bot.health < lastHealth && bot.health > 0
        if (dropped) lastDropAt = hurtAt = Date.now()
        if (dropped) totemCheck()
        lastHealth = bot.health
        if (!dropped || !cfg().selfDefense || !needsSurvival(bot)) return
        // Starving (food 0) drains health too, so a drop alone isn't a hit then. But a shooter with
        // a line to us is: Pax, starving while it scouted for food, was shot dead by a pillager and
        // only reacted to the last bolt.
        const shot = !nearestHostile(bot, bot.entity.position, 4) && noteUnexplainedHit(bot)
        if (shot) setImmediate(() => { try { rangedCheck() } catch {} })
        else if (!busy && (bot.food > 0 || nearestHostile(bot, bot.entity.position, 4))) setImmediate(() => { try { onHurtNow() } catch {} })
      }
      scope.on(bot, 'health', onHealth)
      // respawned: put on whatever armour there is at the next tick instead of up to 10 s later
      const onSpawn = () => { gearTriedAt = 0 }
      scope.on(bot, 'spawn', onSpawn)
      /** gear_up when there is something better to wear; at most every 10 s unless forced (a pickup). */
      let gearRunning = false
      const gearCheck = (force = false): void => {
        if (gearRunning || !needsSurvival(bot) || combatCfg().autoArmor === false || !agent.getAction('gear_up') || bot.currentWindow) return
        if (!force && Date.now() - gearTriedAt <= 10_000) return
        if (!hasGearUpgrade(gearPlan(bot))) return
        gearTriedAt = Date.now()
        gearRunning = true
        void agent.act('gear_up', {}, { caller, priority: PRIORITY.reflex }).catch(() => {}).finally(() => { gearRunning = false })
      }
      // Armour, a weapon, a shield or a totem landing in the inventory: gear up now, not at the next
      // tick and throttle (live 2026-12-07: the owner handed Pax a diamond kit, it was still putting
      // it on piece by piece when a zombie killed it 16 s later). Its own moves while gearing up
      // don't start another: gearRunning, and nothing left to upgrade after.
      const WEARABLE = /_(helmet|chestplate|leggings|boots|sword|axe)$|^(shield|totem_of_undying|elytra|turtle_helmet|bow|crossbow|trident|mace)$/
      let gearSoon = false
      const onGearSlot = (_slot: number, _old: any, item: any) => {
        if (!item?.name || !WEARABLE.test(item.name) || gearSoon) return
        gearSoon = true
        scope.timeout(() => { gearSoon = false; try { gearCheck(true) } catch {} }, 300)
      }
      // mineflayer's inventory is an event emitter (a Window); a bare stand-in has no events, the tick covers it
      if (typeof (bot.inventory as any)?.on === 'function') scope.on(bot.inventory as any, 'updateSlot', onGearSlot)

      // ---- phantoms (combat.phantoms, skills/phantomPlan.ts): a bed resets their timer and they
      // don't stop sleep; with no bed to use, fight them before the dive instead of after the hit ----
      const REST_KEY = 'rest.lastAt'
      const noteRest = () => { try { agent.storage.set(REST_KEY, Date.now()) } catch {} }
      // the reflexes, recovery, journal and death report each listen for death: more than Node's default 10
      if (bot.getMaxListeners() < 20) bot.setMaxListeners(20)
      scope.on(bot, 'sleep', noteRest)
      scope.on(bot, 'death', noteRest) // dying resets the phantom timer too
      let bedFailedAt: number | null = null
      let bedSeen: { at: number, dist: number | null } = { at: 0, dist: null }
      const phantomCheck = (): boolean => {
        const s = phantomSettings((agent.settings.combat as { phantoms?: unknown } | undefined)?.phantoms)
        if (!s.enabled || !cfg().selfDefense) return false
        const t = bot.time?.timeOfDay ?? 0
        const night = t >= 12_542 && t <= 23_460
        if (!night) return false
        const me = bot.entity.position
        let phantoms = 0
        let nearest: number | null = null
        let groundHostile = false
        for (const e of Object.values(bot.entities) as any[]) {
          if (!e?.position || e === bot.entity) continue
          const d = e.position.distanceTo(me)
          if (e.name === 'phantom') { if (d <= 32) { phantoms++; if (nearest === null || d < nearest) nearest = d } } else if (d <= s.groundClear && isHostile(e) && !FLYING.has(e.name ?? '')) groundHostile = true
        }
        if (Date.now() - bedSeen.at > 10_000) {
          const bed = bot.findBlock({ matching: (b: any) => bot.isABed(b), maxDistance: s.bedRange })
          bedSeen = { at: Date.now(), dist: bed ? bed.position.distanceTo(me) : null }
        }
        const last = agent.storage.get<number>(REST_KEY)
        const step = phantomStep(s, {
          night, sleeping: !!bot.isSleeping, phantoms, nearestPhantom: nearest,
          sinceRestMs: typeof last === 'number' ? Date.now() - last : null, bedDist: bedSeen.dist, groundHostile,
          sinceBedFailMs: bedFailedAt === null ? null : Date.now() - bedFailedAt, current: agent.currentAction?.name ?? null
        })
        if (step.do === 'none') return false
        if (step.do === 'wake') { agent.log.info(`phantoms: ${step.why}`); void bot.wake().catch(() => {}); return true }
        if (busy) return false
        if (step.do === 'sleep' && agent.getAction('sleep')) {
          if (!arbitrate('sleep')) return false
          agent.log.info(`phantoms: ${step.why}`)
          busy = true
          const stay = step.stay
          void agent.act('sleep', {}, { caller, priority: PRIORITY.reflex })
            .then(async r => {
              if (!r.ok) { bedFailedAt = Date.now(); agent.log.info(`phantoms: no bed: ${r.message}`); return }
              noteRest()
              // in and out: the bed reset the timer; the ones overhead still need fighting
              if (!stay) { await new Promise(res => setTimeout(res, 1200)); if (bot.isSleeping) await bot.wake().catch(() => {}) }
            })
            .catch(() => { bedFailedAt = Date.now() })
            .finally(() => { busy = false })
          return true
        }
        if (step.do === 'engage' && agent.getAction('defend')) {
          agent.log.info(`phantoms: ${step.why}`)
          void reflex('defend')
          return true
        }
        return false
      }

      // ---- creepers (combat.creeper, creeperPlan.ts): during ANY action, not only in a fight ----
      const creeperOn = () => creeperSettingsOf(agent).enabled && !!agent.getAction('creeper')
      let creeperBusy = false
      let lastCreeper = { id: -1, at: 0 }
      const FIGHTS = new Set(['defend', 'attack', 'protect'])
      const creeperCheck = () => {
        if (creeperBusy || !cfg().selfDefense || !bot.entity || bot.health <= 0 || !needsSurvival(bot) || !creeperOn()) return
        const s = creeperSettingsOf(agent)
        const me = bot.entity.position
        const c = bot.nearestEntity((e: any) => e.name === 'creeper' && e.position.distanceTo(me) <= 12)
        const cur = agent.currentAction?.name ?? ''
        const w = creeperWatch({
          creeper: c ? { dist: c.position.distanceTo(me), lit: creeperFuseLit(c), litMs: litFor(bot, c), dy: c.position.y - me.y } : null,
          health: bot.health,
          how: c ? creeperHow(readSituation(bot, agent), s, safetyOf(agent)) : { how: 'hit', why: '' },
          shield: !shieldDisabled(bot) && (bot.inventory.slots[45]?.name === 'shield' || bot.inventory.items().some(i => i.name === 'shield')),
          canSprint: bot.food > 6,
          inFight: FIGHTS.has(cur) && !isEscaping(bot),
          climbing: isClimbingOut(bot),
          running: cur === 'creeper',
          settings: s
        })
        if (w.do === 'none' || !c) return
        // the same creeper again within 3 s (defend ended without killing it, a bait fizzled): only once it is lit
        if (!w.urgent && lastCreeper.id === c.id && Date.now() - lastCreeper.at < 3000) return
        lastCreeper = { id: c.id, at: Date.now() }
        if (w.do === 'engage') {
          if (cur === 'defend' || !agent.getAction('defend') || !arbitrate('defend', w.urgent)) return
          agent.log.info(`creeper watch: ${w.why}`)
          creeperBusy = true
          void agent.act('defend', {}, { caller, priority: PRIORITY.reflex }).finally(() => { creeperBusy = false })
          return
        }
        if (!arbitrate('creeper', w.urgent)) return
        agent.log.info(`creeper watch: ${w.why}${cur ? `, stopping ${cur}` : ''}`)
        creeperBusy = true
        void agent.act('creeper', { mode: w.do }, { caller, priority: PRIORITY.reflex }).finally(() => { creeperBusy = false })
      }
      scope.interval(() => { try { creeperCheck() } catch {} }, 250)

      // ---- stuck in a hazard block (powder snow, fire, a cobweb: hazardPlan.ts): step out; burning
      // with no bucket: into water within a few blocks, or away from the fire or lava ----
      let hazardSince = 0
      let hazardBusy = false
      const hazardCheck = () => {
        if (hazardBusy || !bot.entity || bot.health <= 0 || !needsSurvival(bot) || !agent.getAction('leave_hazard')) return
        // burning beside fire or lava with no bucket counts at once: into water close by or away (burnNeed)
        const burn = stuckIn(bot) ? null : burnNeed(bot)
        const what = stuckIn(bot) ?? (burn ? `fire (burning, ${burn.move === 'water' ? 'water close by' : 'fire or lava beside it'})` : null)
        if (!what) { hazardSince = 0; return }
        if (!hazardSince) hazardSince = burn ? Date.now() - 1000 : Date.now()
        const cur = agent.currentAction?.name ?? ''
        if (Date.now() - hazardSince < 1000 || cur === 'leave_hazard' || cur === 'water_bucket' || cur === 'air') return
        if (!arbitrate('leave_hazard', true)) return
        agent.log.info(`stuck in ${what}${cur ? ` during ${cur}` : ''}: stepping out`)
        hazardBusy = true
        void agent.act('leave_hazard', {}, { caller, priority: PRIORITY.reflex }).finally(() => { hazardBusy = false; hazardSince = Date.now() + 2000 }) // a failed try waits 3 s
      }
      scope.interval(() => { try { hazardCheck() } catch {} }, 500)

      // ---- stuck watchdog (unstickPlan.ts, settings.unstick): in one spot for unstick.minutes while
      // actions keep failing, the local planner (out of water, off a perch, up to the sky), walk a bit, then tell the owner ----
      let stuck = newStuckWatch()
      let unstickBusy = false
      const UNSTICK_IGNORE = new Set(['unstick', 'boxed_in', 'status', 'inventory', 'look', 'say'])
      // boxed in: above behaviours, hooks and the LLM (they wait instead of retrying into the walls),
      // below a player's command (it goes first, the wait comes back after it) and the other reflexes
      const BOXED_PRIORITY = PRIORITY.hook + 5
      /** No closer look (a few planner runs) at a pocket before this. */
      let boxedLookAt = 0
      let lastFail = ''
      if (typeof agent.on === 'function') {
        scope.on(agent, 'actionEnd', (info: ActionInfo, result: ActionResult) => {
          // the reflexes' own safety picks feed the planner's no-progress guard (stay_safe notes its own)
          // a retreat counts as the route it took (a shelter that walled in nothing, a run): Pax retreated into
          // the same 0-block shelter every minute at full health while none of it was noted
          const opt = info.caller?.kind === 'reflex' ? (info.name === 'retreat' ? retreatOption(result.data) ?? undefined : REFLEX_OPTION_OF[info.name]) : undefined
          if (opt && noteSafetyOutcome(bot, agent, opt)) agent.log.info(`reflex: ${info.name} keeps finishing with nothing changed: the planner passes over ${opt} for a while`)
          if (UNSTICK_IGNORE.has(info.name)) return
          stuck = noteStuckResult(stuck, !!result.ok, `${info.name}|${result.message}`, unstickSettings(agent.settings.unstick))
          if (!result.ok) lastFail = `${info.name}: ${result.message}`
          else if ((stuck.sameOk ?? 0) >= Math.max(1, unstickSettings(agent.settings.unstick).noopRepeats) && unstickSettings(agent.settings.unstick).noopRepeats > 0) lastFail = `${info.name} done ${stuck.sameOk} times in a row with nothing changed: ${result.message}`
        })
      }
      const stuckCheck = () => {
        if (!bot.entity || !needsSurvival(bot) || !agent.getAction('unstick')) return
        const s = unstickSettings(agent.settings.unstick)
        const now = Date.now()
        stuck = noteStuckSample(stuck, bot.entity.position, now, s)
        const cur = agent.currentAction?.name ?? ''
        if (now - stuck.since < Math.min(s.stuckMs, s.boxedMs)) return // the window read below is not free: only once it could be due
        const shelter = shelteredHere(bot)
        const sit = situationHere(bot, agent as never)
        // boxed in (a pocket and no way out with what it may do here): the boxed_in step at once,
        // whatever failed or not (localPlan.boxedVerdict; unstick.boxedSeconds)
        const boxedBusy = unstickBusy || shelter || bot.isSleeping || bot.health <= 0 || ['sleep', 'air', 'bunker', 'shelter', 'boxed_in', 'unstick'].includes(cur)
        if (sit && now >= boxedLookAt && boxedCheckDue(stuck, now, s, { reach: sit.reach, pocket: POCKET_REACH, busy: boxedBusy })) {
          boxedLookAt = now + 30_000
          const v = boxedHere(bot, agent as never)
          if (v.boxed) {
            const mins = Math.round((now - stuck.since) / 60_000)
            agent.log.info(`boxed in: within ${s.radius} blocks of ${fmtPos(stuck.anchor!)} for ${Math.round((now - stuck.since) / 1000)} s, room for ${sit.reach} cells${sit.sky ? '' : ', under a roof'}: ${v.why}${v.squareOnly ? ' (spawn protection only guessed)' : ''}; around the feet ${surroundingsText(bot)}`)
            unstickBusy = true
            stuck = { ...stuck, nextAt: now + s.stepMs }
            void agent.act('boxed_in', { why: `${mins} min in one spot, ${v.why}`.slice(0, 300) }, { caller, priority: BOXED_PRIORITY })
              .then(r => { agent.log.info(`boxed_in: ${r.ok ? 'ok' : 'failed'}: ${r.message}`); if (!r.ok && /^busy/.test(r.message)) boxedLookAt = Date.now() + 5000 })
              .catch(e => agent.log.info(`boxed_in threw: ${(e as Error).message}`))
              .finally(() => { unstickBusy = false })
            return
          }
          agent.log.debug(`boxed check: room for ${sit.reach} cells but not boxed in (${v.why})`)
        }
        if (now - stuck.since < s.stuckMs) return
        const free = !!sit && !sit.inWater && !sit.inHazard && !sit.onTree && sit.reach >= 30
        const step = unstickDue(stuck, now, s, {
          sheltering: shelter || cur === 'bunker',
          free,
          busy: unstickBusy || bot.isSleeping || bot.health <= 0 || cur === 'sleep' || cur === 'air' || cur === 'boxed_in'
        })
        if (!step) return
        const mins = Math.round((now - stuck.since) / 60_000)
        const around = surroundingsText(bot)
        const where = sit ? `${sit.inWater ? ', in water' : ''}${sit.onTree ? ', up a tree' : ''}${sit.reach < 30 ? `, room for ${sit.reach} cells` : ''}${sit.sky ? '' : ', under a roof'}` : ''
        agent.log.info(`stuck: within ${s.radius} blocks of ${fmtPos(stuck.anchor!)} for ${mins} min, ${stuck.failures} failed actions (${stuck.noops ? `${stuck.noops} of them repeats that changed nothing, ` : ''}${stuck.successes} ok)${where}; trying ${step}; around the feet ${around}`)
        const why = `${mins} min in one spot${where}${lastFail ? `; last failure: ${lastFail.slice(0, 160)}` : ''}`
        unstickBusy = true
        stuck = afterUnstick(stuck, step, now, s, free)
        void agent.act('unstick', { step, why }, { caller, priority: PRIORITY.reflex })
          .then(r => agent.log.info(`unstick ${step}: ${r.ok ? 'ok' : 'failed'}: ${r.message}`))
          .catch(e => agent.log.info(`unstick ${step} threw: ${(e as Error).message}`))
          .finally(() => { unstickBusy = false })
      }
      scope.interval(() => { try { stuckCheck() } catch (e) { agent.log.debug(`stuck check failed: ${(e as Error).message}`) } }, 5000)

      // one tick: a throw here must never take the bot down (it did once, on a strange item)
      const reflexTick = (): void => {
        if (!needsSurvival(bot)) return // creative/spectator: no hunger, no danger
        if (isEscaping(bot)) return // leaving a fight (escape.ts): it eats and fights back on its own until it is done
        const { selfDefense, autoEat, eatBelow } = cfg()
        // A hostile close by: get away before the next hit when the safety planner says so.
        const mob = selfDefense ? nearestHostile(bot, bot.entity.position, 6) : null
        // underground and losing: to mobs, or to drowning, lava, a fall (health still dropping, no mob needed)
        if ((mob || Date.now() - lastDropAt < 5000) && undergroundEscape()) return
        const climbing = climbingAway(mob)
        const cur = agent.currentAction?.name ?? ''
        if (mob && bot.health > 0 && plannerRunning(cur)) return
        if (mob && !climbing && bot.health > 0 && !['retreat', 'ranged_defense', 'bunker', 'shelter', 'creeper'].includes(cur) && follow(cur)) return
        // Don't wait for the first hit: a creeper walking up (its blast is the hit) or a mob at arm's
        // length gets fought now. Same defend action as when hurt.
        // Creepers are the creeper watch's (below).
        if (selfDefense && bot.health > 0 && !busy && agent.getAction('defend') && !['defend', 'retreat', 'bunker', 'pillar', 'protect', 'creeper'].includes(agent.currentAction?.name ?? '')) {
          const t = threats(bot, 8).find(e => e.name !== 'creeper' || !creeperOn())
          const d = t ? t.position.distanceTo(bot.entity.position) : Infinity
          if (t && isHostile(t) && !FLYING.has(t.name ?? '') && (d <= 4 || (t.name === 'creeper' && d <= 7)) && !climbingAway(t) && !stillLeft(leftMobs(bot), t.id, d, Date.now())) {
            void reflex('defend')
            return
          }
        }
        if (selfDefense && phantomCheck()) return
        // wear armour (and a shield/totem) as soon as it's in the inventory: gear_up runs beside the
        // current action. A pickup starts it at once (onGearSlot); this tick is the backstop.
        gearCheck()
        // a PvP fight eats for itself (pvpSustain), between rounds of hits
        if (PVP_ACTIONS.has(agent.currentAction?.name ?? '')) return
        if (autoEat && bot.food < eatBelow && agent.getAction('eat') && bestFood(bot)) void reflex('eat')
        // Eat to heal when hurt and safe (food above 17 doesn't heal faster, but saturation helps).
        else if (autoEat && !mob && bot.health < 14 && bot.food < 20 && agent.getAction('eat') && bestFood(bot)) void reflex('eat')
      }
      const timer = scope.interval(() => { try { reflexTick() } catch (e) { agent.log.info(`reflexes: tick failed: ${(e as Error).message}`) } }, 2000)

      return () => {
        unalarm()
      }
    }
  })
}
