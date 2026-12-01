// Passing a gate, pure: which block to use to open it, and which to use behind the bot to shut it
// (gate.ts reads the world into this and runs it). The pathfinder can't use doors (it would dig
// through the wall instead), so every walk through a base's gate goes through here: base projects'
// inside stages, go_home and anything else that wants in or out. Tests: test/gate-plan.test.ts.
//
// A wooden door is opened and shut by hand. An iron door (the fortress gate on Hard: zombies,
// husks and vindicators break wooden doors) only opens on redstone: a lever on the wall face next
// to it on each side. Mobs can't use levers; a pressure plate outside would let a zombie in, and an
// arrow presses a wooden button. The levers power the wall block they hang on, which powers the
// door, so the door is open while either lever is on: the bot flips the lever on its side, walks
// through, then turns that lever (and any other left on) off again from the other side, reaching
// back through the doorway.

export interface GP { x: number, y: number, z: number }

/** A base's gate: the door's lower half, the spot in front of it outside and the first one inside. */
export interface Gate { door: GP, outside: GP, inside: GP }

/** Places a lever next to the door can hang, per side: on the wall columns either side of the door, at its two heights. */
export function leverSpots (g: Gate): { inside: GP[], outside: GP[] } {
  const ix = Math.sign(g.inside.x - g.door.x); const iz = Math.sign(g.inside.z - g.door.z)
  // along the wall: perpendicular to the way through
  const sx = iz !== 0 ? 1 : 0; const sz = ix !== 0 ? 1 : 0
  const inside: GP[] = []; const outside: GP[] = []
  for (const s of [1, -1]) {
    for (const dy of [0, 1]) {
      const x = g.door.x + sx * s; const y = g.door.y + dy; const z = g.door.z + sz * s
      inside.push({ x: x + ix, y, z: z + iz })
      outside.push({ x: x - ix, y, z: z - iz })
    }
  }
  return { inside, outside }
}

export interface GateFacts {
  /** The block at the door's lower half (null: not loaded or nothing there). */
  door: { name: string, open: boolean } | null
  /** Levers found at leverSpots, per side, with whether they are on. */
  levers: { inside: { at: GP, on: boolean }[], outside: { at: GP, on: boolean }[] }
  /** The side the bot is on now. */
  from: 'inside' | 'outside'
}

export type GateUse = { by: 'door' } | { by: 'lever', at: GP }

export type GatePass =
  | { ok: true, kind: 'wood' | 'iron', open: GateUse | null, close: GateUse[], why: string }
  | { ok: false, why: string }

export const isIronDoor = (name: string) => name === 'iron_door'
export const isDoor = (name: string) => /_door$/.test(name)

/**
 * How to pass: what to use to open (null when it stands open already), and what to use from the
 * other side to shut it again. Fails when there is no door, or an iron door with no lever on the
 * bot's side (and it isn't open). Pure.
 */
export function planGatePass (f: GateFacts): GatePass {
  if (!f.door || !isDoor(f.door.name)) return { ok: false, why: f.door ? `no door at the gate (${f.door.name})` : 'no door at the gate' }
  if (!isIronDoor(f.door.name)) {
    return { ok: true, kind: 'wood', open: f.door.open ? null : { by: 'door' }, close: [{ by: 'door' }], why: `${f.door.name}: open it, walk through, shut it` }
  }
  const mine = f.levers[f.from]
  const other = f.levers[f.from === 'inside' ? 'outside' : 'inside']
  const on = [...mine, ...other].filter(l => l.on).map(l => ({ by: 'lever' as const, at: l.at }))
  if (f.door.open || on.length) {
    // open already (a lever left on): through, then every lever that is on goes off
    return { ok: true, kind: 'iron', open: null, close: on, why: on.length ? `iron door open (${on.length} lever${on.length === 1 ? '' : 's'} on): walk through, turn ${on.length === 1 ? 'it' : 'them'} off` : 'iron door open with no lever on: walk through' }
  }
  const lever = mine[0]
  if (!lever) return { ok: false, why: `iron door with no lever on the ${f.from} side` }
  const use = { by: 'lever' as const, at: lever.at }
  return { ok: true, kind: 'iron', open: use, close: [use], why: `iron door: lever on the ${f.from} side on, walk through, the same lever off from the other side` }
}

/** The position a use acts on, the door's own for `by: 'door'`. Pure. */
export function useAt (u: GateUse, g: Gate): GP {
  return u.by === 'door' ? g.door : u.at
}

/** The gate side a point is on: inside when its column is in the interior box. Pure. */
export function sideOf (p: { x: number, z: number }, box: { x0: number, z0: number, x1: number, z1: number }): 'inside' | 'outside' {
  const x = Math.floor(p.x); const z = Math.floor(p.z)
  return x >= box.x0 && x <= box.x1 && z >= box.z0 && z <= box.z1 ? 'inside' : 'outside'
}
