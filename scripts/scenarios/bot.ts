// The bot a scenario run measures: an in-repo profile (profiles/<name>.yaml) or an instance
// directory, with its behaviours, skills and instance code but without the LLM brain (and the
// intents, hooks and self-improver brains that talk to people), like the survival bench.
// docs/guide/scenarios.md#the-bot
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BotDefinition } from '../../src/core/index.ts'
import { loadProfile, parseProfile } from '../../src/core/profile.ts'
import { findInstanceDir, instanceLoader, instancePaths } from '../../src/core/instance.ts'
import { installReloadHooks, addReloadRoot } from '../../src/core/reload/hooks.ts'
import { testSettings } from '../survival-stats.ts'
import { ROOT } from './config.ts'

/** Brains that need people or a model; the scenario bot runs on its behaviours and reflexes. */
const DROP_BRAINS = new Set(['llm', 'intents', 'hooks', 'self', 'scene'])

export interface ScenarioBot {
  /** A short name for files and the scorecard: the profile or instance name. */
  name: string
  def: BotDefinition
  settings: Record<string, unknown>
  canDig: boolean
  /** Where its baseline lives by default. */
  baselineFile: string
  instanceDir: string | null
}

function variantFile (name: string, base: string): string {
  const candidates = [join(ROOT, 'variants', `${name}.ts`), join(ROOT, 'variants', name, 'index.ts'), resolve(base, name)]
  const file = candidates.find(f => f.endsWith('.ts') && existsSync(f))
  if (!file) throw new Error(`no variant "${name}"`)
  return file
}

const strip = (def: BotDefinition): BotDefinition => ({ ...def, brains: def.brains.filter(b => !DROP_BRAINS.has(b.name)) })

/**
 * The survival bench's test settings, minus what makes a fresh bot leave the scenario: a pending
 * start-over (settings.startOver.go fires once per data dir, so every scenario would pack up and
 * walk 500+ blocks away) and its behaviour, and a pending fortress run.
 */
export function scenarioSettings (settings: Record<string, unknown>): Record<string, unknown> {
  const s = testSettings(settings)
  delete s.startOver
  // a fortress run the instance set up would walk off to scout round world spawn too (a scenario sets its own)
  delete s.fortress
  s.behaviors = { ...(s.behaviors as Record<string, unknown>), start_over: false }
  return s
}

export async function loadScenarioBot (target: string): Promise<ScenarioBot> {
  const inst = findInstanceDir(target)
  if (inst) {
    const paths = instancePaths(inst)
    installReloadHooks(ROOT)
    addReloadRoot(paths.dir)
    const profile = parseProfile(readFileSync(paths.profileFile, 'utf8'), paths.name, paths.profileFile, { contextDir: paths.contextDir, dataDir: paths.dataDir })
    const def = await instanceLoader(variantFile(profile.profile.variant, paths.dir), paths.entry)(0)
    return {
      name: profile.name,
      def: strip(def),
      settings: scenarioSettings(profile.options.settings ?? {}),
      canDig: profile.options.canDig ?? true,
      baselineFile: join(paths.dir, 'scenarios', 'baseline.json'),
      instanceDir: paths.dir
    }
  }
  const profile = loadProfile(target, join(ROOT, 'profiles'))
  if (profile) {
    const def = (await import(pathToFileURL(variantFile(profile.profile.variant, ROOT)).href)).default as BotDefinition
    return {
      name: profile.name,
      def: strip(def),
      settings: scenarioSettings(profile.options.settings ?? {}),
      canDig: profile.options.canDig ?? true,
      baselineFile: join(ROOT, 'scripts', 'scenarios', 'baselines', `${profile.name}.json`),
      instanceDir: null
    }
  }
  const def = (await import(pathToFileURL(variantFile(target, ROOT)).href)).default as BotDefinition
  return { name: def.name, def: strip(def), settings: scenarioSettings({}), canDig: true, baselineFile: join(ROOT, 'scripts', 'scenarios', 'baselines', `${def.name}.json`), instanceDir: null }
}
