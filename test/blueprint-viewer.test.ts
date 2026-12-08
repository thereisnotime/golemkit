// The blueprint viewer (src/skills/blueprint-viewer.ts): the API handlers, path safety, generated
// designs with knobs, and the colour table covering every block the library uses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { viewerHandler, registerViewerDesigns, blockLook, parseKnobs, viewerUrls, STATIC_FILES, ICE_PALACE_INFO } from '../src/skills/blueprint-viewer.ts'
import { loadLibrary, libraryDirs, registerGenerated, unregisterGenerated } from '../src/skills/blueprint-library.ts'
import { parseBlueprint, resolveRoles } from '../src/skills/blueprint.ts'

await registerViewerDesigns()
const handle = viewerHandler()
const get = (url: string) => {
  const r = handle('GET', url)
  return { ...r, json: r.type.startsWith('application/json') ? JSON.parse(String(r.body)) : null }
}

test('index: every library entry with metadata, no file paths, plus the generated designs', () => {
  const r = get('/api/blueprints')
  assert.equal(r.status, 200)
  const { entries, generated } = r.json
  const box = entries.find((e: { name: string }) => e.name === 'box_house')
  assert.ok(box, 'a community blueprint')
  assert.equal(box.license, 'CC0-1.0')
  assert.ok(box.author && box.feasibility && box.sizeClass && box.categories.length)
  assert.match(box.link, /^https:\/\//)
  assert.ok(entries.some((e: { name: string }) => e.name === 'fortress'), 'a shipped one')
  assert.ok(!String(r.body).includes(process.cwd()), 'no absolute paths')
  assert.ok(entries.every((e: Record<string, unknown>) => !('file' in e)))
  const palace = generated.find((g: { name: string }) => g.name === 'ice_palace')
  assert.ok(palace && palace.knobs.scale, 'the ice palace with its knobs')
  const colosseum = generated.find((g: { name: string }) => g.name === 'colosseum')
  assert.ok(colosseum && colosseum.knobs.scale && colosseum.knobs.ruined, 'the colosseum with its knobs')
  const cathedral = generated.find((g: { name: string }) => g.name === 'brasilia_cathedral')
  assert.ok(cathedral && cathedral.knobs.scale && cathedral.knobs.glass && cathedral.knobs.bell_tower, 'the cathedral with its knobs')
  const cologne = generated.find((g: { name: string }) => g.name === 'cologne_cathedral')
  assert.ok(cologne && cologne.knobs.scale && cologne.knobs.spires && cologne.knobs.buttresses, 'Cologne Cathedral with its knobs')
  const coaster = generated.find((g: { name: string }) => g.name === 'rollercoaster')
  assert.ok(coaster && coaster.knobs.height && coaster.knobs.helix && coaster.knobs.theme, 'the rollercoaster with its knobs')
})

test('a known blueprint: cells after role resolution, palette with colours, size and meta', () => {
  const r = get('/api/blueprints/box_house')
  assert.equal(r.status, 200)
  const m = r.json
  assert.deepEqual(m.size, [5, 6, 6])
  assert.equal(m.cells.length % 4, 0)
  assert.equal(m.blocks, m.cells.length / 4)
  for (let i = 0; i < m.cells.length; i += 4) {
    const [x, y, z, p] = m.cells.slice(i, i + 4)
    assert.ok(x < 5 && z < 6 && y < 6 && p < m.palette.length)
  }
  assert.ok(m.palette.every((p: { block: string, color: string }) => !p.block.startsWith('block:') && /^#[0-9a-f]{6}$/.test(p.color)))
  assert.equal(m.entry.name, 'box_house')
  assert.ok(Object.keys(m.materials).length)
  // a shipped blueprint with roles: the role resolves to its default item
  const hut = get('/api/blueprints/hut').json
  assert.ok(hut.palette.some((p: { block: string }) => p.block === 'oak_planks'))
})

test('facing turns the blueprint', () => {
  const south = get('/api/blueprints/box_house').json
  const east = get('/api/blueprints/box_house?facing=east')
  assert.equal(east.status, 200)
  if (south.facing !== 'east') assert.deepEqual(east.json.size, [south.size[1], south.size[0], south.size[2]])
  assert.equal(east.json.facing, 'east')
  assert.equal(get('/api/blueprints/box_house?facing=up').status, 400)
})

test('generated design with knobs: made on the fly, clamped, cached', () => {
  const small = get('/api/generated/ice_palace?scale=0.35')
  assert.equal(small.status, 200)
  assert.equal(small.json.knobs.scale, 0.35)
  assert.ok(small.json.size[0] < 61 && small.json.blocks > 1000)
  assert.ok(small.json.palette.some((p: { block: string, opacity: number }) => p.block === 'light_blue_stained_glass' && p.opacity < 1))
  const clamped = get('/api/generated/ice_palace?scale=0.01')
  assert.equal(clamped.json.knobs.scale, ICE_PALACE_INFO.knobs!.scale!.min)
  assert.equal(get('/api/generated/ice_palace?scale=big').status, 400)
  assert.equal(get('/api/generated/ice_palace?useIce=maybe').status, 400)

  let seen: Record<string, unknown> = {}
  registerGenerated('test_viewer_gen', (agent, knobs) => {
    seen = { knobs, settings: agent.settings.tv }
    return parseBlueprint({ name: 'test_viewer_gen', description: 'a pillar', roles: { s: { default: 'stone' } }, palette: { '#': 's' }, layers: Array.from({ length: Number(knobs.height) }, () => ['#']) })
  }, { settings: 'tv', knobs: { height: { description: 'height', default: 2, min: 1, max: 5 }, stone: { description: 'block', default: 'stone', values: ['stone', 'cobblestone'] } } })
  try {
    const r = get('/api/generated/test_viewer_gen?height=9&stone=cobblestone&other=x')
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.size, [1, 1, 5], 'height clamped to the max')
    assert.deepEqual(seen, { knobs: { height: 5, stone: 'cobblestone' }, settings: { height: 5, stone: 'cobblestone' } })
    assert.equal(get('/api/generated/test_viewer_gen?stone=dirt').status, 400, 'a value outside the list')
  } finally { unregisterGenerated('test_viewer_gen') }
})

test('404s and refusals: unknown names, traversal, files outside the viewer, writes', () => {
  assert.equal(get('/api/blueprints/no_such_thing').status, 404)
  assert.equal(get('/api/generated/no_such_thing').status, 404)
  for (const url of [
    '/api/blueprints/..%2F..%2F.env', '/api/blueprints/%2e%2e', '/../.env', '/.env', '/viewer/../package.json',
    '/%2e%2e/%2e%2e/etc/passwd', '/api/blueprints/../../data', '/data/bots/x/status.json', '/src/cli.ts',
    '/blueprints/library/box_house.yaml', '/app.js/../../.env', '/api/blueprints/Box_House', '/api/blueprints/a%00b', '/api', '/api/blueprints/x/y'
  ]) {
    const r = handle('GET', url)
    assert.equal(r.status, 404, url)
    assert.ok(!String(r.body).includes('MC_'), url)
  }
  assert.equal(handle('POST', '/api/blueprints').status, 405)
  assert.equal(handle('DELETE', '/api/blueprints/box_house').status, 405)
  assert.throws(() => viewerHandler({ bot: '../etc' }), /bad bot name/)
})

test('the viewer files are a fixed list and are served', () => {
  for (const path of Object.keys(STATIC_FILES)) {
    const r = handle('GET', path)
    assert.equal(r.status, 200, path)
    assert.ok(String(r.body).length > 100)
  }
  assert.match(String(handle('GET', '/').body), /importmap/)
  assert.match(String(handle('GET', '/').body), /three@0\.\d+\.\d+/, 'three.js version pinned')
})

test('a bot\'s learned library is listed when asked for', () => {
  const botsDir = mkdtempSync(join(tmpdir(), 'viewer-'))
  mkdirSync(join(botsDir, 'Pax', 'blueprints'), { recursive: true })
  writeFileSync(join(botsDir, 'Pax', 'blueprints', 'pax_kiosk.yaml'), 'name: pax_kiosk\ndescription: a kiosk\nroles:\n  s: { default: stone }\npalette: { "#": s }\nlayers:\n  - ["##"]\n')
  const h = viewerHandler({ bot: 'Pax', botsDir })
  const idx = JSON.parse(String(h('GET', '/api/blueprints').body))
  const e = idx.entries.find((x: { name: string }) => x.name === 'pax_kiosk')
  assert.equal(e?.library, 'learned')
  assert.equal(JSON.parse(String(h('GET', '/api/blueprints/pax_kiosk').body)).blocks, 2)
  assert.equal(get('/api/blueprints/pax_kiosk').status, 404, 'not without --bot')
})

test('knob parsing and URLs', () => {
  const knobs = { n: { description: '', default: 3, min: 1, max: 4 }, on: { description: '', default: true }, s: { description: '', default: 'a', values: ['a', 'b'] } }
  assert.deepEqual(parseKnobs(knobs, new URLSearchParams('n=10&on=off&s=b')).values, { n: 4, on: false, s: 'b' })
  assert.deepEqual(parseKnobs(knobs, new URLSearchParams('')).values, {})
  assert.deepEqual(viewerUrls('127.0.0.1', 8787), ['http://127.0.0.1:8787/'])
  assert.equal(viewerUrls('0.0.0.0', 8787)[0], 'http://127.0.0.1:8787/')
})

test('colour table: every block in the library and the ice palace has a real colour', () => {
  const lib = loadLibrary(libraryDirs())
  const blocks = new Set<string>()
  for (const bp of lib.blueprints.values()) {
    const roles = resolveRoles(bp, {})
    for (const k of Object.keys(bp.roles)) blocks.add(k.startsWith('block:') ? k.slice(6) : roles[k]!.item)
  }
  const palace = get('/api/generated/ice_palace?scale=0.35').json
  for (const p of palace.palette) blocks.add(p.block)
  const unknown = [...blocks].filter(b => !blockLook(b).known)
  assert.deepEqual(unknown, [], 'blocks without a colour rule')
  // spot checks
  assert.equal(blockLook('stone').color, '#7d7d7d')
  assert.ok(blockLook('glass').opacity < 0.5 && blockLook('ice').opacity < 1 && blockLook('packed_ice').opacity === 1)
  assert.ok(blockLook('white_stained_glass_pane').opacity < 1)
  assert.equal(blockLook('snow_block').color, '#f4fbfb')
  assert.equal(blockLook('spruce_stairs').color, blockLook('spruce_planks').color)
  assert.equal(blockLook('stone_brick_slab').shape, 'slab')
  assert.equal(blockLook('oak_fence').shape, 'post')
  assert.ok(blockLook('sea_lantern').emissive && blockLook('torch').emissive)
  assert.equal(blockLook('minecraft:polished_andesite_stairs[facing=north]').color, blockLook('andesite').color)
  assert.equal(blockLook('create:shaft').known, false)
})
