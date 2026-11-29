// Request size accounting without calling a model: what a provider sends for one turn
// (system prompt, tool definitions, user message) and how it grows over the turn's model
// round trips (every round trip resends everything plus the transcript so far). Used by
// scripts/llm-context.ts for the breakdown and by tests that keep request sizes within targets.
// Token counts are estimates (about 4 characters per token for prose, a bit less for JSON).
import type { ToolSpec } from './types.ts'

/** Rough token estimate: ~4 chars per token for prose, ~3.3 for JSON (schemas tokenize denser). */
export function estimateTokens (text: string, kind: 'text' | 'json' = 'text'): number {
  return Math.ceil(text.length / (kind === 'json' ? 3.3 : 4))
}

/** The tool definitions as they go over the wire (name, description, input schema). */
export function toolsText (tools: ToolSpec[]): string {
  return JSON.stringify(tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema })))
}

export interface RequestBase {
  system: string
  userMessage: string
  tools: ToolSpec[]
}

export interface PartSize { chars: number, tokens: number }

export interface RequestBreakdown {
  system: PartSize
  tools: PartSize & { count: number }
  user: PartSize
  total: number
}

export function breakdown (r: RequestBase): RequestBreakdown {
  const t = toolsText(r.tools)
  const system = { chars: r.system.length, tokens: estimateTokens(r.system) }
  const tools = { chars: t.length, tokens: estimateTokens(t, 'json'), count: r.tools.length }
  const user = { chars: r.userMessage.length, tokens: estimateTokens(r.userMessage) }
  return { system, tools, user, total: system.tokens + tools.tokens + user.tokens }
}

/** One model round trip's output: optional text, optional tool call with the result the tool gave. */
export interface SimStep {
  text?: string
  call?: { name: string, args: unknown, result: string }
}

export interface TurnSize {
  /** Input tokens of each model request (the last one has no tool call). */
  requests: number[]
  /** Sum over the requests: what a provider reports as the turn's input. */
  totalInput: number
  /** The first request, which is the part a prompt cache can reuse across turns. */
  base: number
}

/**
 * Input tokens over a turn: request k = base + the assistant messages and tool results of
 * steps 0..k-1. `steps` are the model's outputs in order; a step with a call leads to one more request.
 */
export function turnSize (r: RequestBase, steps: SimStep[]): TurnSize {
  const base = breakdown(r).total
  const requests: number[] = [base]
  let transcript = 0
  for (const s of steps) {
    if (!s.call) break
    transcript += estimateTokens(s.text ?? '') + estimateTokens(JSON.stringify({ name: s.call.name, input: s.call.args }), 'json') + 12
    transcript += estimateTokens(s.call.result) + 8
    requests.push(base + transcript)
  }
  return { requests, totalInput: requests.reduce((a, b) => a + b, 0), base }
}

/** Splits a system prompt into its parts (headings and the framework's fixed blocks), with sizes. */
export function systemParts (system: string): { part: string, chars: number, tokens: number }[] {
  const markers = /^(## .+|How you act:|Multi-step requests \(goals\):|Fixing your own code \(autonomy\):|Reporting \(always\):|Style: .+|Extra rules:|Persona: .{0,30})/
  const out: { part: string, lines: string[] }[] = [{ part: 'header', lines: [] }]
  for (const line of system.split('\n')) {
    const m = markers.exec(line)
    if (m) out.push({ part: m[1]!.replace(/^## /, '').slice(0, 40), lines: [] })
    out.at(-1)!.lines.push(line)
  }
  return out.filter(p => p.lines.join('').trim()).map(p => {
    const s = p.lines.join('\n')
    return { part: p.part, chars: s.length, tokens: estimateTokens(s) }
  })
}

/** Splits a user message on its `## ` headings, with sizes. */
export function userParts (user: string): { part: string, chars: number, tokens: number }[] {
  return user.split(/\n(?=## )/).map(s => ({ part: (/^## (.+)/.exec(s)?.[1] ?? 'intro').slice(0, 40), chars: s.length, tokens: estimateTokens(s) }))
}
