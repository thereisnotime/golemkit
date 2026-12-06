// The group board on disk: one JSON file per group, shared by the bots of the group running as
// separate processes on the same machine (~/.local/share/golemkit/groups/<group>/board.json by
// default; settings.group.dir or $GOLEMKIT_GROUPS_DIR move it). Every change goes through
// update(): take the lock file (created with O_EXCL; a lock older than staleMs, or one whose
// process is gone, is broken), read the board, apply a pure change from boardPlan.ts, write it to
// a temporary file and rename it over the board (atomic), drop the lock. Reads need no lock.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { normalizeBoard, LEASE_MS, RENEW_MS, type Board } from './boardPlan.ts'

export interface BoardStore {
  readonly path: string
  readonly group: string
  read (): Board
  /** Applies a change under the lock; the board is written only when it changed. */
  update<T> (fn: (b: Board) => { board: Board, value: T }): Promise<T>
}

export interface GroupSettings {
  name: string
  /** Directory that holds <group>/board.json. */
  dir: string
  leaseMs: number
  renewMs: number
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/

export const groupNameOk = (name: string) => NAME.test(name)

/** The default board directory: $GOLEMKIT_GROUPS_DIR, else $XDG_DATA_HOME/golemkit/groups, else ~/.local/share/golemkit/groups. */
export function defaultGroupsDir (env: NodeJS.ProcessEnv = process.env): string {
  if (env.GOLEMKIT_GROUPS_DIR) return resolve(env.GOLEMKIT_GROUPS_DIR.replace(/^~(?=\/|$)/, homedir()))
  return join(env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'golemkit', 'groups')
}

/** settings.group (a name, or { name, dir, leaseS, renewS }) with defaults; null when the bot has no group. */
export function groupSettings (raw: unknown, env: NodeJS.ProcessEnv = process.env): GroupSettings | null {
  const o = typeof raw === 'string' ? { name: raw } : raw && typeof raw === 'object' ? raw as Record<string, unknown> : null
  const name = typeof o?.name === 'string' ? o.name : ''
  if (!name || !NAME.test(name)) return null
  const dir = typeof o?.dir === 'string' && o.dir ? resolve(o.dir.replace(/^~(?=\/|$)/, homedir())) : defaultGroupsDir(env)
  const leaseS = Number(o?.leaseS) > 0 ? Number(o!.leaseS) : LEASE_MS / 1000
  const renewS = Number(o?.renewS) > 0 ? Number(o!.renewS) : RENEW_MS / 1000
  return { name, dir, leaseMs: Math.max(10, leaseS) * 1000, renewMs: Math.max(2, Math.min(renewS, leaseS / 3)) * 1000 }
}

export function groupBoardPath (s: Pick<GroupSettings, 'name' | 'dir'>): string {
  return join(s.dir, s.name, 'board.json')
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

function processGone (pid: number): boolean {
  try { process.kill(pid, 0); return false } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH' }
}

export interface FileStoreOptions {
  /** A lock older than this is broken (default 10 s; an update holds it for milliseconds). */
  staleMs?: number
  /** Give up taking the lock after this long (default 5 s). */
  waitMs?: number
}

export function fileBoardStore (path: string, group: string, o: FileStoreOptions = {}): BoardStore {
  const lock = `${path}.lock`
  const staleMs = o.staleMs ?? 10_000
  const waitMs = o.waitMs ?? 5_000
  const host = hostname()

  const read = (): Board => {
    let text: string
    try { text = readFileSync(path, 'utf8') } catch { return normalizeBoard(null, group) }
    try { return normalizeBoard(JSON.parse(text), group) } catch { return normalizeBoard(null, group) }
  }

  const acquire = async (): Promise<string> => {
    mkdirSync(dirname(path), { recursive: true })
    const token = `${process.pid} ${host} ${randomBytes(6).toString('hex')} ${Date.now()}`
    const until = Date.now() + waitMs
    for (;;) {
      try {
        const fd = openSync(lock, 'wx')
        try { writeSync(fd, token) } finally { closeSync(fd) }
        return token
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
      // someone holds it: break it when it is stale or its process (on this host) is gone
      try {
        const st = statSync(lock)
        const [pid, h] = readFileSync(lock, 'utf8').split(' ')
        const dead = h === host && Number(pid) > 0 && processGone(Number(pid))
        if (dead || Date.now() - st.mtimeMs > staleMs) { rmSync(lock, { force: true }); continue }
      } catch { continue } // gone between the open and the stat: try again
      if (Date.now() > until) throw new Error(`group board ${path}: lock held too long`)
      await sleep(15 + Math.random() * 35)
    }
  }

  const release = (token: string) => {
    try { if (readFileSync(lock, 'utf8') === token) rmSync(lock, { force: true }) } catch {}
  }

  return {
    path,
    group,
    read,
    async update<T> (fn: (b: Board) => { board: Board, value: T }): Promise<T> {
      const token = await acquire()
      try {
        const before = read()
        const { board, value } = fn(before)
        if (board !== before && JSON.stringify(board) !== JSON.stringify(before)) {
          const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
          const fd = openSync(tmp, 'w')
          try { writeSync(fd, JSON.stringify(board)) } finally { closeSync(fd) }
          renameSync(tmp, path)
        }
        return value
      } finally { release(token) }
    }
  }
}

const stores = new Map<string, BoardStore>()

/** The board of a bot's group (settings.group), one store per file in this process; null without a group. */
export function groupBoard (settings: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv = process.env): { store: BoardStore, settings: GroupSettings } | null {
  const s = groupSettings(settings?.group, env)
  if (!s) return null
  const path = groupBoardPath(s)
  let store = stores.get(path)
  if (!store) stores.set(path, store = fileBoardStore(path, s.name))
  return { store, settings: s }
}
