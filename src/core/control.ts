// The operator's control socket: <dataDir>/control.sock, a Unix socket only the bot's own user
// account can open (mode 0600, nothing on the network). One JSON request per line, one JSON
// answer per line:
//   {"op":"act","action":"build_upkeep","params":{}}   runs an action as the owner would order it
//   {"op":"say","text":"hello"}                          a chat line
//   {"op":"cmd","text":"/tp @e[type=wolf] 0 70 0"}       a server command (the bot's own permissions)
//   {"op":"status"}                                      the status snapshot
//   {"op":"actions"}                                     the action names
// The CLI side is `cli.ts ctl` (just ctl <bot> ...). Game-agnostic: it goes through agent.act,
// agent.say and agent.command only.

import { createServer, type Server, type Socket } from 'node:net'
import { chmodSync, existsSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent } from './agent.ts'
import { PRIORITY } from './action.ts'

export type ControlRequest =
  | { op: 'act', action: string, params?: unknown }
  | { op: 'say', text: string }
  | { op: 'cmd', text: string }
  | { op: 'status' }
  | { op: 'actions' }

export interface ControlAnswer { ok: boolean, message: string, data?: unknown }

export const controlSocketPath = (dataDir: string): string => join(dataDir, 'control.sock')

/** Answers one request (exported for tests). */
export async function handleControl (agent: Agent, req: ControlRequest): Promise<ControlAnswer> {
  switch (req?.op) {
    case 'act': {
      if (typeof req.action !== 'string') return { ok: false, message: 'act needs "action"' }
      // as the first owner, so owner-only actions work; "operator" when the bot has no owners
      const name = agent.owners[0] ?? 'operator'
      agent.log.info('control: act', { action: req.action })
      const r = await agent.act(req.action, req.params ?? {}, { caller: { kind: 'player', name }, priority: PRIORITY.player })
      return { ok: r.ok, message: r.message, ...(r.data !== undefined ? { data: r.data } : {}) }
    }
    case 'say': {
      if (typeof req.text !== 'string' || !req.text.trim()) return { ok: false, message: 'say needs "text"' }
      agent.log.info('control: say', { text: req.text.slice(0, 120) })
      agent.say(req.text)
      return { ok: true, message: 'queued' }
    }
    case 'cmd': {
      if (typeof req.text !== 'string') return { ok: false, message: 'cmd needs "text"' }
      agent.log.info('control: command', { command: req.text.slice(0, 120) })
      const sent = await agent.command(req.text)
      return { ok: sent, message: sent ? 'sent' : 'refused (must start with /, one line, at most 256 characters, and the bot connected)' }
    }
    case 'status':
      return { ok: true, message: 'status', data: agent.status.snapshot() }
    case 'actions':
      return { ok: true, message: 'actions', data: agent.listActions().map(a => a.name).sort() }
    default:
      return { ok: false, message: 'unknown op (act, say, cmd, status, actions)' }
  }
}

export class ControlSocket {
  private server: Server | null = null
  private readonly sockets = new Set<Socket>()
  readonly file: string
  private readonly agent: Agent

  constructor (agent: Agent) {
    this.agent = agent
    this.file = controlSocketPath(agent.dataDir)
  }

  start (): void {
    if (this.server) return
    try { if (existsSync(this.file)) unlinkSync(this.file) } catch {}
    const server = createServer(sock => {
      this.sockets.add(sock)
      sock.on('close', () => this.sockets.delete(sock))
      sock.on('error', () => {})
      let buf = ''
      sock.on('data', chunk => {
        buf += chunk.toString('utf8')
        if (buf.length > 64 * 1024) { sock.destroy(); return }
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          let req: ControlRequest
          try { req = JSON.parse(line) } catch { sock.write(JSON.stringify({ ok: false, message: 'not JSON' }) + '\n'); continue }
          void handleControl(this.agent, req)
            .catch(e => ({ ok: false, message: (e as Error).message }))
            .then(a => { if (!sock.destroyed) sock.write(JSON.stringify(a) + '\n') })
        }
      })
    })
    server.on('error', e => this.agent.log.warn(`control socket: ${e.message}`))
    server.listen(this.file, () => {
      try { chmodSync(this.file, 0o600) } catch {}
      this.agent.log.info('control socket ready', { file: this.file })
    })
    this.server = server
  }

  stop (): void {
    for (const s of this.sockets) s.destroy()
    this.sockets.clear()
    this.server?.close()
    this.server = null
    try { if (existsSync(this.file)) unlinkSync(this.file) } catch {}
  }
}
