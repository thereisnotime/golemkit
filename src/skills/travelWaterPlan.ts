// Long trips across water (pure, unit tested in test/travel-water-plan.test.ts). Movement:
// "can't get from here to there" when there is a lake or the sea in the way.
//
// travel (adapters/minecraft-java/helpers.ts) watches the air: below 12 of 20 the walk stops,
// the bot gets air and the trip carries on. It used to carry on with the same water cost, so
// the pathfinder planned the same dive along the same lake bed, three times, then gave up with
// "kept running out of air under water". The brain then started goto again from the same shore
// and it went the same way: Pax failed 8 goto trips in 10 minutes that way on mc02.
//
// Now every air break on a trip makes water dearer for the rest of it (liquidCost times
// `waterCostFactor` per break, at most `maxWaterCost`), so the next legs go round the water where
// there is a way round, and the detour angles get a real chance. Air breaks are also remembered
// by place for `rememberMinutes`: a trip starting within `rememberRadius` blocks of where trips
// recently sank starts with water that dear already. After `maxAirBreaks` breaks on one trip it
// gives up (the caller gets to dry land).
import { z } from 'zod'

/** settings.travel (profile `settings: travel:`, live with config_set travel.*). */
export const TravelWaterSchema = z.object({
  maxAirBreaks: z.number().int().min(1).max(20).default(4).describe('times one trip may run low on air under water before it gives up'),
  waterCostFactor: z.number().min(1).max(20).default(4).describe('water costs this many times more for the rest of the trip after each air break'),
  maxWaterCost: z.number().min(1).max(1000).default(80).describe('the most a block of water costs the pathfinder after air breaks'),
  rememberMinutes: z.number().min(0).max(240).default(30).describe('how long a place where a trip ran out of air is remembered; 0 = forget at once'),
  rememberRadius: z.number().min(0).max(256).default(48).describe('a trip starting within this many blocks of remembered air breaks starts with dearer water')
})
export type TravelWaterSettings = z.infer<typeof TravelWaterSchema>
export const TRAVEL_WATER_DEFAULTS: TravelWaterSettings = TravelWaterSchema.parse({})

/** settings.travel merged over the defaults; a value that doesn't fit its schema keeps the default. */
export function travelWaterSettings (raw: unknown): TravelWaterSettings {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const out: Record<string, unknown> = { ...TRAVEL_WATER_DEFAULTS }
  for (const [k, schema] of Object.entries(TravelWaterSchema.shape)) {
    if (o[k] === undefined) continue
    const r = (schema as z.ZodType).safeParse(o[k])
    if (r.success) out[k] = r.data
  }
  return out as TravelWaterSettings
}

export interface XZ { x: number, z: number }
export interface TravelAirBreak { pos: XZ, at: number }
export interface TravelWaterMemory { breaks: TravelAirBreak[] }
export const newTravelWaterMemory = (): TravelWaterMemory => ({ breaks: [] })

/** Forgets air breaks older than rememberMinutes. */
export function pruneTravelWater (mem: TravelWaterMemory, now: number, s: TravelWaterSettings): void {
  mem.breaks = mem.breaks.filter(b => now - b.at < s.rememberMinutes * 60_000)
}

/** One trip ran low on air under water at `pos`. */
export function recordTravelAirBreak (mem: TravelWaterMemory, pos: XZ, now: number, s: TravelWaterSettings): void {
  pruneTravelWater(mem, now, s)
  if (s.rememberMinutes > 0) mem.breaks.push({ pos: { x: pos.x, z: pos.z }, at: now })
}

/** Remembered air breaks within rememberRadius of `pos`: a trip starting here counts them as its own. */
export function recentAirBreaksNear (mem: TravelWaterMemory, pos: XZ, now: number, s: TravelWaterSettings): number {
  pruneTravelWater(mem, now, s)
  return mem.breaks.filter(b => Math.hypot(b.pos.x - pos.x, b.pos.z - pos.z) <= s.rememberRadius).length
}

/**
 * The pathfinder's liquid cost after `breaks` air breaks: `base` (the trip's own cost) times
 * waterCostFactor per break, capped at maxWaterCost (never below base).
 */
export function waterCostAfter (base: number, breaks: number, s: TravelWaterSettings): number {
  if (breaks <= 0) return base
  return Math.max(base, Math.min(s.maxWaterCost, base * s.waterCostFactor ** breaks))
}

/**
 * After an air break on a trip: carry on with dearer water, or give up. `tripBreaks` counts this
 * one and decides giving up; the remembered breaks near the start (`recentBreaks`) only make
 * water dearer, so a retry from the same shore still gets its own tries, round the water.
 */
export function afterAirBreak (i: { tripBreaks: number, recentBreaks: number, base: number }, s: TravelWaterSettings): { giveUp: boolean, liquidCost: number } {
  return { giveUp: i.tripBreaks >= s.maxAirBreaks, liquidCost: waterCostAfter(i.base, i.tripBreaks + i.recentBreaks, s) }
}
