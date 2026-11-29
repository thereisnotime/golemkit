// Which tools a model sees per request, and how the rest stay reachable. Sending every action
// schema (~140 tools, ~28k tokens) on every model round trip was most of each request, so by
// default a model gets a small core set plus meta tools: find_tool (search the catalog by
// words, returns compact signatures), describe_tool (full description and schema of one) and
// run_tool (call any catalog action by name). The listed set is static per bot and in a fixed
// order, so it stays byte-identical between requests (prompt caching). Pure functions.
import type { ToolSpec } from './types.ts'

export interface ToolSelectionOptions {
  /** 'core' (default): core set + find_tool/describe_tool/run_tool. 'all': every tool listed, as before. */
  mode?: 'core' | 'all'
  /** Actions listed directly in core mode (others go through run_tool). Default DEFAULT_CORE. */
  core?: string[]
  /** Added to the core set (keeps the defaults). */
  addCore?: string[]
  /** Built-in tools left out of the list in core mode (still callable through run_tool). Default DEFAULT_HIDDEN_BUILTINS. */
  hideBuiltins?: string[]
  /** Max characters of a listed tool's description in core mode. Default 240. */
  maxDescriptionChars?: number
  /** Max characters of a parameter description in core mode. Default 90. */
  maxParamDescriptionChars?: number
  /** Tool signatures suggested in the user message for the turn's request (0 = off). Default 5. */
  hints?: number
}

/** Actions a companion uses in most turns; everything else is found with find_tool. */
export const DEFAULT_CORE = ['stop', 'come', 'follow', 'goto', 'inventory', 'eat', 'craft', 'gather_materials', 'build', 'go_home']

/** Built-ins whose content is already in the prompt (recent chat, the goal, the skill index). */
export const DEFAULT_HIDDEN_BUILTINS = ['recent_chat', 'goal_status', 'list_skills']

export const META_TOOLS = ['find_tool', 'describe_tool', 'run_tool']

/** Cuts text at a sentence (or word) boundary near `max` characters. */
export function shortText (text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const sentence = cut.lastIndexOf('. ')
  if (sentence > max * 0.5) return cut.slice(0, sentence + 1)
  const word = cut.lastIndexOf(' ')
  return `${cut.slice(0, word > max * 0.5 ? word : max).trimEnd()}...`
}

/** A JSON schema with long parameter descriptions shortened (recursively), nothing else changed. */
export function compactSchema (schema: Record<string, unknown>, maxParamChars: number): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (!v || typeof v !== 'object') return v
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = k === 'description' && typeof x === 'string' ? shortText(x, maxParamChars) : walk(x)
    }
    return out
  }
  return walk(schema) as Record<string, unknown>
}

/** One property's type as a short string: integer, string, a|b|c, string[]. */
function typeOf (p: Record<string, any>): string {
  if (Array.isArray(p.enum)) return p.enum.slice(0, 8).join('|') + (p.enum.length > 8 ? '|...' : '')
  if (p.const !== undefined) return JSON.stringify(p.const)
  if (Array.isArray(p.anyOf)) return [...new Set(p.anyOf.map((x: Record<string, any>) => typeOf(x)))].join('|')
  if (p.type === 'array') return `${p.items ? typeOf(p.items) : 'any'}[]`
  if (Array.isArray(p.type)) return p.type.join('|')
  return p.type ?? 'any'
}

/** `name(a: integer, b?: string)` from a tool's schema. */
export function signature (t: ToolSpec): string {
  const props = (t.inputSchema.properties ?? {}) as Record<string, Record<string, any>>
  const required = new Set((t.inputSchema.required as string[] | undefined) ?? [])
  const params = Object.entries(props).map(([k, p]) => `${k}${required.has(k) ? '' : '?'}: ${typeOf(p)}`)
  return `${t.name}(${params.join(', ')})`
}

/** `signature: short description` lines, the form find_tool and the per-turn hints use. */
export function fmtToolLine (t: ToolSpec, maxDesc = 140): string {
  return `${signature(t)}: ${shortText(t.description, maxDesc)}`
}

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'and', 'or', 'me', 'my', 'you', 'your', 'it', 'is', 'are', 'can', 'could', 'please', 'some', 'for', 'in', 'on', 'at', 'with', 'go', 'get', 'do', 'what', 'how', 'this', 'that', 'pax', 'hey'])

/** Words of a request, lower-case, without filler; plural "s" also matches the singular. */
export function words (text: string): string[] {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9_]+/).flatMap(w => w.split('_')).filter(w => w.length > 2 && !STOP.has(w)))]
}

/**
 * Catalog tools ranked against a query: a word in the name counts 3, in the description 1
 * (prefix match, so "chop" finds chop_tree and "farms" finds farm). Ties keep catalog order.
 */
export function searchTools (catalog: ToolSpec[], query: string, limit = 10, minScore = 1): ToolSpec[] {
  const ws = words(query)
  if (!ws.length) return []
  const stem = (w: string) => (w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w)
  return catalog
    .map((t, i) => {
      const nameWords = t.name.toLowerCase().split('_')
      const desc = t.description.toLowerCase()
      let score = 0
      for (const w0 of ws) {
        const w = stem(w0)
        if (nameWords.some(n => n.startsWith(w) || w.startsWith(n) && n.length > 3)) score += 3
        else if (desc.includes(w)) score += 1
      }
      return { t, i, score }
    })
    .filter(x => x.score >= minScore && x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map(x => x.t)
}

/**
 * The tools listed to the model. `builtins` (observe, reply, goals, skills...) come first in
 * their order, then the core actions in catalog order, then the meta tools. In 'all' mode
 * everything is listed unchanged.
 */
export function selectTools (builtins: ToolSpec[], actions: ToolSpec[], meta: ToolSpec[], opts: ToolSelectionOptions = {}): ToolSpec[] {
  if ((opts.mode ?? 'core') === 'all') return [...builtins, ...actions]
  const core = new Set([...(opts.core ?? DEFAULT_CORE), ...(opts.addCore ?? [])])
  const hidden = new Set(opts.hideBuiltins ?? DEFAULT_HIDDEN_BUILTINS)
  const maxDesc = opts.maxDescriptionChars ?? 240
  const maxParam = opts.maxParamDescriptionChars ?? 90
  const trim = (t: ToolSpec): ToolSpec => ({ name: t.name, description: shortText(t.description, maxDesc), inputSchema: compactSchema(t.inputSchema, maxParam) })
  return [
    ...builtins.filter(t => !hidden.has(t.name)).map(trim),
    ...actions.filter(t => core.has(t.name)).map(trim),
    ...meta
  ]
}
