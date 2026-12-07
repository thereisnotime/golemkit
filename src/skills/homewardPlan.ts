// The walk home from far away (pure, unit tested in test/homeward-plan.test.ts). A bot that respawns
// at world spawn thousands of blocks from home (Pax: 3803 blocks, no spawn bed at home) can't be
// home before dark, and nothing walked it there: every trip turned back at once for the daylight,
// and stay_safe picked go_home over and over without a step. head_home (the behaviour) walks the
// way in legs by day, gets under cover at night wherever it is, and carries on in the morning, the
// way start_over walks its 500+ blocks. Once home, keep_spawn_bed puts the respawn point there.
//
// homewardStep says what to do next from where it stands, home, the daylight left, whether it is
// sealed in, and how the last legs and shelters went. The trip rules for "far" (more than a day's
// walk) are core/trip.ts's homeBeyondDay.

export interface XZ { x: number, z: number }

export interface HomewardSettings {
  /** Start the walk home when home is further than this, blocks. */
  minDistance: number
  /** Within this, the last stretch is go_home's (the exact spot, doors, a floor up), blocks. */
  arriveWithin: number
  /** Longest leg, blocks (trips.homeLeg). */
  maxLeg: number
  /** A leg shorter than this before dark isn't started: it waits for the night and the morning, blocks. */
  minLeg: number
  /** Walking speed for the leg length and its time limit, blocks per second (trips.speed). */
  speed: number
  /** Stops walking this long before dark, seconds (trips.daylightMarginS). */
  duskS: number
  /** Failed shelters in a night before it only waits for the morning. */
  shelterTries: number
  /** Blocked legs in a row before it gives up for a while (the behaviour backs off). */
  maxBlocked: number
  /** Detour angles tried after blocked legs, in order (degrees off the straight line home). */
  detours: number[]
  /** A leg doesn't pass within this of a place it died lately (guardians by an ocean monument), blocks. */
  dangerRadius: number
}

export const HOMEWARD_DEFAULTS: HomewardSettings = {
  minDistance: 512,
  arriveWithin: 48,
  maxLeg: 256,
  minLeg: 32,
  speed: 3,
  duskS: 60,
  shelterTries: 3,
  maxBlocked: 5,
  detours: [0, 40, -40, 80, -80],
  dangerRadius: 80
}

export interface HomewardFacts {
  pos: XZ
  /** Home in this dimension, null without one (or in another dimension). */
  home: XZ | null
  /** Daylight left in ms, 0 at night (or in a storm); null with no day and night (the clock stopped): it walks on. */
  daylightMs: number | null
  /** On the way already (started when home was past minDistance): it keeps going down to arriveWithin. */
  going?: boolean
  /** Closed in for the night (its own shelter, a sealed pit). */
  sealed?: boolean
  /** Shelters that failed tonight. */
  shelterFails?: number
  /** Legs in a row that got nowhere. */
  blockedLegs?: number
  /** No home on purpose (start_over walking to a new base), or a trip under way: not its business. */
  busy?: string | null
  /** Where it died lately (the behaviour passes the last few hours'): legs go round them. */
  dangers?: XZ[]
}

export type HomewardStep =
  | { do: 'none', why: string }
  /** The last stretch: go_home. */
  | { do: 'arrive', why: string }
  /** Walk towards `target` (`blocks` off), giving up after `minutes`. */
  | { do: 'leg', target: XZ, blocks: number, minutes: number, heading: number, detour: number, why: string }
  /** Night: get under cover where it is (the shelter action: dig in, wall in, pillar). */
  | { do: 'shelter', why: string }
  /** Nothing to do for now (dusk, sealed in, no shelter tonight, blocked): stand back for the others. */
  | { do: 'wait', why: string }

/** The point `blocks` from `from` at `deg` degrees (east 0, south 90). Pure. */
export function pointToward (from: XZ, deg: number, blocks: number): XZ {
  const a = deg * Math.PI / 180
  return { x: Math.round(from.x + Math.cos(a) * blocks), z: Math.round(from.z + Math.sin(a) * blocks) }
}

/** Heading from `from` to `to`, degrees (east 0, south 90). Pure. */
export function headingTo (from: XZ, to: XZ): number {
  return Math.atan2(to.z - from.z, to.x - from.x) * 180 / Math.PI
}

/**
 * The next step home. Not far (under minDistance, and not on the way already) or no home: none.
 * Within arriveWithin, or close enough to walk all of it before dusk in one leg: arrive (go_home).
 * At night: wait when sealed in or out of shelter tries, else shelter. By day: a leg towards home,
 * as long as the daylight left before dusk allows (at most maxLeg), straight or on a detour after
 * blocked legs; under minLeg of it, wait for the night. With no day and night it walks on. Pure.
 */
export function homewardStep (f: HomewardFacts, s: HomewardSettings = HOMEWARD_DEFAULTS): HomewardStep {
  if (!f.home) return { do: 'none', why: 'no home here' }
  if (f.busy) return { do: 'none', why: f.busy }
  const dist = Math.hypot(f.home.x - f.pos.x, f.home.z - f.pos.z)
  if (dist <= s.arriveWithin) return f.going ? { do: 'arrive', why: `home is ${Math.round(dist)} blocks off` } : { do: 'none', why: 'home' }
  if (!f.going && dist <= s.minDistance) return { do: 'none', why: `home is only ${Math.round(dist)} blocks off` }
  const night = f.daylightMs === 0
  if (night) {
    if (f.sealed) return { do: 'wait', why: `under cover for the night, ${Math.round(dist)} blocks from home` }
    if ((f.shelterFails ?? 0) >= s.shelterTries) return { do: 'wait', why: `no shelter tonight after ${f.shelterFails} tries, waiting for the morning` }
    return { do: 'shelter', why: `night, ${Math.round(dist)} blocks from home: under cover until morning` }
  }
  if ((f.blockedLegs ?? 0) >= s.maxBlocked) return { do: 'wait', why: `${f.blockedLegs} legs in a row got nowhere` }
  // daylight left for walking, blocks (no day and night: a full leg)
  const light = f.daylightMs === null ? Infinity : s.speed * Math.max(0, f.daylightMs / 1000 - s.duskS)
  const reach = Math.min(s.maxLeg, light)
  if (dist <= Math.max(s.arriveWithin, reach)) return { do: 'arrive', why: `home is ${Math.round(dist)} blocks off, there before dusk` }
  if (reach < s.minLeg) return { do: 'wait', why: `${Math.round((f.daylightMs ?? 0) / 1000)} s of daylight left: too little for a leg, under cover once it is dark` }
  const straight = headingTo(f.pos, f.home)
  const blocks = Math.round(Math.min(reach, dist - s.arriveWithin / 2))
  // the detour for the blocked legs so far, then the next ones, then wider ones: the first whose leg
  // keeps clear of where it died lately (Pax walked into an ocean monument's guardians 5 times in 25 minutes)
  const first = s.detours.length ? (f.blockedLegs ?? 0) % s.detours.length : 0
  const tries = [...s.detours.slice(first), ...s.detours.slice(0, first), 100, -100, 120, -120]
  if (!tries.length) tries.push(0)
  const clear = (deg: number) => !(f.dangers ?? []).some(d => segmentDistance(d, f.pos, pointToward(f.pos, straight + deg, blocks)) < s.dangerRadius)
  const detour = tries.find(clear)
  if (detour === undefined) return { do: 'wait', why: `every way home from here passes where I died lately` }
  const heading = straight + detour
  const avoided = detour !== tries[0]
  // the time a leg may take: twice the walk at speed (paths wind, detours), at least a minute
  const minutes = Math.min(30, Math.max(1, Math.ceil(blocks / s.speed * 2 / 60)))
  return {
    do: 'leg',
    target: pointToward(f.pos, heading, blocks),
    blocks,
    minutes,
    heading,
    detour,
    why: `${Math.round(dist)} blocks from home: a ${blocks}-block leg${detour ? ` (${detour > 0 ? '+' : ''}${detour} degrees round ${avoided ? 'where I died lately' : 'what blocked the last one'})` : ''}`
  }
}

/** Distance from `p` to the segment a-b, blocks. Pure. */
export function segmentDistance (p: XZ, a: XZ, b: XZ): number {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const len2 = dx * dx + dz * dz
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz))
}

/** After a leg: blocked legs in a row (a leg that moved under `blockedMoved` blocks counts). Pure. */
export function afterLeg (blockedLegs: number, moved: number, blockedMoved = 16): number {
  return moved < blockedMoved ? blockedLegs + 1 : 0
}
