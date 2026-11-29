// Instance directories (docs/guide/instances.md): one bot's profile, context pack, code, tests
// and runtime data in a directory of its own (usually its own git repo), outside the golemkit
// checkout.
//
//   golem.yaml      the profile (same schema as profiles/*.yaml; paths relative to this dir)
//   context/        the context pack (AGENTS.md, USER.md, MEMORY.md, hooks.yaml, skills/)
//   src/index.ts    instance code: default-exports defineInstance({ skills, brains, actions, behaviors })
//   test/           the instance's tests (node --test, through `cli.ts check`)
//   data/           runtime data: journal, store, status, autonomy runs (gitignored)
//
// The variant comes from golemkit (`variant: companion`) or the instance (`variant: ./src/variant.ts`);
// applyInstance() adds the instance's skills, brains, actions and behaviours on top. Instance code
// is reloadable: a hot reload imports src/index.ts again with the new generation.
import { existsSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { ActionDef } from './action.ts'
import type { BrainDef } from './brain.ts'
import type { BotDefinition } from './definition.ts'
import { defineSkill, type SkillDef } from './skill.ts'
import { generationUrl } from './reload/hooks.ts'

/** What an instance's src/index.ts default-exports. Every field is optional. */
export interface InstanceDefinition {
  /** Shown in logs; default the instance name. */
  name?: string
  /** Extra skills (defineSkill), added after the variant's. */
  skills?: SkillDef[]
  /** Extra brains (defineBrain), added after the variant's. */
  brains?: BrainDef[]
  /** Loose actions, gathered into one skill named `instance`. */
  actions?: ActionDef<any>[]
  /** Extra armable behaviours (defineBehavior from `golemkit/behaviors`) for the behaviours brain. */
  behaviors?: readonly { name: string }[]
  /** Settings defaults under the profile's (the profile wins). */
  settings?: Record<string, unknown>
  /** Last word: gets the composed definition, returns the one to run. */
  extend? (def: BotDefinition): BotDefinition
}

export function defineInstance (def: InstanceDefinition): InstanceDefinition {
  return def
}

/** The variant with the instance's additions. Pure: nothing is mutated. */
export function applyInstance (base: BotDefinition, inst: InstanceDefinition | null | undefined): BotDefinition {
  if (!inst) return base
  const extraSkills = [...(inst.skills ?? []), ...(inst.actions?.length ? [defineSkill({ name: 'instance', description: 'actions from the instance code', actions: inst.actions })] : [])]
  const def: BotDefinition = {
    ...base,
    skills: [...base.skills, ...extraSkills],
    brains: [...base.brains, ...(inst.brains ?? [])],
    ...(inst.behaviors?.length ? { behaviors: [...(base.behaviors ?? []), ...inst.behaviors] } : {}),
    ...(inst.settings ? { settings: { ...base.settings, ...inst.settings } } : {})
  }
  return inst.extend ? inst.extend(def) : def
}

/** The profile file names an instance directory may hold, in order. */
export const INSTANCE_PROFILE_FILES = ['golem.yaml', 'golem.yml', 'profile.yaml'] as const

export interface InstancePaths {
  /** Absolute instance directory. */
  dir: string
  /** Instance name: the directory name (a profile `name:` key overrides it later). */
  name: string
  profileFile: string
  /** src/index.ts, or null when the instance has no code. */
  entry: string | null
  contextDir: string
  dataDir: string
  testDir: string
}

const isDir = (p: string): boolean => { try { return statSync(p).isDirectory() } catch { return false } }

/** The profile file in `dir`, or null. */
export function instanceProfileFile (dir: string): string | null {
  for (const f of INSTANCE_PROFILE_FILES) if (existsSync(join(dir, f))) return join(dir, f)
  return null
}

/**
 * The instance directory `arg` points at: a directory with a golem.yaml (or profile.yaml), or
 * that profile file itself. Null when it is neither (a profile or variant name).
 */
export function findInstanceDir (arg: string | undefined, cwd = process.cwd()): string | null {
  if (!arg) return null
  const p = resolve(cwd, arg)
  if (isDir(p)) return instanceProfileFile(p) ? p : null
  if (existsSync(p) && (INSTANCE_PROFILE_FILES as readonly string[]).includes(basename(p))) return dirname(p)
  return null
}

export function instancePaths (dir: string): InstancePaths {
  const abs = resolve(dir)
  const profileFile = instanceProfileFile(abs)
  if (!profileFile) throw new Error(`${abs} is not an instance directory (no ${INSTANCE_PROFILE_FILES.join(' / ')})`)
  const entry = join(abs, 'src', 'index.ts')
  return {
    dir: abs,
    name: basename(abs),
    profileFile,
    entry: existsSync(entry) ? entry : null,
    contextDir: join(abs, 'context'),
    dataDir: join(abs, 'data'),
    testDir: join(abs, 'test')
  }
}

/**
 * The variant file a profile's `variant:` names: golemkit's variants/<name>.ts or
 * variants/<name>/index.ts, else a .ts path relative to `base` (the instance dir).
 */
export function variantFileFor (name: string, root: string, base = process.cwd()): string {
  const dir = join(root, 'variants')
  const candidates = [join(dir, `${name}.ts`), join(dir, name, 'index.ts'), resolve(base, name)]
  const file = candidates.find(f => f.endsWith('.ts') && existsSync(f))
  if (!file) throw new Error(`no variant or profile "${name}" (looked in ${dir} and ${join(root, 'profiles')})`)
  return file
}

/**
 * Builds the definition for a code generation: the variant file and the instance entry imported
 * with that generation's tag (so their reloadable imports come in fresh), composed by applyInstance.
 */
export function instanceLoader (variantFile: string, entry: string | null, importer: (url: string) => Promise<unknown> = url => import(url)): (gen: number) => Promise<BotDefinition> {
  return async (gen) => {
    const base = (await importer(generationUrl(variantFile, gen)) as { default?: BotDefinition })?.default
    if (!base?.name || !Array.isArray(base.skills)) throw new Error(`${variantFile} must default-export defineVariant({...})`)
    if (!entry) return base
    const inst = (await importer(generationUrl(entry, gen)) as { default?: InstanceDefinition })?.default
    if (inst !== undefined && (typeof inst !== 'object' || inst === null)) throw new Error(`${entry} must default-export defineInstance({...})`)
    return applyInstance(base, inst)
  }
}
