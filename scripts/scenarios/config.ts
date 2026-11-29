// The private local test server that scenarios run against (docs/guide/scenarios.md#the-test-server).
// Rootless podman only. Everything binds to 127.0.0.1; RCON is for scenario setup only.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '..', '..')

const env = process.env
const int = (v: string | undefined, d: number): number => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : d }

export type TestServerType = 'NEOFORGE' | 'VANILLA' | 'PAPER'

export const TESTSERVER = {
  container: 'golemkit-testserver',
  volume: 'golemkit-testserver-data',
  image: env.GOLEM_TESTSERVER_IMAGE || 'docker.io/itzg/minecraft-server:java21',
  host: '127.0.0.1',
  port: int(env.GOLEM_TESTSERVER_PORT, 25570),
  rconPort: int(env.GOLEM_TESTSERVER_RCON_PORT, 25571),
  /** The production platform is NeoForge 1.21.1 (src/adapters/minecraft-java/platforms/neoforge). */
  type: (env.GOLEM_TESTSERVER_TYPE?.toUpperCase() || 'NEOFORGE') as TestServerType,
  version: '1.21.1',
  neoforgeVersion: env.GOLEM_TESTSERVER_NEOFORGE || '21.1.268',
  seed: 'golemkit-scenarios',
  /** Java heap; the container is capped a bit above it (memoryLimit) so a laptop running it stays usable. */
  memory: env.GOLEM_TESTSERVER_MEMORY || '2G',
  memoryLimit: env.GOLEM_TESTSERVER_MEMORY_LIMIT || '2560m',
  spawnProtection: 16,
  /** Where the world spawn sits: scenarios stay 1000+ blocks away from it except the spawn protection one. */
  worldSpawn: { x: 0, y: 65, z: 0 },
  /** Ground level of the flat world: grass at y 64, so the bot stands at y 65; stone from y 60 down to -63. */
  groundY: 64,
  secretFile: join(ROOT, 'data', 'testserver', 'rcon.secret')
}

/**
 * MC_PLATFORM for the bot that joins it (GOLEM_TESTSERVER_PLATFORM overrides): the production
 * platform, neoforge, on the NeoForge server. (It used to join as a vanilla client: minecraft-protocol
 * read NeoForge's own command argument types out of step and disconnected with "impossible command
 * tree"; platforms/neoforge/commandTree.ts reads them now.)
 */
export function platformOf (type: TestServerType): 'neoforge' | 'vanilla' | 'paper' {
  const o = env.GOLEM_TESTSERVER_PLATFORM
  if (o === 'neoforge' || o === 'vanilla' || o === 'paper') return o
  return type === 'PAPER' ? 'paper' : type === 'NEOFORGE' ? 'neoforge' : 'vanilla'
}

/**
 * The flat world's layers: bedrock, 124 stone, 3 dirt, grass (top at y 64). No trees, caves or
 * lakes: every feature a scenario needs it builds itself. The surface sits above y 40, where
 * slimes spawn in slime chunks at any light (a default superflat world is full of them).
 */
export const FLAT_WORLD = {
  layers: [
    { block: 'minecraft:bedrock', height: 1 },
    { block: 'minecraft:stone', height: 124 },
    { block: 'minecraft:dirt', height: 3 },
    { block: 'minecraft:grass_block', height: 1 }
  ],
  biome: 'minecraft:plains',
  features: false,
  lakes: false
}

/** The RCON password: made once, kept in data/testserver/rcon.secret (mode 600, gitignored), never printed. */
export function rconPassword (create = false): string | null {
  const f = TESTSERVER.secretFile
  if (existsSync(f)) return readFileSync(f, 'utf8').trim()
  if (!create) return null
  mkdirSync(dirname(f), { recursive: true })
  const pw = randomBytes(18).toString('base64url')
  writeFileSync(f, pw + '\n', { mode: 0o600 })
  chmodSync(f, 0o600)
  return pw
}
