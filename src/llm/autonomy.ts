// The LLM brain and autonomy mode (docs/guide/autonomy.md#asking-in-chat). When the bot runs as an
// instance with autonomy, the model is told that its code can be fixed (a static system prompt
// section), sees a status line on owner chat turns, and gets one narrow tool, request_fix: an
// owner talking to it in this turn asks for a fix, the tool queues an autonomy run on that
// description plus recent evidence, and the owner is whispered the result when the run ends.
// The `autonomy` ! command stays a noTool owner command; this tool can't pause, resume or change
// settings, and agentCommand / check / rules stay profile-only.
import { z } from 'zod'
import type { RunRecord } from '../core/autonomy/plan.ts'
import { runNotice } from '../core/autonomy/plan.ts'
import type { BotTools, TurnScope } from './tools.ts'

/** What the brain needs from the autonomy supervisor (AutonomySupervisor implements it). */
export interface AutonomyHost {
  readonly settings: { llmRequests: boolean }
  llmStatus (): string
  requestFix (note: string, opts: { who: string, force?: boolean, evidence?: string[] }): {
    state: 'started' | 'queued' | 'paused' | 'refused'
    message: string
    done?: Promise<RunRecord>
  }
}

/** The supervisor attached to an agent (agent.autonomy), when the brain may use it (autonomy.llmRequests). */
export function autonomyHostOf (agent: object): AutonomyHost | null {
  const a = (agent as { autonomy?: AutonomyHost | null }).autonomy
  return a && a.settings.llmRequests ? a : null
}

/** The static system prompt section (only when autonomy is available, so the prompt stays cacheable). */
export const AUTONOMY_PROMPT = `
Fixing your own code (autonomy):
- You run as a golemkit instance with autonomy mode. A coding agent can change your code (this bot's repository; fixes for the framework become golemkit pull requests), the change is checked and published, and you pick it up by hot reload. So your code CAN be fixed: never say you can't change your own code.
- When an owner talking to you right now asks you to fix your code or a behaviour ("fix your code, this should not happen"), call request_fix with the problem in plain words: what went wrong, where, what you were doing, what should happen instead. Then tell them in one line what the tool said (started, queued and why, or paused). You will whisper them the result when the run ends.
- Only for an owner who asks in this turn. Don't call it on your own or for anyone else. force=true only when the owner explicitly says to start now or skip the wait.
- The "Autonomy" section of the message shows its status (runs in the last 24 h against the caps, what is running, the last run).`

export interface AutonomyToolOptions {
  host: () => AutonomyHost | null
  isOwner: (player: string) => boolean
  whisper: (player: string, text: string) => void
  /** Recent chat and action lines from the brain's memory, for the run's evidence. */
  evidence: () => string[]
}

/** The answer request_fix gives the model for a host's result. Pure. */
export function fixReply (r: { state: string, message: string }): string {
  switch (r.state) {
    case 'started': return `${r.message}. You'll whisper the owner the result when it ends.`
    case 'queued': return `${r.message}. It starts by itself; you'll whisper the owner the result when it ends.`
    case 'paused': return `${r.message}. An owner can resume it; nothing was queued.`
    default: return r.message
  }
}

/** Registers request_fix on the brain's tools; offered only while a host is available. */
export function registerAutonomyTools (tools: BotTools, opts: AutonomyToolOptions): void {
  tools.define(
    'request_fix',
    'Owners only, and only when the owner talking to you in this turn asks for it: ask autonomy mode to fix your code. Starts or queues a coding run on the problem you describe; the owner is whispered the result (commit, PR or why it failed) when it ends.',
    z.object({
      problem: z.string().min(10).max(300).describe('what went wrong and what should happen instead, in plain words (where, what you were doing)'),
      force: z.boolean().optional().describe('true only if the owner explicitly said to start now / skip the wait between runs')
    }),
    ({ problem, force }: { problem: string, force?: boolean }, scope: TurnScope) => {
      const host = opts.host()
      if (!host) return { ok: false, text: 'autonomy is not available for this bot' }
      const who = scope.speaker
      if (!who || !opts.isOwner(who)) return { ok: false, text: 'only an owner talking to you in this turn can ask for a fix; nothing was started' }
      const r = host.requestFix(problem, { who, force: !!force, evidence: opts.evidence() })
      if (r.done) void r.done.then(rec => opts.whisper(who, runNotice(rec)), () => {})
      return { ok: r.state === 'started' || r.state === 'queued', text: fixReply(r) }
    },
    { available: () => opts.host() !== null }
  )
}
