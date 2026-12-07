// Groups the cells a block scan found (scan_blocks, in buildJob.ts) into clusters of touching
// cells, biggest first, each with its size and box: "where is the water in the cathedral" in a
// few lines instead of thousands of positions. Pure. Unit tests: test/scan-plan.test.ts.

export interface P3 { x: number, y: number, z: number }
export interface Cluster { count: number, min: P3, max: P3 }

/** Clusters of cells touching on a face, an edge or a corner, biggest first. Pure. */
export function clusters (cells: readonly P3[]): Cluster[] {
  const k = (p: P3) => `${p.x},${p.y},${p.z}`
  const left = new Map(cells.map(c => [k(c), c]))
  const out: Cluster[] = []
  for (const start of cells) {
    if (!left.has(k(start))) continue
    left.delete(k(start))
    const min = { ...start }
    const max = { ...start }
    let count = 0
    const stack = [start]
    while (stack.length) {
      const c = stack.pop()!
      count++
      min.x = Math.min(min.x, c.x); min.y = Math.min(min.y, c.y); min.z = Math.min(min.z, c.z)
      max.x = Math.max(max.x, c.x); max.y = Math.max(max.y, c.y); max.z = Math.max(max.z, c.z)
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const n = left.get(`${c.x + dx},${c.y + dy},${c.z + dz}`)
        if (n) { left.delete(k(n)); stack.push(n) }
      }
    }
    out.push({ count, min, max })
  }
  return out.sort((a, b) => b.count - a.count)
}

/** "1187 water in 3 places: 1100 at 164 61 -180 .. 230 62 -102; ..." Pure. */
export function fmtScan (name: string, cells: readonly P3[], max = 8): string {
  if (!cells.length) return `no ${name} there`
  const cs = clusters(cells)
  const at = (p: P3) => `${p.x} ${p.y} ${p.z}`
  const lines = cs.slice(0, max).map(c => `${c.count} at ${at(c.min)}${c.count > 1 ? ` .. ${at(c.max)}` : ''}`)
  return `${cells.length} ${name} in ${cs.length} place${cs.length === 1 ? '' : 's'}: ${lines.join('; ')}${cs.length > max ? `; and ${cs.length - max} smaller` : ''}`
}
