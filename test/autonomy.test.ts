// Autonomy mode (docs/guide/autonomy.md): the detector, the run planner, the brief and commit
// message rules, a whole run against throwaway git repos (fake agent and check commands), the
// supervisor and the owner action.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AUTONOMY_DEFAULTS, autonomySettings, detectProblems, manualProblem, normalize, planRun, buildBrief, cleanCommitMessage, scrubSecrets,
  STANDING_RULES, runOnce, defaultExec, fillCommand, parseCost, AutonomySupervisor,
  type AutonomySettings, type Problem, type RunRecord, type StatusSample, type Exec
} from '../src/core/autonomy/index.ts'
import type { JournalEvent } from '../src/core/journal/types.ts'
import { Agent, defineVariant } from '../src/core/index.ts'
import { TOGGLES } from '../src/core/toggles.ts'
import { autonomyAction } from '../src/core/autonomy/action.ts'

const MIN = 60_000
const HOUR = 60 * MIN
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0)
const S = (over: Partial<AutonomySettings> = {}): AutonomySettings => ({ ...structuredClone(AUTONOMY_DEFAULTS), ...over })
const death = (minAgo: number, cause = 'zombie'): JournalEvent => ({ ts: NOW - minAgo * MIN, type: 'death', pos: { x: 1, y: 64, z: 2 }, data: { cause, action: 'chop_tree' } })
const fail = (minAgo: number, name = 'goto', message = 'No path to the goal at 12 64 -3'): JournalEvent => ({ ts: NOW - minAgo * MIN, type: 'action', data: { name, ok: false, message, caller: 'brain:behaviors' } })
const sample = (minAgo: number, state: string, extra: Partial<StatusSample> = {}): StatusSample => ({ at: NOW - minAgo * MIN, connected: true, state, blocker: null, pos: { x: 10, y: 64, z: 10 }, ...extra })
const tmp = mkdtempSync(join(tmpdir(), 'golemkit-autonomy-'))

// ------------------------------------------------------------------ settings

test('settings: defaults, toggles parse through their schemas, commands are profile-only', () => {
  assert.equal(autonomySettings({}).enabled, false)
  const s = autonomySettings({ autonomy: { enabled: true, maxRunsPerDay: 'x', deathLoop: { deaths: 5 }, agentCommand: 'my-agent {promptFile}', rules: ['stay home'] } })
  assert.equal(s.enabled, true)
  assert.equal(s.maxRunsPerDay, AUTONOMY_DEFAULTS.maxRunsPerDay, 'a bad value keeps the default')
  assert.equal(s.deathLoop.deaths, 5)
  assert.equal(s.deathLoop.minutes, 30)
  assert.equal(s.agentCommand, 'my-agent {promptFile}')
  assert.deepEqual(s.rules, ['stay home'])
  const keys = TOGGLES.filter(t => t.key.startsWith('autonomy.')).map(t => t.key)
  assert.ok(keys.includes('autonomy.enabled') && keys.includes('autonomy.push'))
  for (const k of ['agentCommand', 'check', 'rules', 'frameworkRepo', 'branch', 'remote']) assert.ok(!keys.includes(`autonomy.${k}`), `${k} is not a live toggle`)
})

// ------------------------------------------------------------------ detector

test('detect: a death loop, deaths of one cause, repeated failures; aborted actions are not failures', () => {
  const events = [death(5), death(12), death(20, 'skeleton'), death(300, 'drowning'), fail(1), fail(5), fail(9), fail(14), fail(20), fail(25), fail(3, 'goto', 'aborted by player')]
  const ps = detectProblems({ now: NOW, events, samples: [], crashes: [], commits: [], settings: S() })
  const loop = ps.find(p => p.kind === 'death_loop')!
  assert.equal(loop.fingerprint, 'death_loop:zombie')
  assert.ok(loop.evidence.length === 3)
  const f = ps.find(p => p.kind === 'failures')!
  assert.equal(f.fingerprint, 'failures:goto:no path to the goal at # # #')
  assert.match(f.title, /failed 6 times/)
  assert.ok(!ps.some(p => p.kind === 'deaths'), 'not enough of one cause')
  const many = detectProblems({ now: NOW, events: [0, 100, 200, 300, 400, 500].map(m => death(m, 'fall')), samples: [], crashes: [], commits: [], settings: S() })
  assert.equal(many.find(p => p.kind === 'deaths')?.fingerprint, 'deaths:fall')
  assert.deepEqual(detectProblems({ now: NOW, events: [death(5), death(50), death(100)], samples: [], crashes: [], commits: [], settings: S() }), [], 'spread out deaths are no loop')
  assert.deepEqual(detectProblems({ now: NOW, events: [death(25 * 60), death(25 * 60 + 1), death(25 * 60 + 2)], samples: [], crashes: [], commits: [], settings: S() }), [], 'outside windowHours')
})

test('detect: an action another call took the body from ("replaced", "suspended") is not a failure', () => {
  const quiet = [1, 3, 5, 8, 12, 15, 20, 25].flatMap(m => [fail(m, 'go_home', 'replaced'), fail(m + 0.5, 'goto', 'suspended')])
  assert.deepEqual(detectProblems({ now: NOW, events: quiet, samples: [], crashes: [], commits: [], settings: S() }), [])
  // a message that only mentions the word is still a failure
  const real = [1, 3, 5, 8, 12, 15].map(m => fail(m, 'craft', 'replaced the table but no planks'))
  assert.ok(detectProblems({ now: NOW, events: real, samples: [], crashes: [], commits: [], settings: S() }).some(p => p.kind === 'failures'))
})

test('detect: stuck for long, one spot while working, idle with a blocker; gaps and short runs do not count', () => {
  const stuck = Array.from({ length: 40 }, (_, i) => sample(40 - i, 'stuck', { blocker: 'could not make sticks (no planks)' }))
  const ps = detectProblems({ now: NOW, events: [], samples: stuck, crashes: [], commits: [], settings: S() })
  assert.equal(ps[0]!.kind, 'stuck')
  assert.match(ps[0]!.fingerprint, /^stuck:could not make sticks/)
  assert.ok(!ps.some(p => p.kind === 'idle_blocked' || p.kind === 'same_spot'), 'one problem, not three')
  const short = detectProblems({ now: NOW, events: [], samples: stuck.slice(-10), crashes: [], commits: [], settings: S() })
  assert.deepEqual(short, [])
  const gap = [...stuck.slice(0, 10).map(x => ({ ...x, at: x.at - 2 * HOUR })), ...stuck.slice(-10)]
  assert.deepEqual(detectProblems({ now: NOW, events: [], samples: gap, crashes: [], commits: [], settings: S() }), [])
  const spot = Array.from({ length: 100 }, (_, i) => sample(100 - i, 'working', { pos: { x: 10 + (i % 3), y: 64, z: 10 } }))
  assert.equal(detectProblems({ now: NOW, events: [], samples: spot, crashes: [], commits: [], settings: S() })[0]?.kind, 'same_spot')
  const idleHome = Array.from({ length: 100 }, (_, i) => sample(100 - i, 'idle'))
  assert.deepEqual(detectProblems({ now: NOW, events: [], samples: idleHome, crashes: [], commits: [], settings: S() }), [], 'idle at home is fine')
  const idleBlocked = Array.from({ length: 100 }, (_, i) => sample(100 - i, 'idle', { blocker: 'pantry empty' }))
  assert.equal(detectProblems({ now: NOW, events: [], samples: idleBlocked, crashes: [], commits: [], settings: S() })[0]?.fingerprint, 'idle_blocked:pantry empty')
})

test('detect: crashes, and a regression after an autonomy commit (revert as a candidate)', () => {
  const crash = detectProblems({ now: NOW, events: [], samples: [], crashes: [{ at: NOW - HOUR, pid: 4, code: 1, error: 'TypeError: x is undefined\n  at y' }], commits: [], settings: S() })
  assert.equal(crash[0]!.fingerprint, 'crash:typeerror: x is undefined')
  assert.deepEqual(detectProblems({ now: NOW, events: [], samples: [], crashes: [{ at: NOW - HOUR }], commits: [], settings: S({ crashes: 0 }) }), [])
  const commit = { at: NOW - 7 * HOUR, sha: 'abcdef1234567890', fingerprint: 'stuck:x' }
  const after = [10, 20, 30, 40, 50].map(m => fail(7 * 60 - m, 'goto', `No path ${m}`))
  const reg = detectProblems({ now: NOW, events: [fail(9 * 60, 'goto', 'before'), ...after], samples: [], crashes: [], commits: [commit], settings: S() })
  const r = reg.find(p => p.kind === 'regression')!
  assert.equal(r.commit, commit.sha)
  assert.equal(r.fingerprint, 'regression:abcdef123456')
  const young = detectProblems({ now: NOW, events: after, samples: [], crashes: [], commits: [{ ...commit, at: NOW - HOUR }], settings: S() })
  assert.ok(!young.some(p => p.kind === 'regression'), 'not judged before regression.hours passed')
  const calm = detectProblems({ now: NOW, events: [...[1, 2, 3, 4].map(h => fail(7 * 60 + h * 20, 'goto', `b${h}`)), ...after.slice(0, 4)], samples: [], crashes: [], commits: [commit], settings: S() })
  assert.ok(!calm.some(p => p.kind === 'regression'), 'as many before as after')
})

test('normalize and manualProblem', () => {
  assert.equal(normalize('No path to 12, 64, -3!'), 'no path to # # #')
  assert.equal(normalize(''), 'unknown')
  const m = manualProblem('  make it   stop drowning ')
  assert.equal(m.kind, 'manual')
  assert.equal(m.title, 'asked by an owner: make it stop drowning')
})

// ------------------------------------------------------------------ planner

const P = (kind: Problem['kind'], fp: string, severity = 50): Problem => ({ kind, fingerprint: fp, title: fp, severity, evidence: [] })
const R = (fp: string, minAgo: number, over: Partial<RunRecord> = {}): RunRecord => ({
  id: `r${minAgo}`, startedAt: NOW - minAgo * MIN, endedAt: NOW - minAgo * MIN + 10 * MIN, fingerprint: fp, kind: 'stuck', title: fp, manual: false, outcome: 'no_change', detail: '', durationMs: 10 * MIN, ...over
})

test('plan: off, paused, running, daily caps, gap, cooldown, attempts; the worst new problem wins', () => {
  const base = { now: NOW, enabled: true, paused: false, running: false, problems: [P('failures', 'f1', 35), P('death_loop', 'd1', 80)], runs: [] as RunRecord[], settings: S() }
  const go = planRun(base)
  assert.ok(go.start && go.problem.fingerprint === 'd1')
  assert.match((planRun({ ...base, enabled: false }) as { reason: string }).reason, /off/)
  assert.match((planRun({ ...base, paused: true }) as { reason: string }).reason, /paused/)
  assert.match((planRun({ ...base, running: true }) as { reason: string }).reason, /a run is going/)
  assert.match((planRun({ ...base, runs: [1, 2, 3, 4].map(i => R('x', 100 * i)) }) as { reason: string }).reason, /maxRunsPerDay/)
  assert.match((planRun({ ...base, runs: [R('x', 300, { durationMs: 130 * MIN })] }) as { reason: string }).reason, /dailyMinutes/)
  assert.match((planRun({ ...base, settings: S({ maxCostUsdPerDay: 5 }), runs: [R('x', 300, { costUsd: 6 })] }) as { reason: string }).reason, /maxCostUsdPerDay/)
  assert.match((planRun({ ...base, runs: [R('x', 30)] }) as { reason: string }).reason, /minGapMinutes/)
  const cooled = planRun({ ...base, runs: [R('d1', 120)] })
  assert.ok(cooled.start && cooled.problem.fingerprint === 'f1', 'd1 is on cooldown, f1 goes')
  const exhausted = planRun({ ...base, problems: [P('death_loop', 'd1', 80)], runs: [R('d1', 2000), R('d1', 1500), R('d1', 1000)], settings: S({ maxRunsPerDay: 10, dailyMinutes: 1000 }) })
  assert.match((exhausted as { reason: string }).reason, /3 attempts, left to the owner/)
  assert.match((planRun({ ...base, problems: [] }) as { reason: string }).reason, /no problems/)
})

test('plan: an owner\'s run skips caps and cooldowns but not a running one', () => {
  const runs = [1, 2, 3, 4, 5].map(i => R('d1', 10 * i))
  const d = planRun({ now: NOW, enabled: false, paused: true, running: false, problems: [P('manual', 'm1', 100)], runs, settings: S(), manual: true })
  assert.ok(d.start)
  assert.equal(planRun({ now: NOW, enabled: true, paused: false, running: true, problems: [P('manual', 'm1')], runs, settings: S(), manual: true }).start, false)
})

// ------------------------------------------------------------------ brief and commit message

test('brief: problem, evidence, commits, check and standing rules; secrets scrubbed', () => {
  const brief = buildBrief({
    runId: 'r1',
    problem: { ...P('regression', 'regression:abc'), commit: 'abc123', evidence: ['token CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-abcdefghijklmnopqrstuvwxyz', 'ghp_abcdefghijklmnopqrstuvwxyz0123'] },
    instance: { name: 'pax', dir: '/i' },
    golemkitRoot: '/g',
    recentCommits: ['1234567 Fix fences'],
    rules: [...STANDING_RULES, 'no test bots near 545 70 45'],
    checkCommand: 'node /g/src/cli.ts check /wt',
    commitMsgFile: '.golem/commit-msg',
    proposalFile: '.golem/FRAMEWORK_PROPOSAL.md',
    frameworkWorktree: null
  })
  assert.match(brief, /git revert --no-commit abc123/)
  assert.match(brief, /1234567 Fix fences/)
  assert.match(brief, /no test bots near 545 70 45/)
  assert.match(brief, /never docker/)
  assert.match(brief, /node \/g\/src\/cli\.ts check \/wt/)
  assert.ok(!/sk-ant|ghp_abc/.test(brief), 'no tokens in the brief')
  assert.equal(scrubSecrets('MC_PASSWORD="hunter2" ok'), 'MC_PASSWORD=*** ok')
})

test('commit message: no Co-Authored-By, no em dashes, short subject, fallback', () => {
  assert.equal(cleanCommitMessage('Keep out of powder snow — always\n\nBody line – two\n\nCo-Authored-By: Claude <x@y>\n🤖 Generated with Claude Code', 'fb'), 'Keep out of powder snow, always\n\nBody line, two')
  assert.equal(cleanCommitMessage('', 'Fix stuck: no planks'), 'Fix stuck: no planks')
  assert.equal(cleanCommitMessage(null, 'x'), 'x')
  const long = cleanCommitMessage('a'.repeat(10) + ' ' + 'word '.repeat(30), 'x')
  assert.ok(long.length <= 72)
})

test('commands: placeholders are shell-quoted; cost parsed from agent output', () => {
  assert.equal(fillCommand('agent -p {promptFile} --x {unknown}', { promptFile: "/a b/it's.md" }), "agent -p '/a b/it'\\''s.md' --x {unknown}")
  assert.equal(parseCost('{"type":"result","total_cost_usd":0.4213}'), 0.4213)
  assert.equal(parseCost('Total cost: $1.50'), 1.5)
  assert.equal(parseCost('nothing'), undefined)
})

test('exec: a command that outlives its time limit is killed with its children', async () => {
  const r = await defaultExec('sh', ['-c', 'sleep 30 & sleep 30'], { cwd: tmp, timeoutMs: 200 })
  assert.equal(r.timedOut, true)
  assert.ok(r.ms < 10_000)
  const ok = await defaultExec('sh', ['-c', 'cat; echo done'], { cwd: tmp, input: 'brief\n' })
  assert.equal(ok.code, 0)
  assert.equal(ok.stdout, 'brief\ndone\n')
})

// ------------------------------------------------------------------ a whole run, against throwaway repos

const sh = (cwd: string, cmd: string) => execFileSync('sh', ['-c', cmd], { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } }).trim()
let repoN = 0

/** A bare "remote" and an instance clone of it with one commit on main. */
function repos (): { remote: string, inst: string, other: string } {
  const base = join(tmp, `repos${repoN++}`)
  mkdirSync(base, { recursive: true })
  const remote = join(base, 'remote.git')
  const inst = join(base, 'inst')
  const other = join(base, 'other')
  sh(base, `git init -q --bare -b main ${remote} && git clone -q ${remote} ${inst} 2>/dev/null`)
  sh(inst, 'git config user.name Test && git config user.email t@example.invalid && git config commit.gpgsign false && git checkout -q -b main')
  writeFileSync(join(inst, 'golem.yaml'), 'variant: buddy\n')
  writeFileSync(join(inst, '.gitignore'), '.worktrees/\n.golem/\ndata/\n')
  sh(inst, 'git add -A && git commit -qm init && git push -q origin main')
  sh(base, `git clone -q ${remote} ${other} && cd ${other} && git config user.name Other && git config user.email o@example.invalid && git config commit.gpgsign false`)
  return { remote, inst, other }
}

const problem = { ...P('stuck', 'stuck:no planks'), evidence: ['12:00 stuck, blocked: no planks', 'API_KEY=supersecretvalue'] }
const ctx = (inst: string, settings: Partial<AutonomySettings>, extra: Record<string, unknown> = {}) => ({
  id: `run${repoN}`, problem, manual: false, settings: S(settings), instance: { name: 'inst', dir: inst }, golemkitRoot: '/nonexistent-golemkit',
  autonomyDir: join(inst, 'data', 'autonomy'), ...extra
})
const writeFix = "mkdir -p src && echo 'export const x = 1' > src/fix.ts && printf 'Make planks before sticks \\342\\200\\224 always\\n\\nCo-Authored-By: Bot <b@example.invalid>\\n' > .golem/commit-msg"

test('run: fix, check, commit with a clean message, pull --rebase, push to main; worktree removed; nothing secret logged', async () => {
  const { inst, remote } = repos()
  const rec = await runOnce(ctx(inst, { git: true, push: true, agentCommand: `cat > /dev/null; echo "API_KEY=supersecretvalue"; ${writeFix}`, check: 'test -f src/fix.ts' }))
  assert.equal(rec.outcome, 'pushed', rec.detail)
  assert.equal(rec.check?.ok, true)
  assert.deepEqual(rec.changedFiles, ['src/'])
  const log = sh(inst, `git --git-dir ${remote} log -1 --format=%B main`)
  assert.equal(log, 'Make planks before sticks, always')
  assert.ok(!existsSync(join(inst, '.worktrees', `autonomy-${rec.id}`)), 'worktree removed')
  const runDir = join(inst, 'data', 'autonomy', 'runs', rec.id)
  assert.ok(!/supersecretvalue/.test(readFileSync(join(runDir, 'agent.log'), 'utf8')), 'agent log scrubbed')
  assert.ok(!/supersecretvalue/.test(readFileSync(join(runDir, 'brief.md'), 'utf8')), 'brief scrubbed')
  assert.ok(existsSync(join(runDir, 'result.json')))
  assert.ok(!sh(inst, `git --git-dir ${remote} ls-tree -r --name-only main`).includes('.golem'), 'the hand-back files are not committed')
})

test('run: a failing check commits nothing and keeps the worktree; git off leaves the change uncommitted; no change is reported', async () => {
  const a = repos()
  const failed = await runOnce(ctx(a.inst, { git: true, push: true, agentCommand: writeFix, check: 'echo broken; exit 3' }))
  assert.equal(failed.outcome, 'check_failed')
  assert.ok(failed.worktree && existsSync(join(failed.worktree, 'src', 'fix.ts')))
  assert.equal(sh(a.inst, `git --git-dir ${a.remote} rev-list --count main`), '1')
  const b = repos()
  const unc = await runOnce(ctx(b.inst, { git: false, agentCommand: writeFix, check: 'true' }))
  assert.equal(unc.outcome, 'uncommitted')
  assert.ok(unc.worktree && existsSync(join(unc.worktree, 'src', 'fix.ts')))
  const c = repos()
  const none = await runOnce(ctx(c.inst, { git: true, agentCommand: 'echo "nothing to fix, it was the weather"', check: 'true' }))
  assert.equal(none.outcome, 'no_change')
  assert.match(none.detail, /weather/)
  const d = repos()
  const committed = await runOnce(ctx(d.inst, { git: true, push: false, agentCommand: writeFix, check: 'true' }))
  assert.equal(committed.outcome, 'committed')
  assert.equal(sh(d.inst, `git --git-dir ${d.remote} rev-list --count main`), '1', 'not pushed')
  assert.ok(committed.branch?.startsWith('autonomy/'))
})

test('run: a conflicting upstream change aborts the rebase and reports; not a git repo is skipped', async () => {
  const { inst, other, remote } = repos()
  const agent = `(cd ${other} && echo 'variant: companion' > golem.yaml && git commit -qam upstream && git push -q origin HEAD:main) && echo 'variant: actor' > golem.yaml`
  const rec = await runOnce(ctx(inst, { git: true, push: true, agentCommand: agent, check: 'true' }))
  assert.equal(rec.outcome, 'push_conflict', rec.detail)
  assert.match(sh(inst, `git --git-dir ${remote} log -1 --format=%s main`), /upstream/)
  assert.ok(rec.branch && sh(inst, `git branch --list ${rec.branch}`).includes(rec.branch), 'the commit stays on its branch')
  assert.equal(sh(inst, 'git status --porcelain'), '', 'the instance checkout is untouched')
  const plain = join(tmp, 'plain')
  mkdirSync(plain, { recursive: true })
  const skipped = await runOnce(ctx(plain, { agentCommand: 'true' }, { exec: (async (cmd: string, args: string[], o: any) => cmd === 'git' && args[0] === 'rev-parse' ? { code: 128, stdout: '', stderr: 'not a git repository', timedOut: false, ms: 1 } : defaultExec(cmd, args, o)) as Exec }))
  assert.equal(skipped.outcome, 'skipped')
})

test('run: a framework proposal becomes a golemkit branch and a PR (gh faked); golemkit main is not touched', async () => {
  const inst = repos()
  const gk = repos()   // stands in for the golemkit checkout and its origin
  const calls: string[][] = []
  const exec: Exec = async (cmd, args, o) => {
    if (cmd === 'gh') { calls.push(args); return { code: 0, stdout: 'https://github.com/example/golemkit/pull/7\n', stderr: '', timedOut: false, ms: 1 } }
    return defaultExec(cmd, args, o)
  }
  const agent = 'printf "## Problem\\nThe walk planner ignores snow.\\n" > .golem/FRAMEWORK_PROPOSAL.md'
  const rec = await runOnce({ ...ctx(inst.inst, { frameworkPrs: true, agentCommand: agent, check: 'true' }), golemkitRoot: gk.inst, exec })
  assert.equal(rec.outcome, 'no_change')
  assert.equal(rec.pr, 'https://github.com/example/golemkit/pull/7')
  assert.equal(calls[0]![0], 'pr')
  assert.ok(calls[0]!.includes('--base') && calls[0]!.includes('main'))
  const branches = sh(gk.inst, `git --git-dir ${gk.remote} branch --format='%(refname:short)'`)
  assert.match(branches, /autonomy\/inst-/)
  assert.equal(sh(gk.inst, `git --git-dir ${gk.remote} rev-list --count main`), '1', 'golemkit main untouched')
  const files = sh(gk.inst, `git --git-dir ${gk.remote} ls-tree -r --name-only ${rec.framework!.branch}`)
  assert.match(files, /openspec\/changes\/autonomy-stuck-no-planks\/proposal\.md/)
})

// ------------------------------------------------------------------ supervisor and the owner action

const variant = defineVariant({ name: 'v', skills: [], brains: [] })

test('supervisor: records runs, finds crashes from an unclean marker, pause/resume, status line', async () => {
  const dataDir = join(tmp, 'sup')
  mkdirSync(join(dataDir, 'autonomy'), { recursive: true })
  writeFileSync(join(dataDir, 'autonomy', 'process.json'), JSON.stringify({ pid: 99, startedAt: NOW - HOUR, beatAt: NOW - 30 * MIN, clean: false, code: null }))
  const agent = new Agent(variant, { host: 'x.invalid', port: 1, auth: 'offline', version: '1.21.1' }, { username: 'Sup', owners: ['Owner'], dataDir, settings: { autonomy: { enabled: true } } })
  let now = NOW
  const runs: string[] = []
  const sup = new AutonomySupervisor({
    agent, instance: { name: 'sup', dir: tmp }, golemkitRoot: '/g', now: () => now, tickMs: 3_600_000,
    log: { info () {}, warn () {}, debug () {}, error () {}, trace () {}, child () { return this } } as any,
    run: async (c) => { runs.push(c.problem.fingerprint); return { id: c.id, startedAt: now, endedAt: now, fingerprint: c.problem.fingerprint, kind: c.problem.kind, title: c.problem.title, manual: c.manual, outcome: 'no_change', detail: 'nothing', durationMs: 1000 } }
  })
  sup.start()
  assert.equal(agent.autonomy, sup)
  now += 10 * MIN
  await sup.tick()
  assert.equal(runs.length, 1, 'the crash found at start is worked on')
  assert.match(runs[0]!, /^crash:/)
  await new Promise(r => setTimeout(r, 10))
  assert.equal(sup.history().length, 1)
  assert.ok(existsSync(join(dataDir, 'autonomy', 'runs.jsonl')))
  sup.pause()
  assert.equal(sup.paused, true)
  assert.match(sup.describe(), /paused/)
  sup.resume()
  assert.equal(sup.paused, false)
  const r = sup.runNow('stop walking into lava')
  assert.ok(r.ok)
  await r.done
  assert.equal(runs[1], 'manual:stop walking into lava')
  sup.stop()
  await agent.stop()
})

test('autonomy action: owners only, never an LLM tool, explains when there is no instance', async () => {
  const agent = new Agent(variant, { host: 'x.invalid', port: 1, auth: 'offline', version: '1.21.1' }, { username: 'Act', owners: ['Owner'], dataDir: join(tmp, 'act') })
  assert.ok(agent.getAction('autonomy'))
  assert.ok(!agent.actionCatalog().some(a => a.name === 'autonomy'))
  const call = async (params: Record<string, unknown>, caller: { kind: string, name: string }) => {
    const r = await autonomyAction.run({ agent, caller } as any, params as any)
    return typeof r === 'string' ? r : (r as { message: string }).message
  }
  assert.match(await call({ cmd: 'run' }, { kind: 'brain', name: 'llm' }), /only owners/)
  assert.match(await call({ cmd: 'status' }, { kind: 'player', name: 'Stranger' }), /only owners/)
  assert.match(await call({}, { kind: 'player', name: 'Owner' }), /needs an instance/)
  await agent.stop()
})
