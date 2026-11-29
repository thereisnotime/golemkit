// keep_tools_upgraded: re-crafts worn or broken tools and upgrades them (wood -> stone ->
// iron -> diamond) when there is nothing else to do. The decision is nextUpgrade
// (src/skills/progression.ts: the goal order, planned by the requirements planner); the work
// goes through ctx.act().
import type { Bot } from 'mineflayer'
import { z, needsSurvival, itemName } from '../../../core/index.ts'
import { defineBehavior } from '../../../brains/behaviors/types.ts'
import { nextUpgrade, heldTier, miningGate } from '../../../skills/progression.ts'
import { miningState } from '../../../skills/mining.ts'
import { inventoryCounts, toolTier, usablePlankUnits, remakeable, type ToolKind } from '../../../skills/toolkit.ts'
import { requireWorld, knowledge } from '../../../skills/requirements.ts'
import type { ReqWorld } from '../../../skills/requirePlan.ts'

/** Blackboard need set while upgrade_tools is stuck for wood; chop_wood_loop scores higher for it. */
export const WOOD_NEED = 'wood'
/**
 * Blackboard need for a bucket (water for a farm where the water near home froze, say): any
 * behaviour sets it (`ctx.bb.setNeed(BUCKET_NEED, 1)`), keep_tools_upgraded then makes the bucket
 * before anything else iron and the gear need treats it as urgent. A bucket (empty, water or
 * lava) held means the need is met; the setter clears it when it is done with it.
 */
export const BUCKET_NEED = 'bucket'

const KINDS: ToolKind[] = ['pickaxe', 'sword', 'axe', 'shovel']

/** Tools whose remaining durability share is below `min` and that have no spare of the same tier or better. Pure-ish (reads the inventory). */
export function wornTools (bot: Bot, min: number): string[] {
  const items = bot.inventory?.items() ?? []
  const out: string[] = []
  for (const kind of KINDS) {
    const tools = items.filter(i => toolTier(itemName(i), kind) > 0)
    if (!tools.length) continue
    const best = tools.sort((a, b) => toolTier(itemName(b), kind) - toolTier(itemName(a), kind))[0]!
    const max = (best as any).maxDurability ?? bot.registry.itemsByName[itemName(best)]?.maxDurability
    const used = (() => { try { return (best as any).durabilityUsed ?? 0 } catch { return 0 } })()
    if (!max) continue
    const spare = tools.filter(t => t !== best && toolTier(itemName(t), kind) >= toolTier(itemName(best), kind)).length
    if ((max - used) / max < min && !spare) out.push(itemName(best))
  }
  return out
}

export const keepToolsUpgraded = defineBehavior({
  name: 'keep_tools_upgraded',
  capabilities: ['craft'],
  category: 'work',
  description: 'Keeps tools usable and moving up the tiers when the bot is idle: re-crafts a worn or broken pickaxe/axe/shovel/sword, ' +
    'makes stone tools as soon as it can mine 3 cobblestone, then a furnace, iron (smelted with coal or charcoal) and diamond tools, up to `upTo`. ' +
    'A sword comes right after the pickaxe (wooden while there is no cobblestone). What each step takes (wood from a reachable tree, cobblestone, a table, a furnace, fuel, ' +
    'iron, its own chests first) is worked out by the requirements planner; a tree it fails to reach is skipped for the next one. When felling fails it raises a wood need ' +
    'that chop_wood_loop picks up, and retries as soon as the wood is there. Gathering steps need digging enabled. ' +
    'Safe mining: not ready to go underground (no weapon, food, or the shield/armour mining.gear asks for) it only takes ore near the surface and leaves deep ore alone until the kit changes.',
  options: z.object({
    upTo: z.enum(['stone', 'iron', 'diamond']).default('iron').describe('highest tier to work towards'),
    minDurability: z.number().min(0).max(0.9).default(0.1).describe('replace a tool when less than this share of its durability is left'),
    armour: z.boolean().default(false).describe('also make iron armour (chestplate, leggings, helmet, boots) after the iron pickaxe, bucket and shield'),
    bucket: z.boolean().default(true).describe('make a bucket right after the iron pickaxe (first of all while the blackboard need `bucket` is set)'),
    shield: z.boolean().default(true).describe('make a shield after the bucket'),
    senseSeconds: z.number().min(5).max(600).default(30).describe('how often to look around for stone and ore (the scan costs CPU)'),
    safeMining: z.boolean().default(true).describe('safe mining (settings.mining): ore deeper than mining.safeDepth only with a weapon, food and the gear mining.gear asks for; no caves, torches, climb out when losing underground')
  }),
  requires: ['upgrade_tools'],
  uses: ['craft'],
  priority: 'npc',
  create (o, { agent }) {
    let sensed: { at: number, key: string, world: ReqWorld, next?: ReturnType<typeof nextUpgrade>, bucketFirst?: boolean } | null = null
    let lastNeed: string | undefined
    let quietAt = 0
    let notReady = false
    let bucketFirst = false
    // the snapshot (a block scan) is taken every senseSeconds, or when the inventory changes
    const world = (bot: Bot, now: number): ReqWorld => {
      const key = Object.entries(inventoryCounts(bot)).map(([k, v]) => `${k}:${v}`).join(',')
      if (!sensed || sensed.key !== key || now - sensed.at > o.senseSeconds * 1000) sensed = { at: now, key, world: requireWorld(bot, agent, undefined, { safe: o.safeMining, prospect: false }) }
      return sensed.world
    }
    const want = (bot: Bot, now: number) => {
      if (!bot.entity || !needsSurvival(bot)) return null
      const w = world(bot, now)
      // a worn tool it can make again from what it carries; one it can't waits for the upgrade path (materials)
      const worn = wornTools(bot, o.minDurability).find(n => remakeable(w.inv, n).ok)
      if (worn) return { worn }
      // planned once per snapshot (the score runs every tick)
      if (!sensed!.next || sensed!.bucketFirst !== bucketFirst) {
        sensed!.next = nextUpgrade(w, knowledge(bot), { upTo: o.upTo, armour: o.armour, bucket: o.bucket, shield: o.shield, bucketFirst, mining: miningGate(miningState(bot, agent.settings), o.safeMining) })
        sensed!.bucketFirst = bucketFirst
      }
      const next = sensed!.next
      if (!next.goal) {
        if (now - quietAt > 300_000) {
          quietAt = now
          const tools = KINDS.map(k => `${k} ${heldTier(w.inv, k)}`).join(', ')
          agent.log.child('behaviors').debug(`keep_tools_upgraded: nothing to do (${next.skipped.map(k => `${k.goal}: ${k.why}`).join('; ') || 'all done'}; ${tools}; wood ${usablePlankUnits(w.inv)}, cobble ${w.inv.cobblestone ?? 0})`)
        }
        return null
      }
      return { goal: next.goal }
    }
    return {
      cooldownMs: 20_000,
      failureCooldownMs: 60_000,
      maxFailureCooldownMs: 900_000,
      score: ({ bot, bb, now, current }) => {
        bucketFirst = bb.need(BUCKET_NEED) > 0
        // the gear search (down its mine) ends with upgrade_tools itself: the first raw iron must not pull it out early
        if (current === 'need:gear') return 0
        return current === 'keep_tools_upgraded' || want(bot, now) ? 28 : 0
      },
      // stuck for wood: the back-off ends as soon as the usable wood changes (chopped, or put in its inventory)
      // not ready to mine: the back-off ends when the kit (weapon, food, gear) changes
      retryKey: ({ bot }) => {
        if (!bot.inventory) return 'same'
        if (lastNeed === 'wood') return `wood ${usablePlankUnits(inventoryCounts(bot))}`
        if (notReady) { const r = miningState(bot, agent.settings).readiness; return `kit ${r.missing.join(',')}` }
        return 'same'
      },
      async run (ctx) {
        const w = want(ctx.bot, ctx.now)
        if (!w) return { ok: true, message: 'tools are fine' }
        if ('worn' in w && w.worn) {
          const r = remakeable(inventoryCounts(ctx.bot), w.worn)
          if (r.ok && r.sticks > 0) await ctx.act('craft', { item: 'stick', count: 4 })
          return ctx.act('craft', { item: w.worn, count: 1 })
        }
        sensed = null // look again after the work
        const r = await ctx.act('upgrade_tools', { up_to: o.upTo, armour: o.armour, bucket: o.bucket || bucketFirst, shield: o.shield, safe: o.safeMining })
        lastNeed = (r.data as { need?: string } | undefined)?.need
        notReady = !!(r.data as { notReady?: boolean } | undefined)?.notReady
        ctx.bb.setNeed(WOOD_NEED, lastNeed === 'wood' ? 1 : 0)
        return r
      }
    }
  }
})
