// The `autonomy` action: owners ask what autonomy is doing, pause and resume it, or start a run
// now. Never offered to an LLM brain (noTool), like `reload`; the brain has its own narrow
// request_fix tool (src/llm/autonomy.ts). docs/guide/autonomy.md
import { z } from 'zod'
import { defineAction, fail, ok } from '../action.ts'
import { runNotice } from './plan.ts'

export const autonomyAction = defineAction({
  name: 'autonomy',
  description: 'Owners only: autonomy mode (a coding agent fixes problems found in the journal). status: what it is doing; pause / resume; run [note]: start a run now on the worst problem, or on the note.',
  params: z.object({
    cmd: z.enum(['status', 'pause', 'resume', 'run']).optional().describe('status (default), pause, resume or run'),
    note: z.string().max(300).optional().describe('with run: what to work on, in plain words')
  }),
  exclusive: false,
  noTool: true,
  async run ({ agent, caller }, { cmd = 'status', note }) {
    if (caller.kind !== 'player' && caller.kind !== 'system') return fail('only owners can use autonomy')
    if (caller.kind === 'player' && !agent.isOwner(caller.name)) return fail('only owners can use autonomy')
    const a = agent.autonomy
    if (!a) return fail('autonomy is not available: it needs an instance directory (docs/guide/autonomy.md)')
    switch (cmd) {
      case 'status': return ok(a.describe())
      case 'pause': a.pause(); return ok('autonomy paused (a running run finishes)')
      case 'resume': a.resume(); return ok(`autonomy resumed${a.settings.enabled ? '' : ', but autonomy.enabled is off'}`)
      case 'run': {
        const r = a.runNow(note)
        if (!r.ok) return fail(r.message)
        const who = caller.kind === 'player' ? caller.name : null
        if (who) void r.done?.then(rec => agent.whisper(who, runNotice(rec)))
        return ok(r.message)
      }
    }
  }
})
