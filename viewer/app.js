// golemkit blueprint viewer: the list from /api/blueprints, the 3D view of one blueprint
// (/api/blueprints/:name or /api/generated/:name?knobs) as instanced boxes, one mesh per
// palette entry. Every text from the API goes in through textContent, never as HTML.
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

const $ = (id) => document.getElementById(id)
const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v
    else if (k === 'text') e.textContent = v
    else e.setAttribute(k, v)
  }
  for (const kid of kids) if (kid != null) e.append(kid)
  return e
}
const fmt = (n) => Number(n).toLocaleString('en')

// ------------------------------------------------------------------ state

let index = { entries: [], generated: [] }
let current = null // { kind: 'bp'|'gen', name, knobs, facing }
let model = null // the API answer for the current blueprint

// ------------------------------------------------------------------ scene

const canvas = $('canvas')
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
const scene = new THREE.Scene()
scene.background = new THREE.Color('#1a1f27')
const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 4000)
const controls = new OrbitControls(camera, canvas)
controls.enableDamping = true
scene.add(new THREE.HemisphereLight(0xffffff, 0x4a4a55, 1.6))
const sun = new THREE.DirectionalLight(0xffffff, 1.6)
sun.position.set(0.6, 1, 0.35)
scene.add(sun)
const group = new THREE.Group()
scene.add(group)
let grid = null
let meshes = [] // { mesh, entry, cells: [cellIndex...] sorted by y, ys: [y...] }

const GEOMETRY = {
  full: () => new THREE.BoxGeometry(1, 1, 1),
  slab: () => new THREE.BoxGeometry(1, 0.5, 1),
  thin: () => new THREE.BoxGeometry(1, 0.125, 1),
  post: () => new THREE.BoxGeometry(0.3, 1, 0.3),
  small: () => new THREE.BoxGeometry(0.3, 0.55, 0.3)
}

/** Where a shape sits inside its cell (y offset), from its state. */
function yOffset (entry) {
  const st = entry.state ?? {}
  if (entry.shape === 'slab') return st.type === 'top' ? 0.25 : -0.25
  if (entry.shape === 'thin') return st.half === 'top' ? 0.4375 : -0.4375
  if (entry.shape === 'small') return /hanging/.test(entry.block) || st.hanging === 'true' ? 0.2 : -0.225
  return 0
}

function resize () {
  const r = canvas.parentElement.getBoundingClientRect()
  renderer.setSize(r.width, r.height, false)
  camera.aspect = r.width / Math.max(1, r.height)
  camera.updateProjectionMatrix()
}
window.addEventListener('resize', resize)

function clearScene () {
  for (const { mesh } of meshes) { mesh.geometry.dispose(); mesh.material.dispose(); group.remove(mesh) }
  meshes = []
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid = null }
}

function build (m) {
  clearScene()
  const [w, d, h] = m.size
  const cells = m.cells
  const n = cells.length / 4
  const per = m.palette.map(() => [])
  for (let i = 0; i < n; i++) per[cells[i * 4 + 3]].push(i)
  const tmp = new THREE.Object3D()
  const col = new THREE.Color()
  m.palette.forEach((entry, pi) => {
    const list = per[pi].sort((a, b) => cells[a * 4 + 1] - cells[b * 4 + 1])
    if (!list.length || entry.opacity <= 0) return
    const shape = entry.shape === 'slab' && entry.state?.type === 'double' ? 'full' : entry.shape
    const geo = GEOMETRY[shape]()
    const translucent = entry.opacity < 1
    const mat = new THREE.MeshLambertMaterial({
      color: entry.color,
      transparent: translucent,
      opacity: entry.opacity,
      depthWrite: !translucent,
      emissive: entry.emissive ? new THREE.Color(entry.color).multiplyScalar(0.55) : 0x000000
    })
    const mesh = new THREE.InstancedMesh(geo, mat, list.length)
    if (translucent) mesh.renderOrder = 1
    const off = yOffset({ ...entry, shape })
    const ys = []
    list.forEach((ci, k) => {
      const x = cells[ci * 4]; const y = cells[ci * 4 + 1]; const z = cells[ci * 4 + 2]
      tmp.position.set(x - w / 2 + 0.5, y + 0.5 + off, z - d / 2 + 0.5)
      tmp.updateMatrix()
      mesh.setMatrixAt(k, tmp.matrix)
      // a little brightness noise per block so walls don't read as flat sheets
      const jitter = 0.92 + (((x * 73856093) ^ (y * 19349663) ^ (z * 83492791)) >>> 0) % 1000 / 6250
      mesh.setColorAt(k, col.set(0xffffff).multiplyScalar(jitter))
      ys.push(y)
    })
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
    group.add(mesh)
    meshes.push({ mesh, entry, cells: list, ys })
  })
  grid = new THREE.GridHelper(Math.max(w, d) + 8, Math.max(w, d) + 8, 0x3a4250, 0x2a303a)
  grid.visible = $('wire').checked
  scene.add(grid)
  const layer = $('layer')
  layer.max = String(h - 1)
  layer.value = String(h - 1)
  layer.disabled = h <= 1
  showLayers(h - 1)
}

function showLayers (top) {
  for (const m of meshes) {
    // instances are sorted by y: the first k are at or under the layer
    let k = 0
    while (k < m.ys.length && m.ys[k] <= top) k++
    m.mesh.count = k
    m.mesh.visible = k > 0
  }
  $('layer-label').textContent = model ? `${top + 1} / ${model.size[2]}` : ''
}

function frame (m, keepView) {
  const [w, d, h] = m.size
  const r = Math.max(w, d, h)
  if (!keepView) {
    controls.target.set(0, h / 2.5, 0)
    camera.position.set(r * 1.1, h * 0.6 + r * 0.7, r * 1.4)
  }
  camera.near = 0.1
  camera.far = r * 20 + 100
  camera.updateProjectionMatrix()
  controls.update()
}

function loop () {
  controls.update()
  renderer.render(scene, camera)
  requestAnimationFrame(loop)
}

// ------------------------------------------------------------------ hover

const ray = new THREE.Raycaster()
const pointer = new THREE.Vector2()
let pending = null
canvas.addEventListener('pointermove', (ev) => { pending = ev })
canvas.addEventListener('pointerleave', () => { pending = null; $('tip').hidden = true })
setInterval(() => {
  if (!pending || !model) return
  const ev = pending
  pending = null
  const r = canvas.getBoundingClientRect()
  pointer.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1)
  ray.setFromCamera(pointer, camera)
  const hit = ray.intersectObjects(meshes.map(m => m.mesh), false)[0]
  const tip = $('tip')
  if (!hit || hit.instanceId == null) { tip.hidden = true; return }
  const m = meshes.find(x => x.mesh === hit.object)
  const ci = m.cells[hit.instanceId]
  const c = model.cells
  const st = m.entry.state ? `[${Object.entries(m.entry.state).map(([k, v]) => `${k}=${v}`).join(',')}]` : ''
  tip.textContent = `${m.entry.block}${st}  x ${c[ci * 4]}, y ${c[ci * 4 + 1]}, z ${c[ci * 4 + 2]}`
  tip.style.left = `${ev.clientX - r.left + 14}px`
  tip.style.top = `${ev.clientY - r.top + 14}px`
  tip.hidden = false
}, 60)

// ------------------------------------------------------------------ list and filters

const FILTERS = {
  category: { sel: 'f-category', get: e => e.categories ?? [] },
  size: { sel: 'f-size', get: e => (e.sizeClass ? [e.sizeClass] : []) },
  style: { sel: 'f-style', get: e => (e.style ? [e.style] : []) },
  feas: { sel: 'f-feas', get: e => (e.feasibility ? [e.feasibility] : []) },
  library: { sel: 'f-library', get: e => [e.library] }
}

function fillFilters () {
  for (const f of Object.values(FILTERS)) {
    const sel = $(f.sel)
    const values = [...new Set(index.entries.flatMap(f.get))].sort()
    for (const v of values) sel.append(el('option', { value: v, text: v }))
  }
}

function matches (e, q) {
  for (const f of Object.values(FILTERS)) {
    const v = $(f.sel).value
    if (v && !f.get(e).includes(v)) return false
  }
  if (!q) return true
  const hay = [e.name, e.description, e.author, e.style, e.license, ...(e.tags ?? []), ...Object.keys(e.materials ?? {})].join(' ').toLowerCase()
  return q.split(/\s+/).every(t => hay.includes(t))
}

function renderList () {
  const q = $('q').value.trim().toLowerCase()
  const sort = $('f-sort').value
  const list = $('list')
  list.replaceChildren()
  const entries = index.entries.filter(e => matches(e, q))
  entries.sort((a, b) => sort === 'blocks' ? b.blocks - a.blocks : sort === 'size' ? b.size[0] * b.size[1] - a.size[0] * a.size[1] : a.name.localeCompare(b.name))
  const gens = index.generated.filter(g => !q || [g.name, g.description, ...(g.tags ?? [])].join(' ').toLowerCase().includes(q))
  const filtered = Object.values(FILTERS).some(f => $(f.sel).value)
  if (gens.length && !filtered) {
    list.append(el('li', { class: 'group', text: 'generated designs' }))
    for (const g of gens) {
      const li = el('li', {},
        el('div', { class: 'name', text: g.name }),
        el('div', { class: 'meta' }, el('span', { class: 'badge generated', text: 'generated' }), document.createTextNode(g.description || '')))
      if (current?.kind === 'gen' && current.name === g.name) li.classList.add('active')
      li.addEventListener('click', () => select({ kind: 'gen', name: g.name, knobs: {} }))
      list.append(li)
    }
    list.append(el('li', { class: 'group', text: 'library' }))
  }
  for (const e of entries) {
    const badges = el('div', { class: 'meta' })
    if (e.feasibility) badges.append(el('span', { class: `badge ${e.feasibility}`, text: e.feasibility }))
    if (e.library !== 'shipped') badges.append(el('span', { class: `badge ${e.library}`, text: e.library }))
    badges.append(document.createTextNode(`${e.size.join('x')}, ${fmt(e.blocks)} blocks, ${e.sizeClass}${e.style ? `, ${e.style}` : ''}${e.categories?.length ? `, ${e.categories.join('/')}` : ''}`))
    const by = [e.author, e.license].filter(Boolean).join(', ')
    const li = el('li', { title: e.description }, el('div', { class: 'name', text: e.name }), badges, by ? el('div', { class: 'meta', text: by }) : null)
    if (current?.kind === 'bp' && current.name === e.name) li.classList.add('active')
    li.addEventListener('click', () => select({ kind: 'bp', name: e.name }))
    list.append(li)
  }
  $('count').textContent = `${entries.length} of ${index.entries.length}${index.generated.length ? ` + ${index.generated.length} generated` : ''}`
}

// ------------------------------------------------------------------ selection

function hashFor (sel) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(sel.knobs ?? {})) p.set(k, String(v))
  if (sel.facing) p.set('facing', sel.facing)
  const qs = p.toString()
  return `#${sel.kind}/${encodeURIComponent(sel.name)}${qs ? `?${qs}` : ''}`
}

function fromHash () {
  const m = /^#(bp|gen)\/([a-z0-9_]+)(?:\?(.*))?$/.exec(location.hash)
  if (!m) return null
  const p = new URLSearchParams(m[3] ?? '')
  const facing = p.get('facing') || undefined
  p.delete('facing')
  return { kind: m[1], name: m[2], knobs: Object.fromEntries(p), facing }
}

async function select (sel, keepView = false) {
  const sameShape = current && current.kind === sel.kind && current.name === sel.name
  current = sel
  if (location.hash !== hashFor(sel)) history.replaceState(null, '', hashFor(sel))
  renderList()
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(sel.knobs ?? {})) p.set(k, String(v))
  if (sel.facing) p.set('facing', sel.facing)
  const url = `/api/${sel.kind === 'gen' ? 'generated' : 'blueprints'}/${encodeURIComponent(sel.name)}?${p}`
  $('busy').hidden = false
  try {
    const res = await fetch(url)
    const body = await res.json()
    if (!res.ok) throw new Error(body.error || res.statusText)
    if (current !== sel) return // a newer selection won
    model = body
    build(body)
    frame(body, keepView && sameShape)
    showInfo(body, sel)
  } catch (e) {
    $('details').replaceChildren(el('p', { class: 'error', text: `could not load ${sel.name}: ${e.message}` }))
  } finally {
    if (current === sel) $('busy').hidden = true
  }
}

function linkOrText (value) {
  if (typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/.test(value)) {
    return el('a', { href: value, target: '_blank', rel: 'noopener noreferrer', text: value.replace(/^https:\/\//, '') })
  }
  return document.createTextNode(value == null ? '' : String(value))
}

function showInfo (m, sel) {
  const e = m.entry ?? {}
  const meta = m.meta ?? {}
  const dl = el('dl')
  const row = (k, v) => { if (v !== undefined && v !== null && v !== '') dl.append(el('dt', { text: k }), el('dd', {}, v instanceof Node ? v : linkOrText(v))) }
  row('size', `${m.size[0]} wide, ${m.size[1]} deep, ${m.size[2]} high`)
  row('blocks', fmt(m.blocks))
  row('library', e.library)
  row('category', (e.categories ?? []).join(', '))
  row('size class', e.sizeClass)
  row('style', e.style)
  row('feasibility', e.feasibility ? `${e.feasibility}${e.uncraftable ? ` (${e.uncraftable} special)` : ''}` : undefined)
  row('author', e.author)
  row('license', e.license)
  row('source', e.link ?? e.source)
  if (typeof meta.url === 'string') row('file', meta.url)
  row('tags', (e.tags ?? []).join(', '))
  row('entrance', `${m.facing}${m.facing !== m.originalFacing ? ` (drawn ${m.originalFacing})` : ''}`)
  row('notes', e.notes)
  $('details').replaceChildren(el('h2', { text: m.name }), el('p', { text: e.description ?? m.description }), dl)
  $('bp-name').textContent = m.name
  $('bp-size').textContent = `${m.size.join(' x ')}, ${fmt(m.blocks)} blocks`
  $('facing').disabled = false
  $('facing').value = m.facing
  $('reset').disabled = false
  // materials
  const mats = $('materials')
  mats.replaceChildren()
  const look = new Map(m.palette.map(p => [p.block, p]))
  for (const [block, n] of Object.entries(m.materials)) {
    const p = look.get(block)
    const sw = el('span', { class: 'sw' })
    sw.style.background = p?.color ?? '#888'
    if (p && p.opacity < 1) sw.style.opacity = String(Math.max(0.35, p.opacity))
    mats.append(el('li', {}, sw, el('span', { text: block }), el('span', { class: 'n', text: fmt(n) })))
  }
  $('mat-total').textContent = `${Object.keys(m.materials).length} kinds`
  // knobs
  const g = sel.kind === 'gen' ? index.generated.find(x => x.name === sel.name) : null
  const knobs = g ? Object.entries(g.knobs ?? {}) : []
  $('knobs').hidden = !g
  const form = $('knob-form')
  form.replaceChildren()
  if (g && !knobs.length) form.append(el('p', { class: 'muted', text: 'This design has no knobs.' }))
  for (const [k, knob] of knobs) {
    const value = m.knobs?.[k] ?? knob.default
    let input
    if (knob.values) {
      input = el('select', { name: k })
      for (const v of knob.values) input.append(el('option', { value: String(v), text: String(v) }))
      input.value = String(value)
    } else if (typeof knob.default === 'number') {
      input = el('input', { name: k, type: 'number', value: String(value), step: Number.isInteger(knob.default) && Number.isInteger(knob.min ?? 0) ? '1' : '0.05' })
      if (knob.min !== undefined) input.min = String(knob.min)
      if (knob.max !== undefined) input.max = String(knob.max)
    } else if (typeof knob.default === 'boolean') {
      input = el('input', { name: k, type: 'checkbox' })
      input.checked = value === true || value === 'true'
    } else {
      input = el('input', { name: k, type: 'text', value: String(value) })
    }
    const range = knob.min !== undefined || knob.max !== undefined ? ` (${knob.min ?? ''} to ${knob.max ?? ''})` : ''
    form.append(el('label', {}, el('span', { text: k }), input, el('small', { text: `${knob.description}${range}` })))
  }
  if (knobs.length) {
    form.append(el('button', { type: 'submit', text: 'generate' }))
    form.onsubmit = (ev) => {
      ev.preventDefault()
      const values = {}
      for (const [k, knob] of knobs) {
        const input = form.elements[k]
        values[k] = typeof knob.default === 'boolean' && !knob.values ? String(input.checked) : input.value
      }
      select({ ...sel, knobs: values })
    }
  }
}

// ------------------------------------------------------------------ wiring

$('q').addEventListener('input', renderList)
for (const f of Object.values(FILTERS)) $(f.sel).addEventListener('change', renderList)
$('f-sort').addEventListener('change', renderList)
$('layer').addEventListener('input', (ev) => showLayers(Number(ev.target.value)))
$('facing').addEventListener('change', (ev) => current && select({ ...current, facing: ev.target.value }, true))
$('wire').addEventListener('change', (ev) => { if (grid) grid.visible = ev.target.checked })
$('reset').addEventListener('click', () => model && frame(model, false))
window.addEventListener('hashchange', () => {
  const sel = fromHash()
  if (sel && (!current || hashFor(sel) !== hashFor(current))) select(sel)
})

async function start () {
  resize()
  loop()
  try {
    const res = await fetch('/api/blueprints')
    if (!res.ok) throw new Error(res.statusText)
    index = await res.json()
  } catch (e) {
    const p = $('load-error')
    p.textContent = `could not load the library: ${e.message}`
    p.hidden = false
    return
  }
  fillFilters()
  renderList()
  const sel = fromHash()
  if (sel) select(sel)
}
start()
