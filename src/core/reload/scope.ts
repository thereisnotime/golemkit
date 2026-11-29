// A Scope owns side effects: event listeners, timers and cleanup functions. Disposing it removes
// exactly what was added through it, newest first, and disposes its child scopes. Code that can
// be hot reloaded (skills, brains, behaviours; see docs/guide/hot-reload.md) attaches every
// listener and timer through one, so a reload can take the old generation's off the bot before
// the new generation adds its own. scripts/reload-lint.ts fails on direct bot.on / setInterval
// in that code.
//
//   setup (agent, bot, scope) { scope.on(bot, 'health', onHealth); scope.interval(tick, 1000) }
//   const s = new Scope('dig', signal)   // action-local: gone when the action ends or aborts
//   try { s.on(bot, 'blockUpdate', onUpdate); ... } finally { s.dispose() }

/** Anything with Node EventEmitter style on/off, a TypedEmitter, a GameAdapter or a DOM style EventTarget. */
export interface Listenable {
  on? (event: any, fn: any): unknown
  off? (event: any, fn: any): unknown
  once? (event: any, fn: any): unknown
  prependListener? (event: any, fn: any): unknown
  removeListener? (event: any, fn: any): unknown
  addEventListener? (event: any, fn: any, opts?: any): unknown
  removeEventListener? (event: any, fn: any): unknown
}

export type Timer = ReturnType<typeof setTimeout>

export interface ScopeCounts {
  listeners: number
  timers: number
  disposers: number
  /** Child scopes still open (sessions, actions). */
  children: number
}

type Entry =
  | { kind: 'listener', remove: () => void }
  | { kind: 'timer', handle: Timer, interval: boolean }
  | { kind: 'disposer', fn: () => void }

const ZERO = (): ScopeCounts => ({ listeners: 0, timers: 0, disposers: 0, children: 0 })

function removeListener (e: Listenable, event: string | symbol, fn: (...a: any[]) => void): void {
  if (typeof e.off === 'function') e.off(event, fn)
  else if (typeof e.removeListener === 'function') e.removeListener(event, fn)
  else if (typeof e.removeEventListener === 'function') e.removeEventListener(event, fn)
}

/** Adds the listener; returns how to take it off (the emitter's own remover when on() returns one, as TypedEmitter does). */
function addListener (e: Listenable, event: string | symbol, fn: (...a: any[]) => void, how: 'on' | 'once' | 'prepend'): () => void {
  let r: unknown
  if (how === 'prepend' && typeof e.prependListener === 'function') r = e.prependListener(event, fn)
  else if (typeof e.on === 'function') r = e.on(event, fn)
  else if (typeof e.addEventListener === 'function') r = e.addEventListener(event, fn)
  else throw new TypeError(`scope: ${String(event)}: not an event emitter`)
  if (typeof r === 'function' && typeof e.off !== 'function' && typeof e.removeListener !== 'function') return r as () => void
  return () => removeListener(e, event, fn)
}

export class Scope {
  readonly name: string
  private readonly entries = new Set<Entry>()
  private readonly children = new Set<Scope>()
  private parent: Scope | null = null
  private readonly controller = new AbortController()
  private _disposed = false
  private readonly offSignal: (() => void) | null = null
  /** Called with a description when something registers on a disposed scope (late async code of an old generation). */
  onLate: ((what: string) => void) | null = null

  /** `signal`: dispose when it aborts (an action's signal), on top of an explicit dispose(). */
  constructor (name: string, signal?: AbortSignal) {
    this.name = name
    if (signal) {
      if (signal.aborted) this._disposed = true
      else {
        const onAbort = () => { this.dispose() }
        signal.addEventListener('abort', onAbort, { once: true })
        this.offSignal = () => signal.removeEventListener('abort', onAbort)
      }
    }
    if (this._disposed) this.controller.abort('disposed')
  }

  get disposed (): boolean {
    return this._disposed
  }

  /** Aborted when the scope is disposed: hand it to work that should stop with it. */
  get signal (): AbortSignal {
    return this.controller.signal
  }

  private late (what: string): boolean {
    if (!this._disposed) return false
    this.onLate?.(what)
    return true
  }

  /** emitter.on(event, fn) until the scope is disposed. Returns a remover. */
  on (emitter: Listenable | null | undefined, event: string | symbol, fn: (...args: any[]) => void): () => void {
    return this.listen(emitter, event, fn, 'on')
  }

  /** Like on(), but before the listeners added so far (prependListener where the emitter has it). */
  prepend (emitter: Listenable | null | undefined, event: string | symbol, fn: (...args: any[]) => void): () => void {
    return this.listen(emitter, event, fn, 'prepend')
  }

  /** One call of fn on the next event, or none if the scope is disposed first. */
  once (emitter: Listenable | null | undefined, event: string | symbol, fn: (...args: any[]) => void): () => void {
    let off: () => void = () => {}
    const wrapped = (...args: any[]) => { off(); fn(...args) }
    off = this.listen(emitter, event, wrapped, 'on')
    return off
  }

  private listen (emitter: Listenable | null | undefined, event: string | symbol, fn: (...args: any[]) => void, how: 'on' | 'once' | 'prepend'): () => void {
    if (!emitter || this.late(`listener ${String(event)}`)) return () => {}
    const remove = addListener(emitter, event, fn, how)
    const entry: Entry = { kind: 'listener', remove }
    this.entries.add(entry)
    return () => {
      if (!this.entries.delete(entry)) return
      remove()
    }
  }

  /** setInterval until the scope is disposed (unref'd: it never keeps the process alive). */
  interval (fn: () => void, ms: number): Timer {
    return this.timer(fn, ms, true)
  }

  /** setTimeout that is cleared if the scope is disposed first (unref'd). */
  timeout (fn: () => void, ms: number): Timer {
    return this.timer(fn, ms, false)
  }

  /** A promise for `ms` of waiting; resolves early (no throw) when the scope is disposed. */
  sleep (ms: number): Promise<void> {
    return new Promise(resolve => {
      if (this._disposed) { resolve(); return }
      let drop = () => {}
      this.timeout(() => { drop(); resolve() }, ms)
      drop = this.add(resolve)
    })
  }

  private timer (fn: () => void, ms: number, interval: boolean): Timer {
    if (this.late(interval ? 'interval' : 'timeout')) {
      const dead = setTimeout(() => {}, 0)
      clearTimeout(dead)
      return dead
    }
    let entry: Entry
    const handle = interval
      ? setInterval(fn, ms)
      : setTimeout(() => { this.entries.delete(entry); fn() }, ms)
    ;(handle as { unref?: () => void }).unref?.()
    entry = { kind: 'timer', handle, interval }
    this.entries.add(entry)
    return handle
  }

  /** Clears a timer made by interval() or timeout() early. */
  clear (handle: Timer | null | undefined): void {
    if (!handle) return
    for (const e of this.entries) {
      if (e.kind === 'timer' && e.handle === handle) {
        this.entries.delete(e)
        break
      }
    }
    clearTimeout(handle)
    clearInterval(handle)
  }

  /** Runs `fn` on dispose (a returned cleanup, a monkey patch to undo). Returns a remover that drops it without running it. */
  add (fn: (() => void) | void | null | undefined): () => void {
    if (typeof fn !== 'function') return () => {}
    if (this.late('disposer')) { try { fn() } catch {} return () => {} }
    const entry: Entry = { kind: 'disposer', fn }
    this.entries.add(entry)
    return () => { this.entries.delete(entry) }
  }

  /** A scope disposed with this one (or on its own, earlier). */
  child (name: string, signal?: AbortSignal): Scope {
    const c = new Scope(`${this.name}/${name}`, signal)
    if (this._disposed) { c.dispose(); return c }
    c.parent = this
    c.onLate = this.onLate
    this.children.add(c)
    return c
  }

  /** What is registered right now, children included. */
  counts (): ScopeCounts {
    const c = ZERO()
    for (const e of this.entries) {
      if (e.kind === 'listener') c.listeners++
      else if (e.kind === 'timer') c.timers++
      else c.disposers++
    }
    for (const ch of this.children) {
      const k = ch.counts()
      c.listeners += k.listeners
      c.timers += k.timers
      c.disposers += k.disposers
      c.children += 1 + k.children
    }
    return c
  }

  /**
   * Removes every listener, clears every timer and runs every disposer (newest first), children
   * first. Safe to call twice. Returns what it removed. Errors in disposers are collected, not thrown.
   */
  dispose (errors?: unknown[]): ScopeCounts {
    const done = ZERO()
    if (this._disposed) return done
    this._disposed = true
    this.offSignal?.()
    for (const ch of [...this.children].reverse()) {
      const k = ch.dispose(errors)
      done.listeners += k.listeners
      done.timers += k.timers
      done.disposers += k.disposers
      done.children += 1 + k.children
    }
    this.children.clear()
    for (const e of [...this.entries].reverse()) {
      try {
        if (e.kind === 'listener') { e.remove(); done.listeners++ } else if (e.kind === 'timer') { clearTimeout(e.handle); clearInterval(e.handle); done.timers++ } else { done.disposers++; e.fn() }
      } catch (err) { errors?.push(err) }
    }
    this.entries.clear()
    this.parent?.children.delete(this)
    this.parent = null
    this.controller.abort('disposed')
    return done
  }
}

/** "3 listeners, 2 timers, 4 cleanups" for logs. */
export function fmtCounts (c: ScopeCounts): string {
  return `${c.listeners} listeners, ${c.timers} timers, ${c.disposers} cleanups`
}

// The session scope per game client, for code that installs listeners lazily on first use
// (a per-bot watch behind a WeakMap) and has the bot but not the hook's scope.
const clientScopes = new WeakMap<object, Scope>()

/** Agent: `scope` is the running code's session scope for this game client (until it is disposed). */
export function bindClientScope (client: unknown, scope: Scope): void {
  if (!client || typeof client !== 'object') return
  clientScopes.set(client, scope)
  scope.add(() => { if (clientScopes.get(client) === scope) clientScopes.delete(client) })
}

/**
 * The session scope of the code generation running on this game client, so a lazily installed
 * listener goes away with the session or the next code reload. Without one (tests, scripts with a
 * bare bot) a detached scope that nobody disposes: the listener lives as long as the client.
 */
export function clientScope (client: unknown): Scope {
  const s = client && typeof client === 'object' ? clientScopes.get(client) : undefined
  return s && !s.disposed ? s : new Scope('detached')
}
