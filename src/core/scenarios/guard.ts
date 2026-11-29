// Scenarios set the world up with operator commands (teleport, give, fill, summon, time), so they
// may only ever run against the private local test server (docs/guide/scenarios.md#safety). Pure.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export interface ServerAddress { host: string, port: number }

/** Why `target` is not the local test server at `expected`, or null when it is. */
export function notTestServer (target: ServerAddress, expected: ServerAddress): string | null {
  const host = String(target.host ?? '').trim().toLowerCase()
  if (!LOOPBACK.has(host)) return `scenarios only run against the local test server (localhost), not ${target.host}`
  if (!LOOPBACK.has(String(expected.host).toLowerCase())) return `the test server address must be on localhost, not ${expected.host}`
  // a tunnel to a real server on localhost:25565 must not pass: only the test server's own port
  if (Number(target.port) !== Number(expected.port)) return `scenarios only run against the test server's port ${expected.port}, not ${target.port}`
  return null
}

/** Throws unless `target` is the local test server. */
export function assertTestServer (target: ServerAddress, expected: ServerAddress): void {
  const why = notTestServer(target, expected)
  if (why) throw new Error(why)
}
