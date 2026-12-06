// One autonomy run (docs/guide/autonomy.md): a fresh git worktree of the instance repo, the
// coding agent as a child process with a time limit, the check, then commit / push, and a
// golemkit pull request for framework fixes. Output goes to data/autonomy/runs/<id>/ (scrubbed).
// Side effects only; the decisions are in plan.ts and detect.ts.
import { spawn } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Logger } from '../log.ts'
import { buildBrief, cleanCommitMessage, fallbackSubject, scrubSecrets, STANDING_RULES } from './brief.ts'
import type { Problem } from './detect.ts'
import type { RunOutcome, RunRecord } from './plan.ts'
import type { AutonomySettings } from './settings.ts'
import { gateCategory, scenarioVerdict, SCENARIO_COMMAND } from './scenarioGate.ts'

export interface ExecOptions {
  cwd: string
  timeoutMs?: number
  input?: string
  env?: Record<string, string | undefined>
  /** Append scrubbed output here as it comes. */
  logFile?: string
}

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  ms: number
}

export type Exec = (cmd: string, args: string[], opts: ExecOptions) => Promise<ExecResult>

const KEEP = 256 * 1024

/** spawn() in its own process group; on timeout the whole group gets SIGTERM, then SIGKILL. */
export const defaultExec: Exec = (cmd, args, opts) => new Promise(resolve => {
  const t0 = Date.now()
  let stdout = ''
  let stderr = ''
  let timedOut = false
  let child
  try {
    child = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (e) {
    resolve({ code: 127, stdout: '', stderr: (e as Error).message, timedOut: false, ms: 0 })
    return
  }
  const log = (chunk: string) => { if (opts.logFile) { try { appendFileSync(opts.logFile, scrubSecrets(chunk)) } catch {} } }
  child.stdout.on('data', (d: Buffer) => { const s = d.toString(); stdout = (stdout + s).slice(-KEEP); log(s) })
  child.stderr.on('data', (d: Buffer) => { const s = d.toString(); stderr = (stderr + s).slice(-KEEP); log(s) })
  child.stdin.on('error', () => {})
  child.stdin.end(opts.input ?? '')
  const kill = (sig: NodeJS.Signals) => { try { process.kill(-child.pid!, sig) } catch { try { child.kill(sig) } catch {} } }
  let hard: ReturnType<typeof setTimeout> | null = null
  const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; kill('SIGTERM'); hard = setTimeout(() => kill('SIGKILL'), 5000) }, opts.timeoutMs) : null
  child.on('error', (e: Error) => { stderr += e.message })
  child.on('close', (code: number | null) => {
    if (timer) clearTimeout(timer)
    if (hard) clearTimeout(hard)
    resolve({ code, stdout, stderr, timedOut, ms: Date.now() - t0 })
  })
})

/** A value as one shell word. */
export const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** `cmd` with {name} placeholders replaced by shell-quoted values (unknown ones stay). */
export function fillCommand (cmd: string, vars: Record<string, string | number>): string {
  return cmd.replace(/\{(\w+)\}/g, (m, k: string) => k in vars ? shq(String(vars[k])) : m)
}

/** The default gate: golemkit's instance check (tsc, the instance's tests, reload and adapter lint). */
export const DEFAULT_CHECK = 'node {golemkit}/src/cli.ts check {worktree}'
/** Always part of the gate: golem.yaml loaded and validated the way `run` does (behaviour option schemas, ...). */
export const PROFILE_CHECK = 'node {golemkit}/src/cli.ts check {worktree} --only profile'

/**
 * The gate command: the default check (which includes the profile step), or a custom `check`
 * after the profile step, so a change that would stop the bot from starting never passes.
 */
export function gateCommand (check: string, profile = true): string {
  if (!check) return DEFAULT_CHECK
  return profile ? `${PROFILE_CHECK} && ( ${check} )` : check
}

/** The cost an agent reports in its output (Claude Code's JSON `total_cost_usd`, or "Total cost: $x"). */
export function parseCost (out: string): number | undefined {
  const m = /"total_cost_usd"\s*:\s*([\d.]+)/.exec(out) ?? /total cost:?\s*\$\s*([\d.]+)/i.exec(out)
  const n = m ? Number(m[1]) : NaN
  return Number.isFinite(n) ? n : undefined
}

export interface RunContext {
  id: string
  problem: Problem
  manual: boolean
  settings: AutonomySettings
  instance: { name: string, dir: string }
  golemkitRoot: string
  /** data/autonomy of the instance. */
  autonomyDir: string
  exec?: Exec
  now?: () => number
  log?: Logger
}

/** Files the agent writes in the worktree; moved into the run dir before anything is committed. */
export const HANDBACK_DIR = '.golem'
export const COMMIT_MSG_FILE = `${HANDBACK_DIR}/commit-msg`
export const PROPOSAL_FILE = `${HANDBACK_DIR}/FRAMEWORK_PROPOSAL.md`

const tail = (s: string, n = 400): string => scrubSecrets(s.trim()).slice(-n).replace(/\s+/g, ' ')

export async function runOnce (ctx: RunContext): Promise<RunRecord> {
  const exec = ctx.exec ?? defaultExec
  const now = ctx.now ?? Date.now
  const s = ctx.settings
  const t0 = now()
  const runDir = join(ctx.autonomyDir, 'runs', ctx.id)
  mkdirSync(runDir, { recursive: true })
  const rec: RunRecord = {
    id: ctx.id, startedAt: t0, endedAt: t0, fingerprint: ctx.problem.fingerprint, kind: ctx.problem.kind, title: ctx.problem.title,
    manual: ctx.manual, outcome: 'error', detail: '', durationMs: 0
  }
  const done = (outcome: RunOutcome, detail: string): RunRecord => {
    rec.outcome = outcome
    rec.detail = scrubSecrets(detail)
    rec.endedAt = now()
    writeFileSync(join(runDir, 'result.json'), JSON.stringify(rec, null, 2) + '\n')
    ctx.log?.info(`autonomy run ${ctx.id}: ${outcome}: ${rec.detail}`)
    return rec
  }
  const git = (cwd: string, args: string[], timeoutMs = 120_000) => exec('git', args, { cwd, timeoutMs })
  const dir = ctx.instance.dir
  try {
    const top = await git(dir, ['rev-parse', '--show-toplevel'])
    if (top.code !== 0) return done('skipped', 'the instance directory is not a git repository; runs need a worktree')
    const hasRemote = (await git(dir, ['remote', 'get-url', s.remote])).code === 0
    let base = 'HEAD'
    if (hasRemote && (await git(dir, ['fetch', '--quiet', s.remote, s.branch])).code === 0) base = `${s.remote}/${s.branch}`
    const branch = `autonomy/${ctx.id}`
    const wt = join(dir, '.worktrees', `autonomy-${ctx.id}`)
    const add = await git(dir, ['worktree', 'add', '--quiet', '-b', branch, wt, base])
    if (add.code !== 0) return done('error', `git worktree add failed: ${tail(add.stderr)}`)
    rec.branch = branch
    rec.worktree = wt
    const commits = (await git(wt, ['log', '--oneline', '-n', '12'])).stdout.split('\n').filter(Boolean)

    // a golemkit worktree for a framework PR
    let fw: string | null = null
    let fwBranch: string | null = null
    if (s.frameworkPrs) {
      const root = ctx.golemkitRoot
      let fwBase = 'HEAD'
      if ((await git(root, ['fetch', '--quiet', 'origin', 'main'])).code === 0) fwBase = 'origin/main'
      fwBranch = `autonomy/${ctx.instance.name}-${ctx.id}`
      const fwDir = join(root, '.worktrees', `autonomy-${ctx.instance.name}-${ctx.id}`)
      const r = await git(root, ['worktree', 'add', '--quiet', '-b', fwBranch, fwDir, fwBase])
      if (r.code === 0) {
        fw = fwDir
        if (existsSync(join(root, 'node_modules')) && !existsSync(join(fwDir, 'node_modules'))) { try { symlinkSync(join(root, 'node_modules'), join(fwDir, 'node_modules')) } catch {} }
      } else {
        ctx.log?.warn(`autonomy run ${ctx.id}: no golemkit worktree: ${tail(r.stderr)}`)
        fwBranch = null
      }
    }

    const vars = { worktree: wt, golemkit: ctx.golemkitRoot, runDir, maxBudgetUsd: s.maxBudgetUsd, promptFile: join(runDir, 'brief.md') }
    const checkCmd = fillCommand(gateCommand(s.check, s.checkProfile), vars)
    const brief = buildBrief({
      runId: ctx.id, problem: ctx.problem, instance: ctx.instance, golemkitRoot: ctx.golemkitRoot, recentCommits: commits,
      rules: [...STANDING_RULES, ...s.rules], checkCommand: checkCmd, commitMsgFile: COMMIT_MSG_FILE, proposalFile: PROPOSAL_FILE, frameworkWorktree: fw,
      category: gateCategory(ctx.problem), scenarioGate: s.scenarios.enabled
    })
    writeFileSync(join(runDir, 'brief.md'), brief)
    mkdirSync(join(wt, HANDBACK_DIR), { recursive: true })

    // the agent
    const agentCmd = fillCommand(s.agentCommand, { ...vars, prompt: brief })
    writeFileSync(join(runDir, 'agent.log'), `$ ${scrubSecrets(fillCommand(s.agentCommand, { ...vars, prompt: '<brief.md>' }))}\n`)
    const env = { GOLEM_AUTONOMY_RUN: ctx.id, GOLEM_INSTANCE_DIR: wt, GOLEMKIT_ROOT: ctx.golemkitRoot, ...(fw ? { GOLEMKIT_WORKTREE: fw } : {}) }
    const agent = await exec('sh', ['-c', agentCmd], { cwd: wt, timeoutMs: s.runTimeoutMinutes * 60_000, input: brief, env, logFile: join(runDir, 'agent.log') })
    rec.agentExit = agent.code
    rec.durationMs = agent.ms
    const cost = parseCost(agent.stdout)
    if (cost !== undefined) rec.costUsd = cost

    // what it handed back
    const msgRaw = existsSync(join(wt, COMMIT_MSG_FILE)) ? readFileSync(join(wt, COMMIT_MSG_FILE), 'utf8') : null
    const proposal = existsSync(join(wt, PROPOSAL_FILE)) ? readFileSync(join(wt, PROPOSAL_FILE), 'utf8') : null
    if (existsSync(join(wt, HANDBACK_DIR))) {
      cpSync(join(wt, HANDBACK_DIR), join(runDir, 'handback'), { recursive: true })
      rmSync(join(wt, HANDBACK_DIR), { recursive: true, force: true })
    }
    rec.proposal = !!proposal
    const changed = (await git(wt, ['status', '--porcelain'])).stdout.split('\n').filter(Boolean).map(l => l.slice(3))
    rec.changedFiles = changed

    if (fw && fwBranch) {
      rec.framework = await frameworkPr(ctx, exec, fw, fwBranch, proposal, runDir)
      if (rec.framework.pr) rec.pr = rec.framework.pr
    }
    else if (proposal) rec.framework = { detail: `proposal in ${join(runDir, 'handback', basename(PROPOSAL_FILE))} (autonomy.frameworkPrs is off)` }

    const fwNote = rec.framework ? `; framework: ${rec.framework.detail}` : ''
    if (agent.timedOut && !changed.length) return finish('timed_out', `the agent ran out of time (${s.runTimeoutMinutes} min) without a change${fwNote}`)
    if (agent.code !== 0 && !changed.length) return finish('agent_failed', `the agent exited ${agent.code}: ${tail(agent.stderr || agent.stdout)}${fwNote}`)
    if (!changed.length) return finish('no_change', `the agent changed nothing: ${tail(agent.stdout, 300)}${fwNote}`)

    // the gate
    const check = await exec('sh', ['-c', checkCmd], { cwd: wt, timeoutMs: s.checkTimeoutMinutes * 60_000, logFile: join(runDir, 'check.log') })
    rec.check = { ok: check.code === 0 && !check.timedOut, ms: check.ms }
    if (!rec.check.ok) return finish('check_failed', `the check failed (${check.timedOut ? 'timed out' : `exit ${check.code}`}): ${tail(check.stdout + check.stderr)}; the change is left in ${wt}${fwNote}`)

    // the scenario gate: the category's randomized scenarios on the local test server
    if (s.scenarios.enabled) {
      const category = gateCategory(ctx.problem)
      if (category === 'other') rec.scenarios = { category, ok: true, skipped: true, detail: 'not a movement, safety or needs problem: no scenarios to run' }
      else {
        const cmd = fillCommand(SCENARIO_COMMAND, { ...vars, category, runs: s.scenarios.runs, maxDrop: s.scenarios.maxDrop })
        const r = await exec('sh', ['-c', cmd], { cwd: ctx.golemkitRoot, timeoutMs: s.scenarios.timeoutMinutes * 60_000, logFile: join(runDir, 'scenarios.log') })
        rec.scenarios = { ...scenarioVerdict(category, { code: r.code, timedOut: r.timedOut, output: r.stdout + '\n' + r.stderr }, s.scenarios), ms: r.ms }
        if (!rec.scenarios.ok) return finish('scenarios_failed', `${rec.scenarios.detail}; the change is left in ${wt}${fwNote}`)
      }
    }

    if (!s.git) return finish('uncommitted', `${changed.length} file(s) changed and the check passed; left uncommitted in ${wt} (autonomy.git is off)${fwNote}`)
    const msg = cleanCommitMessage(msgRaw, fallbackSubject(ctx.problem))
    writeFileSync(join(runDir, 'commit-msg'), msg + '\n')
    await git(wt, ['add', '-A'])
    const commit = await git(wt, ['commit', '--quiet', '-F', join(runDir, 'commit-msg')])
    if (commit.code !== 0) return finish('error', `git commit failed: ${tail(commit.stderr || commit.stdout)}`)
    rec.commit = (await git(wt, ['rev-parse', 'HEAD'])).stdout.trim()
    if (!s.push || !hasRemote) return finish('committed', `committed ${rec.commit.slice(0, 7)} on branch ${branch}${s.push ? ' (no remote to push to)' : ' (autonomy.push is off)'}${fwNote}`)

    const before = (await git(wt, ['rev-parse', 'HEAD~1'])).stdout.trim()
    const pull = await git(wt, ['pull', '--rebase', '--quiet', s.remote, s.branch])
    if (pull.code !== 0) {
      await git(wt, ['rebase', '--abort'])
      return finish('push_conflict', `pull --rebase from ${s.remote}/${s.branch} failed, rebase aborted; commit ${rec.commit.slice(0, 7)} stays on branch ${branch}: ${tail(pull.stderr || pull.stdout)}${fwNote}`)
    }
    rec.commit = (await git(wt, ['rev-parse', 'HEAD'])).stdout.trim()
    if ((await git(wt, ['rev-parse', 'HEAD~1'])).stdout.trim() !== before) {
      // new upstream commits came in under it: check again before pushing
      const again = await exec('sh', ['-c', checkCmd], { cwd: wt, timeoutMs: s.checkTimeoutMinutes * 60_000, logFile: join(runDir, 'check.log') })
      if (again.code !== 0 || again.timedOut) {
        rec.check = { ok: false, ms: again.ms }
        return finish('check_failed', `the check failed after rebasing onto ${s.remote}/${s.branch}; commit ${rec.commit.slice(0, 7)} stays on branch ${branch}${fwNote}`)
      }
    }
    const push = await git(wt, ['push', '--quiet', s.remote, `HEAD:${s.branch}`])
    if (push.code !== 0) return finish('push_conflict', `push to ${s.remote}/${s.branch} failed; commit ${rec.commit.slice(0, 7)} stays on branch ${branch}: ${tail(push.stderr)}${fwNote}`)
    rec.pushed = true
    return finish('pushed', `pushed ${rec.commit.slice(0, 7)} to ${s.remote}/${s.branch}: ${msg.split('\n')[0]}${fwNote}`)

    async function finish (outcome: RunOutcome, detail: string): Promise<RunRecord> {
      // keep the worktree when the change is only there, or something went wrong
      const keep = s.keepWorktrees || outcome === 'uncommitted' || outcome === 'check_failed' || outcome === 'scenarios_failed' || outcome === 'error'
      if (!keep) {
        await git(dir, ['worktree', 'remove', '--force', wt])
        if (outcome === 'pushed' || outcome === 'no_change' || outcome === 'agent_failed' || outcome === 'timed_out') await git(dir, ['branch', '-D', branch])
        rec.worktree = undefined
        if (outcome === 'pushed' || outcome === 'no_change' || outcome === 'agent_failed' || outcome === 'timed_out') rec.branch = undefined
      }
      return done(outcome, detail)
    }
  } catch (e) {
    return done('error', (e as Error).message)
  }
}

/** Commits what the agent changed in the golemkit worktree (plus the proposal), checks it, pushes the branch and opens a PR. */
async function frameworkPr (ctx: RunContext, exec: Exec, fw: string, branch: string, proposal: string | null, runDir: string): Promise<NonNullable<RunRecord['framework']>> {
  const git = (args: string[]) => exec('git', args, { cwd: fw, timeoutMs: 120_000 })
  const root = ctx.golemkitRoot
  const cleanup = async (keepBranch: boolean) => {
    await exec('git', ['worktree', 'remove', '--force', fw], { cwd: root, timeoutMs: 60_000 })
    if (!keepBranch) await exec('git', ['branch', '-D', branch], { cwd: root, timeoutMs: 60_000 })
  }
  let changed = (await git(['status', '--porcelain'])).stdout.split('\n').filter(Boolean)
  if (!changed.length && !proposal) { await cleanup(false); return { detail: 'no framework change' } }
  const slug = ctx.problem.fingerprint.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'fix'
  if (proposal) {
    const pdir = join(fw, 'openspec', 'changes', `autonomy-${slug}`)
    mkdirSync(pdir, { recursive: true })
    if (!existsSync(join(pdir, 'proposal.md'))) writeFileSync(join(pdir, 'proposal.md'), scrubSecrets(proposal))
    changed = (await git(['status', '--porcelain'])).stdout.split('\n').filter(Boolean)
  }
  const codeChanged = changed.some(l => !l.slice(3).startsWith('openspec/'))
  let check: { ok: boolean, ms: number } | null = null
  if (codeChanged) {
    const r = await exec('sh', ['-c', 'npx tsc -p . && npm test --silent && node scripts/adapter-lint.ts && node scripts/reload-lint.ts && node scripts/steer-lint.ts'], { cwd: fw, timeoutMs: ctx.settings.checkTimeoutMinutes * 60_000, logFile: join(runDir, 'framework-check.log') })
    check = { ok: r.code === 0 && !r.timedOut, ms: r.ms }
    if (!check.ok) return { branch, check, detail: `golemkit checks failed; the change is left in ${fw}` }
  }
  const title = `${ctx.instance.name}: ${fallbackSubject(ctx.problem)}`.slice(0, 90)
  writeFileSync(join(runDir, 'framework-commit-msg'), cleanCommitMessage(title, title) + '\n')
  await git(['add', '-A'])
  const c = await git(['commit', '--quiet', '-F', join(runDir, 'framework-commit-msg')])
  if (c.code !== 0) return { branch, check, detail: `golemkit commit failed: ${tail(c.stderr || c.stdout)}` }
  const push = await git(['push', '--quiet', '-u', 'origin', `HEAD:refs/heads/${branch}`])
  if (push.code !== 0) return { branch, check, detail: `pushing branch ${branch} failed: ${tail(push.stderr)}; left in ${fw}` }
  const body = scrubSecrets([
    `Opened by an autonomy run of the instance ${ctx.instance.name} (run ${ctx.id}).`,
    '',
    `Problem: ${ctx.problem.title}`,
    '',
    proposal ?? '(no proposal text)',
    '',
    check ? `golemkit checks: passed in ${Math.round(check.ms / 1000)} s.` : 'Proposal only, no code change.'
  ].join('\n'))
  writeFileSync(join(runDir, 'framework-pr.md'), body)
  const args = ['pr', 'create', '--base', 'main', '--head', branch, '--title', title, '--body-file', join(runDir, 'framework-pr.md'), ...(ctx.settings.frameworkRepo ? ['--repo', ctx.settings.frameworkRepo] : [])]
  const pr = await exec('gh', args, { cwd: fw, timeoutMs: 120_000 })
  await cleanup(true)
  if (pr.code !== 0) return { branch, check, detail: `branch ${branch} pushed, gh pr create failed: ${tail(pr.stderr)}` }
  const url = pr.stdout.trim().split('\n').at(-1) ?? ''
  return { branch, check, pr: url, detail: `opened ${url}` }
}
