// Watches digs for the server's refusals (spawn protection, claims): a refused break comes
// back as the old block within a moment. The agent then records a protected area
// (core/protection.ts) and the adapter re-plans around it.
import type { Bot } from 'mineflayer'

const REFUSAL_WINDOW_MS = 800

/**
 * Watches this session's digs for refusals. `onRefused` gets the block position; the agent
 * records the zone and re-plans. A refusal is the old block sent back right after the dig, or
 * sent back while digging with no air after it (vanilla spawn protection refuses at the start).
 * `onAllowed` gets a dug block the server sent air for: it let the break through (proof the
 * spot is not protected).
 */
export function watchRefusedDigs (bot: Bot, onRefused: (pos: { x: number, y: number, z: number }) => void, onAllowed?: (pos: { x: number, y: number, z: number }) => void): () => void {
  const recent = new Map<string, number>()
  // what each dug block was: a refusal restores that same block, while a different block
  // there right after is our own next placement (a creative build digs and places within
  // 200 ms, which used to count as a refusal and fenced off the build site)
  const broken = new Map<string, string>()
  // Right after (re)connecting the server resends state and can roll back late digs: ignore.
  const quietUntil = Date.now() + 10_000
  const key = (p: { x: number, y: number, z: number }) => `${p.x},${p.y},${p.z}`
  const pending = new Set<ReturnType<typeof setTimeout>>()
  /** Digs refused since they were made: key -> the dig's time. */
  const refusedDigs = new Map<string, number>()
  /** The block sent back while a dig ran (vanilla refuses at the start): key -> its name and state. */
  const echoed = new Map<string, { name: string, state: number }>()
  /** Air sent for a dug cell after the dig: key -> when (the server took the break). */
  const airAfter = new Map<string, number>()
  const refuse = (p: { x: number, y: number, z: number }, t: number) => {
    refusedDigs.set(key(p), t)
    if (refusedDigs.size > 256) refusedDigs.delete(refusedDigs.keys().next().value!)
    onRefused(p)
  }
  const onDug = (block: { position: { x: number, y: number, z: number } }) => {
    const p = { x: block.position.x, y: block.position.y, z: block.position.z }
    const k = key(p)
    const t0 = Date.now()
    recent.set(k, t0)
    const echo = echoed.get(k)
    echoed.delete(k)
    airAfter.delete(k)
    if (t0 < quietUntil) return
    const was = broken.get(k)
    // after the refusal window: air sent since, the server took it (let through); the old block
    // sent back at the start and nothing since, refused (mineflayer shows air there regardless)
    const t = setTimeout(() => {
      pending.delete(t)
      const r = refusedDigs.get(k)
      if (r !== undefined && r >= t0) return // refused meanwhile
      const air = airAfter.get(k)
      airAfter.delete(k)
      if (air !== undefined && air >= t0) { onAllowed?.(p); return }
      if (echo && (!was || echo.name === was)) {
        // mineflayer set the cell to air when it finished: show the block again, or every planner walks into it
        try { (bot.world as { setBlockStateId?: (p: unknown, s: number) => void }).setBlockStateId?.(block.position, echo.state) } catch {}
        refuse(p, t0)
      }
    }, REFUSAL_WINDOW_MS + 200)
    pending.add(t)
  }
  const onUpdate = (old: { name?: string, type?: number } | null, now: { type?: number, position?: { x: number, y: number, z: number } } | null) => {
    if (old && now?.position && now.type === 0 && old.type !== 0 && old.name) broken.set(key(now.position), old.name)
  }
  const onChange = (packet: any) => {
    const l = packet?.location
    if (!l) return
    const k = key(l)
    const name = bot.registry.blocksByStateId[packet.type]?.name
    const isAir = packet.type === 0 || name === 'air' || name === 'cave_air'
    const target = (bot as { targetDigBlock?: { position?: { x: number, y: number, z: number } } | null }).targetDigBlock?.position
    if (target && key(target) === k) {
      // during the dig: an echo of the block (vanilla's refusal, or NeoForge's echo before air)
      if (isAir) echoed.delete(k)
      else if (name) echoed.set(k, { name, state: packet.type })
      if (echoed.size > 64) echoed.delete(echoed.keys().next().value!)
      return
    }
    const t = recent.get(k)
    if (!t) return
    if (isAir) { airAfter.set(k, Date.now()); return }
    recent.delete(k)
    const was = broken.get(k)
    broken.delete(k)
    if (Date.now() < quietUntil) return
    if (was && name && name !== was) return // something else placed there, not the old block back
    if (Date.now() - t < REFUSAL_WINDOW_MS) refuse(l, t)
  }
  const onAborted = (block: { position?: { x: number, y: number, z: number } } | null) => { if (block?.position) echoed.delete(key(block.position)) }
  bot.on('diggingCompleted', onDug)
  bot.on('diggingAborted', onAborted)
  bot.on('blockUpdate', onUpdate as any)
  // mineflayer drops every diggingCompleted and diggingAborted listener on a 'death' event (seen
  // in scenarios without the bot dying, which left refusals unwatched): re-attach on respawn, and
  // check every few seconds
  const reattach = () => {
    if (!bot.listeners('diggingCompleted').includes(onDug as never)) bot.on('diggingCompleted', onDug)
    if (!bot.listeners('diggingAborted').includes(onAborted as never)) bot.on('diggingAborted', onAborted)
  }
  bot.on('respawn', reattach)
  bot._client.on('block_change', onChange)
  const prune = setInterval(() => { reattach(); const now = Date.now(); for (const [k, t] of recent) if (now - t > 5000) { recent.delete(k); broken.delete(k); airAfter.delete(k) } if (broken.size > 1000) broken.clear() }, 5000)
  return () => {
    for (const t of pending) clearTimeout(t)
    pending.clear()
    bot.off('diggingCompleted', onDug)
    bot.off('diggingAborted', onAborted)
    bot.off('blockUpdate', onUpdate as any)
    bot.off('respawn', reattach)
    bot._client.removeListener('block_change', onChange)
    clearInterval(prune)
  }
}
