// Which source files hot reload replaces (docs/guide/hot-reload.md). Two layers:
//   stable      loaded once per process: the CLI, core (agent, action lock, chat queue, storage,
//               journal, toggles, fleets, this reload machinery) and the Minecraft adapter's
//               session plumbing (the Mineflayer bot and its socket, platforms, journal capture,
//               death causes, dig refusals, own air, respawn) plus the few planners it imports.
//   reloadable  everything else under src/ and variants/: skills and their planners, brains,
//               the behaviour library, reflexes, needs, NPC behaviours, context packs, the LLM
//               runtime, variants. A reload imports a fresh copy of all of it (?gen=N).
// The stable set must be closed under imports: a stable file that imported a reloadable one
// would pin an old copy. test/reload.test.ts walks the import graph to keep it that way.

/** Path prefixes (relative to the repo root, '/' separators) of the stable layer. A trailing '/' is a directory. */
export const STABLE_PATHS: readonly string[] = [
  'src/cli.ts',
  'src/core/',
  'src/adapters/minecraft-java/platforms/',
  // the adapter's own files (not its brains/, behaviors/, needs/, npc/, skills/ or index.ts barrel)
  'src/adapters/minecraft-java/adapter.ts',
  'src/adapters/minecraft-java/air.ts',
  'src/adapters/minecraft-java/danger.ts',
  'src/adapters/minecraft-java/deaths.ts',
  'src/adapters/minecraft-java/helpers.ts',
  'src/adapters/minecraft-java/humanize.ts',
  'src/adapters/minecraft-java/journal-capture.ts',
  'src/adapters/minecraft-java/modded.ts',
  'src/adapters/minecraft-java/noBreak.ts',
  'src/adapters/minecraft-java/platform.ts',
  'src/adapters/minecraft-java/refusals.ts',
  'src/adapters/minecraft-java/respawn.ts',
  'src/adapters/minecraft-java/types.ts',
  'src/adapters/minecraft-java/viewDistance.ts',
  // planners the adapter's pathfinder setup and own-air tracking import
  'src/skills/airPlan.ts',
  'src/skills/enchants.ts',
  'src/skills/hazard.ts',
  'src/skills/hazardPlan.ts',
  'src/skills/sprintPlan.ts',
  // the guarded movement keys (own air steers through them) and the step guard
  'src/skills/steer.ts',
  'src/skills/stepGuard.ts',
  // travel's air breaks (helpers.ts) and the adapter binding settings.travel
  'src/skills/travelWaterPlan.ts'
]

/** Directories (relative, trailing '/') whose files hot reload can replace, minus the stable paths. */
export const RELOADABLE_ROOTS: readonly string[] = ['src/', 'variants/']

/** True for a file in the stable layer. `rel` is relative to the repo root. */
export function isStablePath (rel: string): boolean {
  const p = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  return STABLE_PATHS.some(s => s.endsWith('/') ? p.startsWith(s) : p === s)
}

/** True for a .ts file a reload replaces. */
export function isReloadablePath (rel: string): boolean {
  const p = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!p.endsWith('.ts') || p.includes('node_modules/')) return false
  return RELOADABLE_ROOTS.some(r => p.startsWith(r)) && !isStablePath(p)
}

/** Directories of an instance (docs/guide/instances.md) whose .ts files reload: all of its code. */
export const INSTANCE_RELOADABLE_ROOTS: readonly string[] = ['src/']

/** True for a .ts file of an instance that a reload replaces. `rel` is relative to the instance dir. */
export function isInstanceReloadablePath (rel: string): boolean {
  const p = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  if (!p.endsWith('.ts') || p.includes('node_modules/')) return false
  return INSTANCE_RELOADABLE_ROOTS.some(r => p.startsWith(r))
}
