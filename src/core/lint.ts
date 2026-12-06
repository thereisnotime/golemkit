// The two code rules `just check` enforces, as pure functions over one file's source, so the
// scripts (scripts/reload-lint.ts, scripts/adapter-lint.ts) and the instance check
// (`cli.ts check <instance>`, docs/guide/instances.md) share them.
//   reload:  reloadable code attaches listeners and timers through a Scope (docs/guide/hot-reload.md)
//   adapter: game-agnostic code doesn't import Minecraft packages or touch the Mineflayer bot

/** emitter.on( and friends, unless the receiver is a scope (scope.on, this.scope.on, sessionScope.on). */
const LISTEN = /([\w$.?!\]\)]+?)\??\.(on|once|prependListener|prependOnceListener|addListener)\s*\(/g
const TIMER = /(^|[^\w.$])(setInterval|setTimeout)\s*\(/
const SLEEP = /new Promise[^\n]*setTimeout\s*\(/

export interface ReloadLintHit { file: string, line: number, what: string, text: string }

/** Violations in one file's source (exported for the test). */
export function lintSource (file: string, src: string): ReloadLintHit[] {
  const hits: ReloadLintHit[] = []
  if (/^\/\/ reload-ok-file:/m.test(src)) return hits
  const lines = src.split('\n')
  lines.forEach((raw, i) => {
    const t = raw.trim()
    if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) return
    if (/reload-ok:/.test(raw) || /\/\/\s*reload-ok:/.test(lines[i - 1] ?? '')) return
    const line = raw.replace(/\s\/\/.*$/, '').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
    for (const m of line.matchAll(LISTEN)) {
      const recv = m[1]!.replace(/[?!]$/, '')
      if (/(^|\.)\w*[sS]cope$/.test(recv)) continue
      hits.push({ file, line: i + 1, what: `${recv}.${m[2]}()`, text: t })
    }
    const tm = TIMER.exec(line)
    if (tm && !(tm[2] === 'setTimeout' && SLEEP.test(line))) hits.push({ file, line: i + 1, what: `${tm[2]}()`, text: t })
  })
  return hits
}


// the same patterns as scripts/scope-check.ts
export const GAME_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](mineflayer(?:-[\w-]+)?|prismarine-[\w-]+|minecraft-[\w-]+|vec3)['"]/
export const BOT_TOUCH = /\b(?:agent|ctx|this|a|self)\.bot\b|\bbot\.(?:entity|entities|inventory|pathfinder|blockAt|findBlocks?|registry|players|game|time|health|food|dig|placeBlock|equip|attack|lookAt|setControlState|heldItem|world|on|once)\b/

/** Adapter-line violations in one file: game package imports, and (with botTouch) reaching into the bot. */
export function adapterLintSource (file: string, src: string, opts: { imports?: boolean, botTouch?: boolean } = {}): string[] {
  const hits: string[] = []
  src.split('\n').forEach((raw, i) => {
    // comments don't count: doc comments may name the bot ("ctx.bot in actions")
    const t = raw.trim()
    if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) return
    const line = raw.replace(/\s\/\/.*$/, '')
    const imp = opts.imports !== false ? GAME_IMPORT.exec(line) : null
    if (imp) hits.push(`${file}:${i + 1}: imports ${imp[1]}`)
    else if (opts.botTouch !== false && BOT_TOUCH.test(line)) hits.push(`${file}:${i + 1}: touches the Mineflayer bot: ${line.trim().slice(0, 100)}`)
  })
  return hits
}

// steer: movement keys go through one guarded helper (src/skills/steer.ts drive/halt), which runs
// the step guard every tick so no executor walks into lava or fire; the pathfinder presses its own.
const CONTROL = /\.(setControlState|clearControlStates)\s*\(/

/** Direct control-state calls in one file outside the steer helper (a line may say `steer-ok: why`). */
export function steerLintSource (file: string, src: string): string[] {
  const hits: string[] = []
  if (/(^|\/)skills\/steer\.ts$/.test(file)) return hits
  const lines = src.split('\n')
  lines.forEach((raw, i) => {
    const t = raw.trim()
    if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) return
    if (/steer-ok:/.test(raw) || /\/\/\s*steer-ok:/.test(lines[i - 1] ?? '')) return
    const line = raw.replace(/\s\/\/.*$/, '').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
    const m = CONTROL.exec(line)
    if (m) hits.push(`${file}:${i + 1}: ${m[1]}() outside steer.ts (use drive/halt): ${t.slice(0, 100)}`)
  })
  return hits
}
