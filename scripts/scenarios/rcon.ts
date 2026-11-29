// A small RCON client (the Source RCON protocol Minecraft speaks) for setting scenarios up on the
// local test server. Commands run one at a time. docs/guide/scenarios.md
import { Socket } from 'node:net'

const AUTH = 3
const EXEC = 2

/** One RCON packet: length, request id, type, body, two NULs (little endian). */
export function encodePacket (id: number, type: number, body: string): Buffer {
  const b = Buffer.from(body, 'utf8')
  const out = Buffer.alloc(14 + b.length)
  out.writeInt32LE(10 + b.length, 0)
  out.writeInt32LE(id, 4)
  out.writeInt32LE(type, 8)
  b.copy(out, 12)
  return out
}

/** Whole packets at the front of `buf`, and what is left over. */
export function decodePackets (buf: Buffer): { packets: { id: number, type: number, body: string }[], rest: Buffer } {
  const packets: { id: number, type: number, body: string }[] = []
  let off = 0
  while (buf.length - off >= 4) {
    const len = buf.readInt32LE(off)
    if (buf.length - off - 4 < len) break
    packets.push({ id: buf.readInt32LE(off + 4), type: buf.readInt32LE(off + 8), body: buf.toString('utf8', off + 12, off + 4 + len - 2) })
    off += 4 + len
  }
  return { packets, rest: buf.subarray(off) }
}

export class Rcon {
  private sock: Socket | null = null
  private buf: Buffer = Buffer.alloc(0)
  private nextId = 1
  private waiting = new Map<number, { resolve: (s: string) => void, reject: (e: Error) => void, parts: string[] }>()
  private chain: Promise<unknown> = Promise.resolve()
  private readonly host: string
  private readonly port: number
  private readonly password: string
  private readonly timeoutMs: number

  constructor (opts: { host: string, port: number, password: string, timeoutMs?: number }) {
    this.host = opts.host
    this.port = opts.port
    this.password = opts.password
    this.timeoutMs = opts.timeoutMs ?? 10_000
  }

  async connect (): Promise<void> {
    const sock = new Socket()
    this.sock = sock
    await new Promise<void>((resolve, reject) => {
      const to = setTimeout(() => { sock.destroy(); reject(new Error(`rcon: no answer from ${this.host}:${this.port}`)) }, this.timeoutMs)
      sock.once('error', e => { clearTimeout(to); reject(e) })
      sock.connect(this.port, this.host, () => { clearTimeout(to); resolve() })
    })
    sock.on('data', (d: Buffer) => this.onData(d))
    sock.on('error', e => this.failAll(e))
    sock.on('close', () => this.failAll(new Error('rcon: connection closed')))
    const id = this.nextId++
    const auth = new Promise<string>((resolve, reject) => this.waiting.set(id, { resolve, reject, parts: [] }))
    sock.write(encodePacket(id, AUTH, this.password))
    await this.withTimeout(auth, 'auth')
  }

  private onData (d: Buffer): void {
    const { packets, rest } = decodePackets(Buffer.concat([this.buf, d]))
    this.buf = rest
    for (const p of packets) {
      if (p.id === -1) { this.failAll(new Error('rcon: wrong password')); continue }
      const w = this.waiting.get(p.id)
      if (!w) continue
      // auth answers with an empty RESPONSE_VALUE first, then AUTH_RESPONSE (type 2)
      if (p.type === 0) w.parts.push(p.body)
      if (p.type === 2 || p.type === 0) {
        this.waiting.delete(p.id)
        w.resolve(w.parts.join(''))
      }
    }
  }

  private failAll (e: Error): void {
    for (const w of this.waiting.values()) w.reject(e)
    this.waiting.clear()
  }

  private async withTimeout<T> (p: Promise<T>, what: string): Promise<T> {
    let to: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([p, new Promise<T>((_r, reject) => { to = setTimeout(() => reject(new Error(`rcon: ${what} timed out`)), this.timeoutMs) })])
    } finally { if (to) clearTimeout(to) }
  }

  /** Runs one command (no leading slash needed) and returns the server's answer. */
  command (cmd: string): Promise<string> {
    const run = async (): Promise<string> => {
      if (!this.sock) throw new Error('rcon: not connected')
      const id = this.nextId++
      const answer = new Promise<string>((resolve, reject) => this.waiting.set(id, { resolve, reject, parts: [] }))
      this.sock.write(encodePacket(id, EXEC, cmd.replace(/^\//, '')))
      return this.withTimeout(answer, cmd.slice(0, 60))
    }
    const next = this.chain.then(run, run)
    this.chain = next.catch(() => {})
    return next
  }

  close (): void {
    this.sock?.destroy()
    this.sock = null
  }
}
