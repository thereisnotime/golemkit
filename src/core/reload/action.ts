// The `reload` action: an owner says "!reload" (or whispers "reload") and the process loads the
// new code at the next quiet moment without leaving the server. docs/guide/hot-reload.md
import { z } from 'zod'
import { defineAction, fail, ok } from '../action.ts'

export const reloadAction = defineAction({
  name: 'reload',
  description: 'Owners only: load new code for skills, brains and behaviours without leaving the server, at the next quiet moment (not mid-fight, mid-air or under water). force=true skips the wait for a quiet moment; status=true only reports.',
  params: z.object({
    force: z.boolean().optional().describe('reload now even if it is not a quiet moment'),
    status: z.boolean().optional().describe('only say which code generation runs and what is pending')
  }),
  exclusive: false,
  noTool: true,
  async run ({ agent, caller }, { force, status }) {
    // a person (an owner) or the process itself; never an LLM, hook or behaviour
    if (caller.kind !== 'player' && caller.kind !== 'system') return fail('only owners can reload code')
    if (caller.kind === 'player' && !agent.isOwner(caller.name)) return fail('only owners can reload code')
    const r = agent.reloader
    if (!r) return fail('hot reload is not available in this process (run or fleet from the CLI)')
    if (status) return ok(r.describe())
    const who = caller.kind === 'player' ? caller.name : null
    const res = await r.request({ reason: who ? `asked by ${who}` : 'command', force: !!force, ...(who ? { notify: (m: string) => agent.whisper(who, m) } : {}) })
    return res.ok ? ok(res.message) : fail(res.message)
  }
})
