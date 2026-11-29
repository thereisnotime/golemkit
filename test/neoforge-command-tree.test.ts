// NeoForge's command argument types in declare_commands: minecraft-protocol read them out of step
// and disconnected with "impossible command tree". Round-trips a tree with neoforge:enum and
// neoforge:modid through a protocol with and without the registry's types.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { addArgumentTypes, commandTreeOk, parserDef } from '../src/adapters/minecraft-java/platforms/neoforge/commandTree.ts'

const require = createRequire(import.meta.url)
const { ProtoDef } = require('protodef')
const nbt = require('prismarine-nbt')
const minecraftTypes = require('minecraft-protocol/src/datatypes/minecraft')

const REGISTRY: Record<number, string> = { 20: 'minecraft:nbt_compound_tag', 53: 'minecraft:uuid', 54: 'minecraft:test_argument', 55: 'minecraft:test_class', 56: 'neoforge:enum', 57: 'neoforge:modid' }

function protocol (patched: boolean) {
  const def = structuredClone(require('minecraft-data')('1.21.1').protocol)
  const missing = patched ? addArgumentTypes(def, REGISTRY) : []
  const p = new ProtoDef(false)
  p.addTypes(minecraftTypes)
  nbt.addTypesToInterpreter('big', p)
  p.addProtocol(def, ['play', 'toClient'])
  return { p, missing }
}

const flags = (type: number, cmd = 0) => ({ unused: 0, has_custom_suggestions: 0, has_redirect_node: 0, has_command: cmd, command_node_type: type })
// root -> config -> showfile -> <mod: neoforge:modid> -> <type: neoforge:enum> ; root -> msg -> <targets> -> <message>
const TREE = {
  nodes: [
    { flags: flags(0), children: [1, 5] },
    { flags: flags(1), children: [2], extraNodeData: { name: 'config' } },
    { flags: flags(1), children: [3], extraNodeData: { name: 'showfile' } },
    { flags: flags(2), children: [4], extraNodeData: { name: 'mod', parser: 'neoforge:modid' } },
    { flags: flags(2, 1), children: [], extraNodeData: { name: 'type', parser: 'neoforge:enum', properties: { enumClass: 'net.neoforged.fml.config.ModConfig$Type' } } },
    { flags: flags(1), children: [6], extraNodeData: { name: 'msg' } },
    { flags: flags(2), children: [7], extraNodeData: { name: 'targets', parser: 'minecraft:entity', properties: 0 } },
    { flags: flags(2, 1), children: [], extraNodeData: { name: 'message', parser: 'minecraft:message' } }
  ],
  rootIndex: 0
}

test('the registry adds NeoForge argument types with their layout', () => {
  const { p, missing } = protocol(true)
  assert.deepEqual(missing, [])
  const buf = p.createPacketBuffer('packet_declare_commands', TREE)
  const back = p.parsePacketBuffer('packet_declare_commands', buf).data
  assert.equal(back.nodes.length, 8)
  assert.equal(back.nodes[4].extraNodeData.parser, 'neoforge:enum')
  assert.equal(back.nodes[4].extraNodeData.properties.enumClass, 'net.neoforged.fml.config.ModConfig$Type')
  assert.equal(back.nodes[7].extraNodeData.parser, 'minecraft:message')
  assert.ok(commandTreeOk(back))
})

test('without them the tree is read out of step, and the guard catches it', () => {
  const buf = protocol(true).p.createPacketBuffer('packet_declare_commands', TREE)
  let back: { nodes?: unknown, rootIndex?: unknown } | null = null
  try { back = protocol(false).p.parsePacketBuffer('packet_declare_commands', buf).data } catch { back = null }
  // either it fails to parse (the tolerant parser drops it) or it parses into nonsense
  if (back) assert.equal(commandTreeOk(back), false)
})

test('an argument type with no known layout, or an id taken by another name, is reported', () => {
  const def = structuredClone(require('minecraft-data')('1.21.1').protocol)
  const missing = addArgumentTypes(def, { 3: 'brigadier:integer', 58: 'somemod:colour', 2: 'othermod:thing' })
  assert.deepEqual(missing.sort(), ['othermod:thing', 'somemod:colour'])
  assert.equal(parserDef(def.types.command_node)!.mappings['58'], undefined)
})

test('commandTreeOk refuses dangling indexes and numeric parsers', () => {
  assert.equal(commandTreeOk({ nodes: [{ children: [] }], rootIndex: 0 }), true)
  assert.equal(commandTreeOk({ nodes: [{ children: [3] }], rootIndex: 0 }), false)
  assert.equal(commandTreeOk({ nodes: [{ children: [] }], rootIndex: 71 }), false)
  assert.equal(commandTreeOk({ nodes: [{ children: [], extraNodeData: { parser: 56 } }], rootIndex: 0 }), false)
})
