// Bounding what goes back to the model: the recent-history window (by tokens, older events
// folded into one summary line), large tool results (head and tail kept, the rest behind a
// fetch handle) and stale tool results inside a turn's transcript (only the latest world
// snapshot kept in full). Pure functions; runtime.ts, tools.ts and the in-process providers use them.
import type { MemoryEvent } from './memory.ts'
import { fmtEvent } from './memory.ts'

const tokens = (s: string) => Math.ceil(s.length / 4)

/**
 * The newest events whose formatted lines fit in `maxTokens` (at least `minEvents` if there
 * are that many), oldest first, and the older ones that didn't fit.
 */
export function windowEvents (events: MemoryEvent[], maxTokens: number, minEvents = 4): { kept: MemoryEvent[], dropped: MemoryEvent[] } {
  let used = 0
  let i = events.length
  while (i > 0) {
    const t = tokens(fmtEvent(events[i - 1]!)) + 1
    if (used + t > maxTokens && events.length - i >= minEvents) break
    used += t
    i--
  }
  return { kept: events.slice(i), dropped: events.slice(0, i) }
}

/**
 * One short line for events that fell out of the window: who talked (and the last thing the
 * owner-side speaker asked), which actions ran and how many failed. No model call.
 */
export function summarizeEvents (events: MemoryEvent[], maxChars = 400): string {
  if (!events.length) return ''
  const speakers = new Map<string, number>()
  const actions = new Map<string, { n: number, failed: number }>()
  let lastAsk: MemoryEvent | undefined
  let lastSelf: MemoryEvent | undefined
  for (const e of events) {
    if ((e.kind === 'chat' || e.kind === 'whisper') && e.from) { speakers.set(e.from, (speakers.get(e.from) ?? 0) + 1); lastAsk = e }
    if (e.kind === 'self') lastSelf = e
    if (e.kind === 'action') {
      const name = e.text.split(/[\s:]/)[0] || 'action'
      const a = actions.get(name) ?? { n: 0, failed: 0 }
      a.n++
      if (/\b(failed|error)\b/i.test(e.text)) a.failed++
      actions.set(name, a)
    }
  }
  const parts: string[] = []
  if (speakers.size) parts.push(`talked with ${[...speakers].map(([p, n]) => `${p} (${n})`).join(', ')}`)
  if (lastAsk) parts.push(`last asked: "${lastAsk.text.slice(0, 100)}" (${lastAsk.from})`)
  if (lastSelf) parts.push(`you said: "${lastSelf.text.slice(0, 80)}"`)
  if (actions.size) parts.push(`actions ${[...actions].map(([a, s]) => `${a} x${s.n}${s.failed ? ` (${s.failed} failed)` : ''}`).join(', ')}`)
  const line = `${events.length} earlier lines: ${parts.join('; ')}`
  return line.length > maxChars ? line.slice(0, maxChars - 3) + '...' : line
}

/**
 * A tool result cut to `max` characters: the head (two thirds) and the tail, with a marker that
 * says how much was cut and how to read the rest (`fetch_result id=N`).
 */
export function truncateResult (text: string, max: number, handle?: number): string {
  if (text.length <= max) return text
  const marker = `\n...[${text.length - max} chars cut${handle !== undefined ? `; fetch_result id=${handle} offset=N reads the full result` : ''}]...\n`
  const room = Math.max(40, max - marker.length)
  const head = Math.ceil(room * 2 / 3)
  return text.slice(0, head) + marker + text.slice(text.length - (room - head))
}

/** One tool result in a turn's transcript, oldest first (what the in-process providers send back). */
export interface TranscriptResult {
  name: string
  text: string
}

export interface TranscriptOptions {
  /** Tool results whose name matches are world snapshots: only the newest stays in full. Default observe/status/inventory. */
  snapshotTools?: string[]
  /** Results older than the newest `keepFull` are cut to `oldMaxChars`. Default 2. */
  keepFull?: number
  /** Default 300. */
  oldMaxChars?: number
  /** Total characters of tool results allowed in the transcript; older ones shrink first. Default 12000 (~3k tokens). */
  maxTotalChars?: number
}

/**
 * New texts for a turn's tool results so the transcript stays bounded: older snapshots of the
 * same tool are replaced by a pointer to the latest, results older than the newest few are cut,
 * and if the total is still over budget the oldest are cut further (never the newest one). Returns texts in the same
 * order; unchanged entries keep their text.
 */
export function compactTranscript (results: TranscriptResult[], opts: TranscriptOptions = {}): string[] {
  const snap = new Set(opts.snapshotTools ?? ['observe', 'status', 'inventory', 'pos', 'hp', 'goal_status'])
  const keepFull = opts.keepFull ?? 2
  const oldMax = opts.oldMaxChars ?? 300
  const maxTotal = opts.maxTotalChars ?? 12_000
  const out = results.map(r => r.text)
  const latest = new Map<string, number>()
  results.forEach((r, i) => { if (snap.has(r.name)) latest.set(r.name, i) })
  results.forEach((r, i) => {
    if (snap.has(r.name) && latest.get(r.name) !== i) out[i] = `(older ${r.name} result dropped; a newer one follows)`
    else if (!snap.has(r.name) && i < results.length - keepFull && out[i]!.length > oldMax) out[i] = truncateResult(out[i]!, oldMax)
  })
  let total = out.reduce((a, s) => a + s.length, 0)
  for (let i = 0; i < out.length - 1 && total > maxTotal; i++) {
    const short = out[i]!.length > 120 ? truncateResult(out[i]!, 120) : out[i]!
    total -= out[i]!.length - short.length
    out[i] = short
  }
  return out
}
