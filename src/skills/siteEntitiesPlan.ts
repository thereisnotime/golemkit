// Things on a build site that aren't blocks: a boat or a minecart left where the design goes is
// never dug by the clearing (it reads blocks) and holds up the cells it sits in. Pure.

/** Empty boats, rafts and plain minecarts. Chest boats and storage minecarts hold someone's things: left. */
const VEHICLE = /^(?:[a-z_]+_boat|bamboo_raft|minecart)$/

export interface SiteEntity { id: number, name: string, x: number, y: number, z: number, riders: number }

/** The empty vehicles standing in the site's cells (inSite gets the block cell the entity is in). */
export function strayVehicles (entities: readonly SiteEntity[], inSite: (p: { x: number, y: number, z: number }) => boolean): SiteEntity[] {
  return entities.filter(e => VEHICLE.test(e.name) && !e.name.includes('chest') && e.riders === 0 &&
    inSite({ x: Math.floor(e.x), y: Math.floor(e.y), z: Math.floor(e.z) }))
}
