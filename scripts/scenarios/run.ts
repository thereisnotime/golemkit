// Scenario runner (docs/guide/scenarios.md): N randomized scenarios per problem category against
// the private local test server, a per-category scorecard, JSON results under data/scenarios/, and
// a comparison with the stored baseline.
//   node scripts/scenarios/run.ts [movement|safety|needs|all] [--runs N] [--seed S] [--bot pax|<instance-dir>]
//        [--only <kind>] [--id <category/kind#seed>] [--baseline file] [--save-baseline] [--max-drop 0.2]
//        [--gate] [--list] [--log-level debug]
// Exit: 0 fine, 1 a category regressed beyond --max-drop, 2 usage, 3 no test server.
// --gate (the autonomy scenario gate): exit 1 on a regression; with no baseline yet, or a better
// pass rate, the baseline file is written (in an instance repo it is committed with the change).
// The seed and runs default to the baseline's, so a comparison replays the same scenarios.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { configureLogging } from '../../src/core/index.ts'
import {
  CATEGORIES, compareToBaseline, formatScorecard, isCategory, makeBaseline, mergeBaseline, runScenario, scenarioDiff, scorecard,
  type Baseline, type Category, type ScenarioResult
} from '../../src/core/scenarios/index.ts'
import { SCENARIO_EXIT } from '../../src/core/autonomy/scenarioGate.ts'
import { GENERATORS } from './generators/index.ts'
import { planScenarios, scenarioById, type McScenario } from './mc.ts'
import { ROOT, TESTSERVER } from './config.ts'
import { connectRcon, containerState } from './testserver.ts'
import { loadScenarioBot } from './bot.ts'
import { McScenarioDriver } from './driver.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: 'string' },
    seed: { type: 'string' },
    bot: { type: 'string', default: 'pax' },
    only: { type: 'string' },
    id: { type: 'string', multiple: true },
    baseline: { type: 'string' },
    'save-baseline': { type: 'boolean' },
    'max-drop': { type: 'string', default: '0.2' },
    'min-runs': { type: 'string', default: '2' },
    gate: { type: 'boolean' },
    list: { type: 'boolean' },
    verbose: { type: 'boolean', short: 'v' },
    'log-level': { type: 'string' }
  }
})

const t0 = Date.now()
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`)

function readBaseline (file: string): Baseline | null {
  try { return JSON.parse(readFileSync(file, 'utf8')) as Baseline } catch { return null }
}

function gitHead (): string | undefined {
  try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim() } catch { return undefined }
}

async function main (): Promise<number> {
  const which = positionals[0] ?? 'all'
  if (which !== 'all' && !isCategory(which)) { console.error(`unknown category ${which} (movement, safety, needs or all)`); return SCENARIO_EXIT.usage }
  const categories: Category[] = which === 'all' ? [...CATEGORIES] : [which]

  if (values.list && !values.bot) return 0
  const bot = values.list ? null : await loadScenarioBot(values.bot!)
  const baselineFile = values.baseline ?? bot?.baselineFile ?? join(ROOT, 'scripts', 'scenarios', 'baselines', `${values.bot}.json`)
  const baseline = readBaseline(baselineFile)
  const runs = Number(values.runs ?? baseline?.runs ?? 3)
  const seed = Number(values.seed ?? baseline?.seed ?? 1)
  if (!Number.isInteger(runs) || runs < 1 || !Number.isInteger(seed)) { console.error('--runs and --seed take whole numbers'); return SCENARIO_EXIT.usage }

  let scenarios: McScenario[]
  if (values.id?.length) {
    scenarios = values.id.map(id => { const s = scenarioById(GENERATORS, id); if (!s) throw new Error(`no scenario ${id}`); return s })
  } else {
    // without --runs, each category replays as many as its baseline has
    scenarios = categories.flatMap(c => planScenarios(GENERATORS, [c], values.runs ? runs : Number(baseline?.runsBy?.[c] ?? runs), seed, values.only))
  }

  if (values.list) {
    for (const g of GENERATORS.filter(x => categories.includes(x.category))) console.log(`${g.category.padEnd(8)} ${g.kind.padEnd(20)} ${g.description}`)
    console.log('')
    for (const s of scenarios) console.log(`${s.id.padEnd(36)} ${s.title}`)
    return 0
  }

  // only the local test server
  if (containerState() !== 'running') { console.error(`no local test server running (${TESTSERVER.container}); start it with: just testserver up`); return SCENARIO_EXIT.noServer }
  const rcon = await connectRcon()
  if (!rcon) { console.error('the local test server does not answer RCON (still starting? just testserver status)'); return SCENARIO_EXIT.noServer }

  // leftovers of a run that was killed: force-loaded chunks, a moved world spawn
  if (!process.env.SCENARIO_PARALLEL) {
    await rcon.command('forceload remove all')
    await rcon.command(`setworldspawn ${TESTSERVER.worldSpawn.x} ${TESTSERVER.worldSpawn.y} ${TESTSERVER.worldSpawn.z}`)
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const outDir = join(ROOT, 'data', 'scenarios', `${stamp}-${bot!.name}${which === 'all' ? '' : `-${which}`}`)
  mkdirSync(outDir, { recursive: true })
  // the bot's log goes to bot.log in the run dir (--log-level debug shows the movement planner's steps)
  configureLogging({ level: values['log-level'] ?? (values.verbose ? 'info' : 'warn'), file: join(outDir, 'bot.log') })
  log(`${scenarios.length} scenario(s) for ${bot!.name}, seed ${seed}, ${runs} per category; results in ${outDir}`)
  const driver = new McScenarioDriver({ rcon, bot: bot!, dataDir: join(outDir, 'bots'), log })
  const ac = new AbortController()
  process.once('SIGINT', () => { log('stopping after this scenario (Ctrl-C again to quit now)'); ac.abort(); process.once('SIGINT', () => process.exit(130)) })
  // a timeout or kill: the same (the scenario's teardown resets the world spawn and deops the owner)
  process.once('SIGTERM', () => { log('stopping after this scenario (terminated)'); ac.abort() })

  const results: ScenarioResult[] = []
  for (const spec of scenarios) {
    if (ac.signal.aborted) break
    log(`${spec.id}: ${spec.title}`)
    const r = await runScenario(spec, driver, { signal: ac.signal, log })
    results.push(r)
    log(`  ${r.error ? 'ERROR' : r.passed ? 'pass ' : 'FAIL '} ${r.reason}${r.error ? ` (${r.error})` : ''}; damage ${r.damageTaken}, deaths ${r.deaths}, stuck ${r.stuckS} s`)
    writeFileSync(join(outDir, 'results.json'), JSON.stringify({ bot: bot!.name, seed, runs, commit: gitHead(), results }, null, 2) + '\n')
  }
  rcon.close()

  const card = scorecard(results)
  const cmp = compareToBaseline(card, baseline, { maxDrop: Number(values['max-drop']), minRuns: Number(values['min-runs']) })
  const diff = scenarioDiff(baseline, results)
  console.log('')
  console.log(`scorecard: ${bot!.name}, seed ${seed}, ${runs} per category${baseline ? `; baseline from ${baseline.createdAt.slice(0, 10)}${baseline.commit ? ` (${baseline.commit})` : ''}` : '; no baseline'}`)
  console.log(formatScorecard(card, cmp))
  if (diff.newlyFailing.length) console.log(`  newly failing: ${diff.newlyFailing.join(', ')}`)
  if (diff.newlyPassing.length) console.log(`  newly passing: ${diff.newlyPassing.join(', ')}`)
  for (const c of cmp) if (c.regressed) console.log(`  ${c.category}: ${c.note}`)
  const summary = { at: new Date().toISOString(), bot: bot!.name, seed, runs, commit: gitHead(), dir: outDir, card, comparison: cmp, ...diff }
  writeFileSync(join(outDir, 'scorecard.json'), JSON.stringify(summary, null, 2) + '\n')
  appendFileSync(join(ROOT, 'data', 'scenarios', 'results.jsonl'), JSON.stringify(summary) + '\n')

  const regressed = cmp.some(c => c.regressed)
  const next = makeBaseline(results, { bot: bot!.name, seed, runs, commit: gitHead() })
  next.runsBy = Object.fromEntries(categories.map(c => [c, scenarios.filter(s => s.category === c).length]))
  const write = values['save-baseline'] || (values.gate && !regressed && (!baseline || cmp.some(c => c.improved || c.baseline === null)))
  if (write && !values.id?.length && !ac.signal.aborted) {
    mkdirSync(dirname(baselineFile), { recursive: true })
    // read again: another category's run may have written it meanwhile
    writeFileSync(baselineFile, JSON.stringify(mergeBaseline(readBaseline(baselineFile), next), null, 2) + '\n')
    console.log(`baseline written: ${baselineFile}`)
  }
  if (ac.signal.aborted) return SCENARIO_EXIT.usage
  return regressed ? SCENARIO_EXIT.regressed : SCENARIO_EXIT.ok
}

main().then(code => { process.exitCode = code; setTimeout(() => process.exit(code), 500).unref() })
  .catch(e => { console.error(`scenarios: ${(e as Error).stack ?? e}`); process.exit(SCENARIO_EXIT.usage) })
