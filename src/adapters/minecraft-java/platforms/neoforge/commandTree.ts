// NeoForge sends a NeoForge client its own command argument types in the command tree
// (declare_commands): `/config showfile <mod> <type>` uses neoforge:modid and neoforge:enum, and
// any player may run it. Their numeric ids come from the synced minecraft:command_argument_type
// registry (plain NeoForge 21.1: 54 test_argument, 55 test_class, 56 neoforge:enum,
// 57 neoforge:modid). minecraft-protocol only knows the vanilla ids 0-53, so it read the rest of
// the packet out of step (41 nodes, root index 71) and then dropped the connection with "Server
// sent an impossible command tree". Which servers that hits depends on what commands the player
// is shown, so a production server could pass while a plain one failed.
//
// Two parts:
// - the argument types the registry names are added to the shared protocol definition before the
//   play state's parser is built (it is built once per process and version), with their wire
//   layout when we know it;
// - a guard drops a command tree that still came out wrong (an argument type with no layout, or a
//   parser built before the registry arrived), so the bot stays connected without one.
import { createRequire } from 'node:module'
import type { Client } from 'minecraft-protocol'
import type { RegistrySnapshot } from './registries.ts'

const require = createRequire(import.meta.url)

/** Wire layout of each modded argument type's properties (ArgumentTypeInfo.serializeToNetwork). */
export const ARGUMENT_LAYOUTS: Record<string, unknown> = {
  'minecraft:test_argument': 'void',
  'minecraft:test_class': 'void',
  'neoforge:modid': 'void', // SingletonArgumentInfo
  'neoforge:enum': ['container', [{ name: 'enumClass', type: 'string' }]] // EnumArgument.Info: writeUtf(class name)
}

/** Registry names minecraft-data spells differently for the same type. */
const SAME_AS: Record<string, string> = { 'minecraft:nbt_compound_tag': 'minecraft:nbt' }

interface ParserDef { mappings: Record<string, string>, fields: Record<string, unknown> }

/** The parser mapper and the properties switch inside command_node, or null if the shape is unexpected. Pure. */
export function parserDef (commandNode: unknown): ParserDef | null {
  let mappings: Record<string, string> | null = null
  let fields: Record<string, unknown> | null = null
  const walk = (v: unknown): void => {
    if (mappings && fields) return
    if (Array.isArray(v)) {
      if (v[0] === 'mapper' && (v[1] as { mappings?: Record<string, string> })?.mappings?.['0'] === 'brigadier:bool') mappings = (v[1] as { mappings: Record<string, string> }).mappings
      else if (v[0] === 'switch' && (v[1] as { compareTo?: string })?.compareTo === 'parser') fields = (v[1] as { fields: Record<string, unknown> }).fields
      for (const x of v) walk(x)
    } else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x)
  }
  walk(commandNode)
  return mappings && fields ? { mappings, fields } : null
}

/**
 * Adds the registry's argument types to a protocol's command_node. Returns the names it could
 * not add (no known layout, or the id is taken by another name). Mutates `protocol`.
 */
export function addArgumentTypes (protocol: { types?: Record<string, unknown> }, registry: Record<number, string>, layouts = ARGUMENT_LAYOUTS): string[] {
  const def = parserDef(protocol.types?.command_node)
  if (!def) return Object.values(registry)
  const missing: string[] = []
  for (const [id, name] of Object.entries(registry)) {
    const have = def.mappings[id]
    if (have === name || (have !== undefined && have === SAME_AS[name])) continue
    if (have !== undefined || !(name in layouts)) { missing.push(name); continue }
    def.mappings[id] = name
    if (!(name in def.fields)) def.fields[name] = layouts[name]
  }
  return missing
}

/** Whether a parsed command tree is usable: every parser known, every index in range. Pure. */
export function commandTreeOk (packet: { nodes?: unknown, rootIndex?: unknown }): boolean {
  const nodes = packet.nodes as { children?: unknown, redirectNode?: unknown, extraNodeData?: { parser?: unknown } }[] | undefined
  if (!Array.isArray(nodes) || typeof packet.rootIndex !== 'number' || packet.rootIndex >= nodes.length) return false
  for (const n of nodes) {
    if (!Array.isArray(n?.children) || n.children.some(c => typeof c !== 'number' || c >= nodes.length)) return false
    if (typeof n.redirectNode === 'number' && n.redirectNode >= nodes.length) return false
    const p = n.extraNodeData?.parser
    if (p !== undefined && typeof p !== 'string') return false
  }
  return true
}

/** Hooks a client: argument types from the registry sync, and the guard. */
export function attachCommandTree (client: Client, version: string, log: (msg: string) => void): void {
  client.on('neoforge_registry' as never, (snap: RegistrySnapshot) => {
    if (snap.name !== 'minecraft:command_argument_type') return
    try {
      const protocol = require('minecraft-data')(version)?.protocol
      const missing = protocol ? addArgumentTypes(protocol, snap.ids) : ['no protocol data']
      if (missing.length) log(`command argument types without a known layout: ${missing.join(', ')} (a command tree using them is dropped)`)
    } catch (e) { log(`command argument types not added: ${(e as Error).message}`) }
  })
  // drop a tree that still came out wrong instead of letting minecraft-protocol disconnect over it
  const emit = client.emit.bind(client)
  let warned = false
  client.emit = ((event: string, ...args: unknown[]) => {
    const isTree = event === 'declare_commands' || (event === 'packet' && (args[1] as { name?: string } | undefined)?.name === 'declare_commands')
    if (isTree && !commandTreeOk(args[0] as { nodes?: unknown, rootIndex?: unknown })) {
      if (!warned) { warned = true; log('dropped a command tree it could not read (unknown argument types)') }
      return false
    }
    return emit(event, ...args)
  }) as typeof client.emit
}
