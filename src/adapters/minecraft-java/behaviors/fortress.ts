// fortress: carries out a fortress run step by step (skills/fortress.ts, decisions in
// skills/fortressPlan.ts fortressStep): scout the rings round spawn by day for a flat site with
// food and wood, settle there (home, the bed first so the respawn point moves, then a chest), and
// hand the building to base projects (walls with the lip and gate, lights, the yard, the farm, the
// house), telling the owner the site and each milestone. Fires once with settings.fortress.go
// (again for a new fortress.run); the `fortress` action starts or stops it too. The state is in
// storage, so a restart or a death carries on where it was.
import type { Bot } from 'mineflayer'
import { needsSurvival, fmtPos, sleep, itemName } from '../../../core/index.ts'
import { dawnComes } from '../../../core/clock.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { z } from '../../../core/index.ts'
import { fortressStep, applyFortressLook, fortressNews, type FortressState } from '../../../skills/fortressPlan.ts'
import {
  fortressConfig, fortressState, saveFortress, noteFortress, tellFortress, beginFortress, fortressUnderWay,
  lookSite, siteVerdictFor, groundOffsets, settleSite, siteCells, fortressProgress, decideGate
} from '../../../skills/fortress.ts'
import { daylightMs } from '../../../skills/trip.ts'

/** Scouting and settling: above chores, the farm and tools (30 and under), below hunger, danger and recover_drops; like start_over. */
export const FORTRESS_SCORE = 56

const options = z.object({})

export const fortressBehavior = defineBehavior({
  name: 'fortress',
  capabilities: ['move', 'place'],
  category: 'routine',
  description: 'Carries out a fortress run (settings.fortress.go once on start, or the fortress action): looks at places round world spawn ' +
    '(fortress.spawnMin to spawnMax blocks out) for a flat one with grass, trees, water and food that is not protected or built on, makes it home, ' +
    'puts the bed down first (the respawn point moves there) and a chest, then base projects build the fortress (walls with an overhang ' +
    'spiders cannot climb, a gate, lights, the farm, the house). Tells the owner the site and each milestone. Resumes after a restart or a death.',
  options,
  requires: ['fortress', 'start_over_leg', 'place_bed'],
  uses: ['set_spawn', 'place_block', 'craft'],
  priority: 'behavior',
  create (_o, { agent }) {
    let fired = false
    let waitUntil = 0
    const save = (st: FortressState) => saveFortress(agent, st)
    return {
      failureCooldownMs: 5000,
      maxFailureCooldownMs: 60_000,
      score ({ bot, now }) {
        const b = bot as Bot
        if (!b.entity || !needsSurvival(b)) return 0
        if (!fired) {
          fired = true
          const s = fortressConfig(agent)
          const st = fortressState(agent)
          // settings.fortress.go: once per run id (the stored state, even done or failed, keeps it from firing again)
          if (s.go && (!st || (s.run && st.run !== s.run))) {
            if (st && fortressUnderWay(agent)) save({ ...st, phase: 'failed', note: `replaced by run ${s.run}` })
            beginFortress(agent, b, 'settings', s.run)
          }
        }
        const st = fortressState(agent)
        if (now < waitUntil || !st || !fortressUnderWay(agent)) return 0
        // building is base projects' work (an idle chore); the run only reports and finishes then
        if (st.phase === 'building') {
          // a bed it didn't have when it settled goes down first
          if ((!st.bed && b.inventory.items().some(i => /_bed$/.test(itemName(i)))) || (st.bed && !st.spawn)) return FORTRESS_SCORE
          return now - (st.checkedAt ?? 0) > 60_000 ? 12 : 0
        }
        const canWalk = daylightMs(b) > 0 || !dawnComes(agent)
        if (st.phase === 'scouting' && !canWalk) return 0
        return FORTRESS_SCORE
      },
      async run (ctx) {
        const bot = ctx.bot as Bot
        const s = fortressConfig(agent)
        let st = fortressState(agent)
        if (!st || !fortressUnderWay(agent)) return { ok: true, message: 'no fortress run' }
        const inv = Object.fromEntries(bot.inventory.items().map(i => [itemName(i), i.count]))
        const count = (re: RegExp) => Object.entries(inv).reduce((n, [k, v]) => n + (re.test(k) ? v : 0), 0)
        const progress = st.phase === 'building' ? fortressProgress(agent, bot) : null
        const step = fortressStep(st, {
          canWalk: daylightMs(bot) > 0 || !dawnComes(agent),
          hasBed: count(/_bed$/) > 0,
          hasChestMaterial: count(/^chest$/) > 0 || count(/_planks$/) >= 8 || count(/_log$/) >= 2,
          ...(progress ? { stages: Object.fromEntries(Object.entries(progress).map(([n, v]) => [n, v.left])) } : {})
        }, s)
        switch (step.do) {
          case 'wait': { await sleep(10_000, ctx.signal); return { ok: true, message: step.why } }
          case 'scout': {
            const r = await ctx.act('start_over_leg', { x: step.target.x, z: step.target.z, minutes: 6 })
            const p = bot.entity.position
            if (!r.ok && Math.hypot(p.x - step.target.x, p.z - step.target.z) > 24) {
              st = { ...st, failed: (st.failed ?? 0) + 1 }
              save(st)
              noteFortress(agent, bot, 'scout', `couldn't get to ${step.target.x} ${step.target.z}: ${r.message}`)
              return r
            }
            const look = lookSite(agent, bot, s)
            const verdict = siteVerdictFor(agent, look.facts)
            st = applyFortressLook(st, { at: look.site, verdict })
            if (st.phase === 'settling') st.ground = groundOffsets(look.terrain)
            else if (st.best && st.best.x === look.site.x && st.best.z === look.site.z) st = { ...st, bestGround: groundOffsets(look.terrain) }
            save(st)
            noteFortress(agent, bot, 'look', `${fmtPos(look.site)}: ${verdict.ok ? 'good' : 'no'}: ${verdict.why}`, { ok: verdict.ok, score: verdict.score })
            if (st.phase === 'settling') return settle(ctx, st, verdict.why)
            return { ok: true, message: verdict.why }
          }
          case 'settle': {
            // the best place seen: its ground was kept when it was looked at
            st = { ...st, phase: 'settling', site: step.site, ...(st.bestGround ? { ground: st.bestGround } : {}), note: step.why }
            save(st)
            return settle(ctx, st, step.why)
          }
          case 'bed': {
            const bed = siteCells(agent, st).find(c => c.role === 'bed' && !c.passive)
            const r = bed
              ? await ctx.act('place_bed', { x: bed.x, y: bed.y, z: bed.z, ...(bed.state?.facing ? { facing: bed.state.facing } : {}) })
              : await ctx.act('place_bed', { range: 6 })
            if (!r.ok) {
              // a spot it can't use: anywhere near home will do, the house is built round what stands
              const any = await ctx.act('place_bed', { range: 8 })
              if (!any.ok) { waitUntil = Date.now() + 60_000; return any }
              st = { ...st, bed: true, note: any.message }
            } else st = { ...st, bed: true }
            save(st)
            noteFortress(agent, bot, 'bed', 'bed down')
            return r
          }
          case 'spawn': {
            const r = await ctx.act('set_spawn', {})
            st = { ...st, spawn: true }
            save(st)
            noteFortress(agent, bot, 'spawn', r.message)
            tellFortress(agent, `my bed is at the new fortress site ${st.site ? fmtPos(st.site) : ''}: I respawn there now`)
            return r
          }
          case 'chest': {
            if (count(/^chest$/) === 0) await ctx.act('craft', { item: 'chest', count: 1 })
            const c = siteCells(agent, st).find(x => x.role === 'chest')
            const r = c && count(/^chest$/) > 0 ? await ctx.act('place_block', { item: 'chest', x: c.x, y: c.y, z: c.z }) : { ok: false, message: 'no chest' }
            st = { ...st, chest: true }
            save(st)
            noteFortress(agent, bot, 'chest', r.message)
            return { ok: true, message: r.message }
          }
          case 'build': {
            if (st.phase !== 'building') {
              st = { ...st, phase: 'building' }
              save(st)
              tellFortress(agent, `fortress at ${st.site ? fmtPos(st.site) : '?'}: building it now, walls first (${siteCellsCount(agent, st)})`)
              return { ok: true, message: 'building' }
            }
            if (progress) {
              const n = fortressNews(st, progress, Date.now(), s)
              for (const m of n.milestones) tellFortress(agent, `fortress: ${m} done`)
              if (n.progress) tellFortress(agent, `fortress: ${n.progress}`)
              st = { ...st, told: [...(st.told ?? []), ...n.milestones], ...(n.progress || n.milestones.length || st.toldAt === undefined ? { toldAt: Date.now() } : {}) }
            }
            // the gate: iron once the difficulty is Hard or the iron is at hand (gate_upgrade swaps it)
            const gate = decideGate(agent, bot, st)
            if (gate.gate !== st.gate) {
              noteFortress(agent, bot, 'gate', `${gate.gate} gate: ${gate.gateWhy}`, { gate: gate.gate, difficulty: gate.difficulty })
              if (st.gate) tellFortress(agent, `fortress gate: iron door with levers from now on (${gate.gateWhy})`)
            }
            st = gate
            // looked at: not again for a minute (toldAt also paces the progress line)
            st = { ...st, checkedAt: Date.now() }
            save(st)
            return { ok: true, message: 'base projects are building it' }
          }
          case 'done': {
            st = { ...st, phase: 'done' }
            save(st)
            tellFortress(agent, `the fortress at ${st.site ? fmtPos(st.site) : '?'} is finished`)
            return { ok: true, message: 'fortress done' }
          }
          case 'give_up': {
            st = { ...st, phase: 'failed', note: step.why }
            save(st)
            tellFortress(agent, `no fortress site found: ${step.why}`)
            return { ok: false, message: step.why }
          }
        }
        return { ok: true, message: 'nothing to do' }
      }
    }

    function siteCellsCount (a: typeof agent, st: FortressState): string {
      const roles: Record<string, number> = {}
      for (const c of siteCells(a, st)) if (!c.passive && c.role !== 'air') roles[c.role] = (roles[c.role] ?? 0) + 1
      const stone = (roles.foundation ?? 0) + (roles.wall ?? 0) + (roles.lip ?? 0) + (roles.roof ?? 0)
      return `about ${stone} stone, ${roles.light ?? 0} torches, ${roles.fence ?? 0} fences`
    }

    async function settle (ctx: { bot: unknown }, st: FortressState, why: string) {
      const bot = ctx.bot as Bot
      // the gate from the difficulty now: iron on Hard (zombies break wooden doors there)
      st = decideGate(agent, bot, st)
      save(st)
      noteFortress(agent, bot, 'gate', `${st.gate} gate: ${st.gateWhy}`, { gate: st.gate, difficulty: st.difficulty })
      const notes = settleSite(agent, bot, st, 'the fortress run (settings)')
      noteFortress(agent, bot, 'settle', `${notes.join('; ')} (${why})`, { site: st.site })
      tellFortress(agent, `fortress site chosen at ${st.site ? fmtPos(st.site) : '?'}: ${why.slice(0, 160)}`)
      return { ok: true, message: notes.join('; ') }
    }
  }
})
