// zotlet frontend. Plain ES module, no build step.

const $ = (id) => document.getElementById(id)
const TOKEN = document.querySelector('meta[name="zotlet-token"]').content
const PAGE_SESSION = document.querySelector('meta[name="zotlet-session"]')?.content || ''
const store = {
  get(key) { try { return localStorage.getItem(key) } catch { return null } },
  set(key, value) { try { localStorage.setItem(key, value) } catch { /* private mode */ } },
  remove(key) { try { localStorage.removeItem(key) } catch { /* private mode */ } },
}

// ---------- state ----------

const state = {
  items: [],
  projects: [],
  styles: [],
  added: {}, // itemId -> ISO time it was imported (older references have none)
  attachments: [], // PDFs: { id, itemId, mode, filename, path, primary, added, exists }
  paths: {},
  project: store.get('zotlet-project') || '',
  query: '',
  sort: readSort(),
  selected: new Set(),
  anchor: null, // start of a shift-range
  cursor: null, // row moved by the arrow keys
  visible: [],
  version: '', // shown in the About dialog and compared with /api/ping on a stale page
}

// ---------- api ----------

async function api(path, body) {
  const init = body === undefined
    ? { headers: { 'X-Zotlet-Token': TOKEN } }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zotlet-Token': TOKEN }, body: JSON.stringify(body) }
  let res
  try { res = await fetch(`/api/${path}`, init) } catch { throw new Error('Cannot reach zotlet. Is the server still running?') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = data.error || `Request failed (${res.status})`
    if (res.status === 403 && /out of date/i.test(message)) showStaleBanner()
    throw new Error(message)
  }
  return data
}

async function refresh() {
  const data = await api('state')
  state.items = data.items
  state.projects = data.projects
  state.added = data.added || {}
  state.attachments = data.attachments || []
  state.paths = data.paths
  state.styles = data.styles
  state.version = data.version || ''
  if (!state.project && data.activeTopic && state.projects.some((p) => p.id === data.activeTopic)) {
    state.project = data.activeTopic
    store.set('zotlet-project', state.project)
  }
  if (state.project && !state.projects.some((p) => p.id === state.project)) setProject('')
  else if (!state.topicSynced) { state.topicSynced = true; api('projects/select', { id: state.project || '' }).catch(() => {}) }
  render()
}

// ---------- helpers ----------

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') node.className = v
    else if (k === 'dataset') Object.assign(node.dataset, v)
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (k in node && typeof v !== 'string') node[k] = v
    else node.setAttribute(k, v === true ? '' : v)
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false))
  return node
}
const icon = (paths) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('class', 'i'); svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = paths
  return svg
}
const ICONS = {
  folder: '<path d="M2 4.5V12.5h12V6H8L6.5 4.5z"/>',
  book: '<path d="M3 2.5h7.5L13 5v8.5H3z"/><path d="M5.5 7h5M5.5 9.5h5"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>',
  pdf: '<path d="M4 1.5h5.2L13 5.2V14.5H4z"/><path d="M9.2 1.5V5.2H13"/><path d="M6 9h4M6 11.5h3"/>',
}

const plain = (s) => String(s ?? '').replace(/<[^>]+>/g, '')
const yearOf = (i) => i.issued?.['date-parts']?.[0]?.[0] ?? ''
// Chinese names are written whole (张三), and several authors end in 等.
const HAN = /^[\u3400-\u9fff]+$/
const nameOf = (n) => n.literal || (HAN.test(n.family || '') && HAN.test(n.given || '') ? n.family + n.given : [n['non-dropping-particle'], n.family].filter(Boolean).join(' '))
function authorsShort(item) {
  const a = item.author || item.editor || []
  if (!a.length) return ''
  const han = /[\u3400-\u9fff]/.test(nameOf(a[0]))
  if (a.length === 1) return nameOf(a[0])
  if (a.length === 2) return `${nameOf(a[0])}${han ? '、' : ' & '}${nameOf(a[1])}`
  return `${nameOf(a[0])}${han ? ' 等' : ' et al.'}`
}
const authorsFull = (item) => (item.author || item.editor || []).map((n) => n.literal || (HAN.test(n.family || '') && HAN.test(n.given || '') ? nameOf(n) : [n.given, nameOf(n)].filter(Boolean).join(' '))).join(', ')
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const filesOf = (id) => state.attachments.filter((a) => a.itemId === id)
const primaryOf = (id) => filesOf(id).find((a) => a.primary) || filesOf(id)[0] || null
const isPdfFile = (f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf'

// Restricted rich-text: only <i>, <b>, <sub>, <sup> survive, everything else is text.
function richTitle(value) {
  const frag = document.createDocumentFragment()
  const re = /<(\/?)(i|b|sub|sup)>/gi
  const stack = [frag]
  let last = 0, m
  const text = String(value ?? '')
  while ((m = re.exec(text))) {
    stack.at(-1).append(text.slice(last, m.index))
    if (m[1]) { if (stack.length > 1) stack.pop() } else { const n = document.createElement(m[2].toLowerCase()); stack.at(-1).append(n); stack.push(n) }
    last = re.lastIndex
  }
  stack.at(-1).append(text.slice(last))
  return frag
}

let toastTimer
function toast(message, kind = '') {
  const t = $('toast')
  t.textContent = message
  t.className = `toast ${kind}`
  t.hidden = false
  // As a popover the toast sits in the top layer, above any open modal dialog.
  if (t.showPopover) { try { t.hidePopover() } catch {} t.showPopover() }
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { t.hidden = true; try { t.hidePopover?.() } catch {} }, kind === 'error' ? 5000 : 2600)
}
const fail = (error) => {
  if (stale && /out of date/i.test(error.message || '')) return
  toast(error.message || String(error), 'error')
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const a = el('a', { href: url, download: name })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

// ---------- view ----------

const currentProject = () => state.projects.find((p) => p.id === state.project) || null
const topicParent = (p) => p.parent || ''

/** Topics in the order they are drawn: each parent, then its children. */
function orderedTopics(parent = '', depth = 0, out = []) {
  for (const p of state.projects) if (topicParent(p) === parent) { out.push({ topic: p, depth }); orderedTopics(p.id, depth + 1, out) }
  return out
}

function subtreeIds(id) {
  const ids = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const p of state.projects) if (p.parent && ids.has(p.parent) && !ids.has(p.id)) { ids.add(p.id); grew = true }
  }
  return ids
}

/** References filed in this topic or any topic under it. */
function rollupIds(id) {
  const nodes = subtreeIds(id)
  const ids = new Set()
  for (const p of state.projects) if (nodes.has(p.id)) for (const itemId of p.itemIds) ids.add(itemId)
  return ids
}

function topicNames(itemId) {
  return orderedTopics().filter(({ topic }) => topic.itemIds.includes(itemId)).map(({ topic }) => topic.name)
}

/** Chips under the title. Two names stay visible; the rest collapse to +N, and the full list is the tooltip. */
function topicTagChips(names) {
  if (!names.length) return null
  const shown = names.slice(0, 2)
  const chips = shown.map((name) => el('span', { class: 'topic-chip', title: name }, name))
  if (names.length > shown.length) chips.push(el('span', { class: 'topic-chip more', title: names.join(', ') }, `+${names.length - shown.length}`))
  return el('span', { class: 'topic-tags', title: names.join(', ') }, ...chips)
}

/** References that belong to this topic (or a sub-topic) and to nothing outside it. */
function exclusiveIds(id) {
  const nodes = subtreeIds(id)
  const inside = new Set(), outside = new Set()
  for (const p of state.projects) {
    const bucket = nodes.has(p.id) ? inside : outside
    for (const itemId of p.itemIds) bucket.add(itemId)
  }
  for (const itemId of outside) inside.delete(itemId)
  return [...inside]
}

function setProject(id) {
  state.project = id || ''
  store.set('zotlet-project', state.project)
  state.selected.clear()
  state.anchor = null
  api('projects/select', { id: state.project }).catch(() => {})
}

function haystack(item) {
  return [item.id, plain(item.title), item['container-title'], item['container-title-short'], yearOf(item), item.DOI, item.PMID,
    ...topicNames(item.id),
    ...(item.author || []).map((n) => `${n.given || ''} ${nameOf(n)}`), ...(item.editor || []).map(nameOf)].join(' ').toLowerCase()
}

function computeVisible() {
  const project = currentProject()
  let items = state.items
  if (project) {
    const ids = rollupIds(project.id)
    items = items.filter((i) => ids.has(i.id))
  }
  const words = state.query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length) items = items.filter((i) => { const h = haystack(i); return words.every((w) => h.includes(w)) })
  // Library order is import order, so "newest first" and the Added column work for old references too.
  const order = new Map(state.items.map((i, n) => [i.id, n]))
  const { key, dir } = state.sort
  const value = {
    title: (i) => plain(i.title).toLowerCase(),
    author: (i) => authorsShort(i).toLowerCase(),
    year: (i) => Number(yearOf(i)) || 0,
    journal: (i) => plain(i['container-title'] || i.publisher || '').toLowerCase(),
  }[key]
  return [...items].sort((a, b) => {
    if (key === 'added') return dir * (order.get(a.id) - order.get(b.id))
    if (value) {
      const x = value(a), y = value(b)
      // Empty values always sink to the bottom.
      if (x === '' || x === 0) { if (y !== '' && y !== 0) return 1 } else if (y === '' || y === 0) return -1
      else if (x < y) return -dir
      else if (x > y) return dir
    }
    return order.get(b.id) - order.get(a.id) // newest first
  })
}

function render() {
  state.visible = computeVisible()
  const visibleIds = new Set(state.visible.map((i) => i.id))
  for (const id of state.selected) if (!visibleIds.has(id)) state.selected.delete(id)
  renderSidebar()
  renderRows()
  renderChrome()
}

function renderSidebar() {
  const allBtn = document.querySelector('.nav-item[data-project=""]')
  allBtn.classList.toggle('active', !state.project)
  $('count-all').textContent = state.items.length
  const list = $('project-list')
  list.replaceChildren(...orderedTopics().map(({ topic: p, depth }) => {
    const count = rollupIds(p.id).size
    const kids = state.projects.some((c) => c.parent === p.id)
    return el('button', {
      class: `nav-item${p.id === state.project ? ' active' : ''}`, draggable: 'true',
      dataset: { project: p.id, depth: String(depth) },
      title: kids ? `${p.name} · ${plural(count, 'reference')}, including sub-topics` : p.name,
    }, depth ? el('span', { class: 'nav-indent', style: `width:${depth * 12}px` }) : null,
    icon(ICONS.folder), el('span', { class: 'nav-name' }, p.name), el('span', { class: 'count' }, String(count)))
  }))
  $('projects-empty').hidden = state.projects.length > 0
  const has = !!currentProject()
  $('project-new').title = has ? `New sub-topic of “${currentProject().name}”` : 'New topic'
  $('project-rename').disabled = !has
  $('project-delete').disabled = !has
  $('project-rename').title = has ? `Rename “${currentProject().name}”` : 'Select a topic first'
  $('project-delete').title = has ? `Delete “${currentProject().name}”` : 'Select a topic first'
}

function renderRows() {
  const rows = state.visible.map((item) => {
    const selected = state.selected.has(item.id)
    const titleText = el('span', { class: 'title-text' })
    titleText.append(richTitle(item.title || '(untitled)'))
    const pdfs = filesOf(item.id)
    const names = topicNames(item.id)
    const title = el('span', { class: 'cell title', title: plain(item.title) },
      el('span', { class: 'title-line' }, pdfs.length ? pdfMark(pdfs.length) : null, titleText),
      topicTagChips(names))
    const journal = el('span', { class: 'cell journal', title: item['container-title'] || '' })
    journal.append(richTitle(item['container-title'] || item.publisher || ''))
    const dataset = { id: item.id }
    if (pdfs.length) dataset.hasPdf = '1'
    return el('div', { class: `row${selected ? ' selected' : ''}${names.length ? ' has-topics' : ''}`, role: 'row', dataset, draggable: 'true', 'aria-selected': String(selected) },
      el('span', { class: 'cell check' }, el('input', { type: 'checkbox', checked: selected, tabIndex: -1, 'aria-label': 'Select' })),
      title,
      el('span', { class: 'cell authors', title: authorsFull(item) }, authorsShort(item)),
      el('span', { class: 'cell year num' }, String(yearOf(item))),
      journal,
      addedCell(item))
  })
  $('rows').replaceChildren(...rows)
  $('rows').hidden = !rows.length
  document.querySelector('.row.head').hidden = !rows.length
  renderEmpty()
  syncColResizers()
}

function renderEmpty() {
  const empty = $('empty')
  if (state.visible.length) { empty.hidden = true; return }
  const project = currentProject()
  let iconPaths = ICONS.book, title, text, action
  if (state.query) {
    iconPaths = ICONS.search
    title = 'No matches'
    text = `Nothing in ${project ? `“${project.name}”` : 'your library'} matches “${state.query}”.`
    action = el('button', { class: 'btn', onclick: clearSearch }, 'Clear search')
  } else if (project) {
    iconPaths = ICONS.folder
    title = 'This topic is empty'
    text = 'Import references while this topic is open, or add some from the library — drag them onto the topic, or use “Add to topic”. References in its sub-topics are shown here too.'
    action = el('button', { class: 'btn primary', onclick: () => openRefDialog() }, 'Add references')
  } else {
    title = 'Your library is empty'
    text = 'Paste DOIs or PMIDs to import references, or enter one by hand.'
    action = el('button', { class: 'btn primary', onclick: () => openRefDialog() }, 'Add references')
  }
  const svg = icon(iconPaths); svg.classList.add('empty-icon')
  empty.replaceChildren(svg, el('strong', {}, title), el('p', {}, text), action)
  empty.hidden = false
}

function renderChrome() {
  const project = currentProject()
  $('view-title').textContent = project ? project.name : 'All references'
  const total = project ? rollupIds(project.id).size : state.items.length
  $('view-count').textContent = state.query ? `${state.visible.length} of ${total}` : String(total)
  const n = state.selected.size
  $('selection-actions').hidden = n === 0
  $('list-hint').hidden = n > 0 || state.visible.length === 0
  $('selection-count').textContent = `${n} selected`
  $('btn-remove-from').hidden = !project
  // The search box says where it searches.
  $('search').placeholder = project ? `Search in “${project.name}”…` : 'Search all references…'
  for (const btn of document.querySelectorAll('.cell.sort')) {
    const active = btn.dataset.sort === state.sort.key
    btn.classList.toggle('active', active)
    btn.querySelector('.arrow').textContent = active ? (state.sort.dir > 0 ? '▲' : '▼') : ''
    btn.setAttribute('aria-sort', active ? (state.sort.dir > 0 ? 'ascending' : 'descending') : 'none')
  }
  const all = $('check-all')
  all.checked = n > 0 && n === state.visible.length
  all.indeterminate = n > 0 && n < state.visible.length
  all.disabled = state.visible.length === 0
  $('btn-export').disabled = state.visible.length === 0
  $('btn-export').title = `Export ${scope().label}: CSL JSON, BibTeX and RIS. You can include PDFs.`
  const one = n === 1
  $('btn-edit').disabled = !one
  $('btn-add-pdf').disabled = !one
  $('btn-edit').title = one ? 'Edit this reference (Enter)' : 'Select one reference to edit'
  $('btn-add-pdf').title = one ? 'Add a PDF to this reference' : 'Select one reference'
}


/** What Export acts on: the selection, else everything visible. */
function scope() {
  const project = currentProject()
  if (state.selected.size) {
    const ids = state.visible.filter((i) => state.selected.has(i.id)).map((i) => i.id)
    return { ids, label: `${plural(ids.length, 'selected reference')}`, name: project ? `${project.name} (selection)` : 'selection' }
  }
  const ids = state.visible.map((i) => i.id)
  const where = project ? `topic “${project.name}”` : 'whole library'
  return { ids, label: state.query ? `${plural(ids.length, 'search result')} in ${where}` : `${where} · ${plural(ids.length, 'reference')}`, name: project ? project.name : 'library' }
}

// ---------- column widths (drag the edges between the header columns, like the sidebar resizer) ----------

const COLS = [
  { key: 'title', min: 140, label: 'Title' },
  { key: 'author', min: 72, label: 'Authors' },
  { key: 'year', min: 44, label: 'Year' },
  { key: 'journal', min: 72, label: 'Journal' },
  { key: 'added', min: 80, label: 'Added' },
]
// Fallback weights for columns that are not displayed yet (for example Journal under 860px).
const COL_FALLBACK = { title: 480, author: 190, year: 56, journal: 200, added: 150 }
let colShares = null

function readColShares() {
  try {
    const saved = JSON.parse(store.get('zotlet-cols') || 'null')
    if (saved && COLS.every((c) => typeof saved[c.key] === 'number' && isFinite(saved[c.key]) && saved[c.key] > 0)) {
      const out = {}
      for (const c of COLS) out[c.key] = saved[c.key]
      return out
    }
  } catch { /* private mode or bad value */ }
  return null
}

function applyColVars() {
  const table = document.querySelector('.table')
  if (!table || !colShares) return
  for (const c of COLS) table.style.setProperty('--col-' + c.key, 'minmax(0, ' + colShares[c.key].toFixed(3) + 'fr)')
}

function clearColVars() {
  const table = document.querySelector('.table')
  if (!table) return
  for (const c of COLS) table.style.removeProperty('--col-' + c.key)
}

/** The visible sortable header cells (and their column metadata), left to right. */
function visibleColumns() {
  const head = document.querySelector('.table .row.head')
  const pairs = [...head.querySelectorAll('.cell.sort')]
    .map((btn) => ({ btn, col: COLS.find((c) => c.key === btn.dataset.sort) }))
    .filter((p) => p.btn.offsetWidth > 0 && p.col)
  return { head, visBtns: pairs.map((p) => p.btn), visCols: pairs.map((p) => p.col) }
}

function initColShares(visBtns, visCols) {
  colShares = Object.assign({}, COL_FALLBACK)
  visCols.forEach((c, j) => { colShares[c.key] = visBtns[j].getBoundingClientRect().width || colShares[c.key] })
}

/** What a drag starts from: the rendered widths of the visible columns and the share of them. */
function colDragState(visBtns, visCols) {
  const startW = visBtns.map((b) => b.getBoundingClientRect().width)
  return {
    startW,
    totalPx: startW.reduce((a, b) => a + b, 0),
    visShareSum: visCols.reduce((a, c) => a + colShares[c.key], 0),
  }
}

/**
 * Drag boundary `i` (between visible column i and i+1) by `dx` pixels. The column on the side the
 * pointer moves into gives way first (1:1), then the columns after it in order, each down to its
 * minimum width; columns on the other side of the boundary stay put. Positions are kept as shares
 * of the visible share total, so every visible column becomes minmax(0, <share>fr) and the whole
 * row scales with the window.
 */
function applyColDrag(visBtns, visCols, state, i, dx) {
  const k = visCols.length
  if (k < 2 || i < 0 || i >= k - 1) return
  const { startW, totalPx } = state
  const effMin = visCols.map((c) => Math.min(c.min, Math.floor(totalPx / k)))
  const w = startW.slice()
  if (dx > 0) {
    let maxGrow = 0
    for (let j = i + 1; j < k; j++) maxGrow += Math.max(0, startW[j] - effMin[j])
    const delta = Math.min(dx, maxGrow)
    w[i] = startW[i] + delta
    let rem = delta
    for (let j = i + 1; j < k && rem > 0; j++) {
      const give = Math.min(rem, Math.max(0, startW[j] - effMin[j]))
      w[j] = startW[j] - give
      rem -= give
    }
  } else if (dx < 0) {
    let maxShrink = 0
    for (let j = i; j >= 0; j--) maxShrink += Math.max(0, startW[j] - effMin[j])
    const delta = Math.min(-dx, maxShrink)
    w[i + 1] = startW[i + 1] + delta
    let rem = delta
    for (let j = i; j >= 0 && rem > 0; j--) {
      const give = Math.min(rem, Math.max(0, startW[j] - effMin[j]))
      w[j] = startW[j] - give
      rem -= give
    }
  } else return
  const sum = state.visShareSum
  visCols.forEach((c, j) => { colShares[c.key] = (w[j] / totalPx) * sum })
  applyColVars()
  syncColResizers()
  store.set('zotlet-cols', JSON.stringify(colShares))
}

function resetColWidths() {
  colShares = null
  clearColVars()
  store.remove('zotlet-cols')
  syncColResizers()
}

function colResizerHandle(handle) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    const i = Number(handle.dataset.index)
    const { visBtns, visCols } = visibleColumns()
    if (!(i >= 0 && i < visCols.length - 1)) return
    if (!colShares) initColShares(visBtns, visCols)
    const state = colDragState(visBtns, visCols)
    const startX = e.clientX
    const table = document.querySelector('.table')
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('dragging')
    document.body.classList.add('resizing')
    table.style.setProperty('--table-h', table.clientHeight + 'px')
    const move = (ev) => applyColDrag(visBtns, visCols, state, i, ev.clientX - startX)
    const stop = (ev) => {
      handle.removeEventListener('pointermove', move)
      handle.classList.remove('dragging')
      document.body.classList.remove('resizing')
      try { handle.releasePointerCapture(ev.pointerId) } catch { /* already released */ }
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', stop, { once: true })
    handle.addEventListener('pointercancel', stop, { once: true })
    e.preventDefault()
  })
  handle.addEventListener('dblclick', (e) => { e.preventDefault(); resetColWidths() })
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'Home') { e.preventDefault(); resetColWidths(); return }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const i = Number(handle.dataset.index)
    const { visBtns, visCols } = visibleColumns()
    if (!(i >= 0 && i < visCols.length - 1)) return
    if (!colShares) initColShares(visBtns, visCols)
    applyColDrag(visBtns, visCols, colDragState(visBtns, visCols), i, e.key === 'ArrowRight' ? 12 : -12)
  })
}

/** Put a resizer over each boundary between two visible header columns; hidden when there is no list. */
function syncColResizers() {
  const table = document.querySelector('.table'), rowsEl = $('rows'), box = $('col-resizers')
  if (!table || !rowsEl || !box) return
  // A vertical scrollbar narrows the rows but not the header: pad the header by the same amount.
  table.style.setProperty('--rows-sb', Math.max(0, rowsEl.offsetWidth - rowsEl.clientWidth) + 'px')
  const { head, visBtns, visCols } = visibleColumns()
  if (!head || head.hidden || visBtns.length < 2) { box.hidden = true; return }
  box.hidden = false
  while (box.children.length < visBtns.length - 1) {
    const handle = document.createElement('div')
    handle.className = 'col-resizer'
    handle.setAttribute('role', 'separator')
    handle.setAttribute('aria-orientation', 'vertical')
    handle.setAttribute('tabindex', '0')
    handle.title = 'Drag to resize the column; double-click resets it'
    colResizerHandle(handle)
    box.append(handle)
  }
  const origin = table.getBoundingClientRect().left
  for (let i = 0; i < box.children.length; i++) {
    const handle = box.children[i]
    if (i >= visBtns.length - 1 || !visCols[i]) { handle.hidden = true; continue }
    handle.hidden = false
    handle.dataset.index = String(i)
    handle.setAttribute('aria-label', 'Resize ' + visCols[i].label + ' column')
    handle.style.left = Math.round(visBtns[i].getBoundingClientRect().right - origin) + 'px'
  }
}

function initColumnResizing() {
  colShares = readColShares()
  if (colShares) applyColVars()
  const table = document.querySelector('.table')
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => syncColResizers())
    ro.observe(table)
    ro.observe($('rows'))
  }
  window.addEventListener('resize', syncColResizers)
  syncColResizers()
}
initColumnResizing()

// ---------- sorting ----------

// Year and Added start with the newest first; text columns start A→Z.
const firstDir = (key) => (key === 'year' || key === 'added' ? -1 : 1)
function readSort() {
  try {
    const saved = JSON.parse(localStorage.getItem('zotlet-sort') || 'null')
    if (saved && ['title', 'author', 'year', 'journal', 'added'].includes(saved.key) && (saved.dir === 1 || saved.dir === -1)) return saved
  } catch { /* private mode or bad value */ }
  return { key: '', dir: 1 }
}
for (const btn of document.querySelectorAll('.cell.sort')) {
  btn.addEventListener('click', () => {
    const key = btn.dataset.sort
    if (state.sort.key !== key) state.sort = { key, dir: firstDir(key) }
    else if (state.sort.dir === firstDir(key)) state.sort.dir *= -1
    else state.sort = { key: '', dir: 1 } // third click: back to the default (newest first)
    store.set('zotlet-sort', JSON.stringify(state.sort))
    render()
  })
}

function pdfMark(count) {
  const mark = icon(ICONS.pdf)
  mark.classList.add('pdf-mark')
  mark.setAttribute('aria-hidden', 'false')
  mark.setAttribute('role', 'img')
  const label = count === 1 ? 'PDF attached' : `${count} PDFs attached`
  mark.setAttribute('aria-label', label)
  mark.setAttribute('title', label)
  return mark
}

function addedCell(item) {
  const at = state.added[item.id]
  const date = at ? new Date(at) : null
  const valid = date && !Number.isNaN(date.getTime())
  const pad = (n) => String(n).padStart(2, '0')
  return el('span', { class: 'cell added num', title: valid ? `Imported ${date.toLocaleString()}` : 'Imported before zotlet recorded import dates' },
    // Down to the second, in local time, so the latest additions are easy to spot.
    valid ? `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` : '')
}

// ---------- selection & list interaction ----------

function select(id, { toggle = false, range = false } = {}) {
  state.cursor = id
  const ids = state.visible.map((i) => i.id)
  if (range && state.anchor && ids.includes(state.anchor)) {
    const [a, b] = [ids.indexOf(state.anchor), ids.indexOf(id)].sort((x, y) => x - y)
    if (!toggle) state.selected.clear()
    for (const x of ids.slice(a, b + 1)) state.selected.add(x)
  } else if (toggle) {
    state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id)
    state.anchor = id
  } else {
    state.selected = new Set([id])
    state.anchor = id
  }
  syncSelection()
}

function syncSelection() {
  for (const row of $('rows').children) {
    const on = state.selected.has(row.dataset.id)
    row.classList.toggle('selected', on)
    row.setAttribute('aria-selected', String(on))
    row.querySelector('input').checked = on
  }
  renderChrome()
}

$('rows').addEventListener('click', (e) => {
  const row = e.target.closest('.row')
  if (!row) return
  const viaCheckbox = !!e.target.closest('.cell.check')
  select(row.dataset.id, { toggle: viaCheckbox || e.metaKey || e.ctrlKey, range: e.shiftKey })
})
$('rows').addEventListener('dblclick', (e) => {
  const row = e.target.closest('.row')
  if (!row || e.target.closest('.cell.check')) return
  const item = state.items.find((i) => i.id === row.dataset.id)
  // A primary PDF opens in the in-app reader (ocrp). With no PDF, double-click still edits.
  if (item && primaryOf(item.id)) openInOcrp(item.id)
  else if (item) openRefDialog(item)
})
$('rows').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.row')
  if (!row) return
  e.preventDefault()
  if (!state.selected.has(row.dataset.id)) select(row.dataset.id)
  openRowMenu(row.dataset.id, e.clientX, e.clientY)
})
$('check-all').addEventListener('change', (e) => {
  state.selected = e.target.checked ? new Set(state.visible.map((i) => i.id)) : new Set()
  syncSelection()
})

let searchTimer
function clearSearch() {
  clearTimeout(searchTimer)
  $('search').value = ''
  $('search-clear').hidden = true
  state.query = ''
  render()
}
$('search').addEventListener('input', (e) => {
  $('search-clear').hidden = !e.target.value
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { state.query = e.target.value.trim(); render() }, 80)
})
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { clearSearch(); e.target.blur() }
})
$('search-clear').addEventListener('click', () => { clearSearch(); $('search').focus() })

// Drag references onto a topic, or a topic onto a new parent / position.
const DRAG_IDS = 'application/x-zotlet-ids'
const DRAG_TOPIC = 'application/x-zotlet-topic'
// Chrome's drag data store hides custom types from getData() until drop, and a real mouse
// drag onto a non-draggable button (All references) never fires drop unless dragenter was
// cancelled. The id is remembered here so both events can accept the drag, and dragend
// finishes the move if the browser swallowed drop.
let topicDrag = null
let armedDrop = null
let dragPoint = null
let dropHandled = false
let dragCancelled = false
const eventElement = (node) => node && (node.nodeType === 1 ? node : node.parentElement)
$('rows').addEventListener('dragstart', (e) => {
  topicDrag = null
  const row = eventElement(e.target)?.closest('.row')
  if (!row) return
  if (!state.selected.has(row.dataset.id)) select(row.dataset.id)
  e.dataTransfer.setData(DRAG_IDS, JSON.stringify([...state.selected]))
  e.dataTransfer.effectAllowed = 'copy'
})
$('project-list').addEventListener('dragstart', (e) => {
  const t = eventElement(e.target)?.closest('.nav-item')
  if (!t || !t.dataset.project) return
  topicDrag = t.dataset.project
  armedDrop = null
  dragPoint = null
  dropHandled = false
  dragCancelled = false
  e.dataTransfer.setData(DRAG_TOPIC, topicDrag)
  e.dataTransfer.effectAllowed = 'move'
})
const hasType = (e, type) => [...(e.dataTransfer?.types || [])].includes(type)
const navTarget = (e) => eventElement(e.target)?.closest('.nav-item') || null
function clearDropMarks() {
  for (const n of document.querySelectorAll('.nav-item.drop, .nav-item.drop-before, .nav-item.drop-after')) n.classList.remove('drop', 'drop-before', 'drop-after')
}
/** Where a dragged topic would land on `target`: before it, after it, or inside it. */
function dropWhere(e, target) {
  if (!target.dataset.project) return e.clientY < target.getBoundingClientRect().top + target.getBoundingClientRect().height / 2 ? 'before' : 'after'
  const rect = target.getBoundingClientRect()
  const y = e.clientY - rect.top
  if (y < rect.height * 0.28) return 'before'
  if (y > rect.height * 0.72) return 'after'
  return 'child'
}
function topicMove(dragged, target, where) {
  if (!dragged || (target.dataset.project && subtreeIds(dragged).has(target.dataset.project))) return null
  if (!target.dataset.project) {
    const roots = orderedTopics().filter(({ depth, topic }) => depth === 0 && topic.id !== dragged)
    return { parentId: null, index: where === 'before' ? 0 : roots.length }
  }
  const topic = state.projects.find((p) => p.id === target.dataset.project)
  if (where === 'child') return { parentId: topic.id, index: state.projects.filter((p) => p.parent === topic.id && p.id !== dragged).length }
  const parentId = topic.parent || null
  const sibs = state.projects.filter((p) => (p.parent || null) === parentId && p.id !== dragged)
  let index = sibs.findIndex((p) => p.id === topic.id)
  if (index < 0) index = sibs.length
  if (where === 'after') index += 1
  return { parentId, index }
}
function dragTopicId(e) {
  if (topicDrag) return topicDrag
  if (!hasType(e, DRAG_TOPIC)) return ''
  return e.dataTransfer.getData(DRAG_TOPIC) || ''
}
/** A topic or reference drag the sidebar can accept, or null. */
function acceptNavDrag(e) {
  const t = navTarget(e)
  if (!t) return null
  const id = dragTopicId(e)
  if (id) {
    const where = dropWhere(e, t)
    const move = topicMove(id, t, where)
    if (!move) return null
    return { kind: 'topic', target: t, where, move, id }
  }
  if (hasType(e, DRAG_IDS) && t.dataset.project) return { kind: 'refs', target: t }
  return null
}
function hoverNavDrag(e) {
  const hit = acceptNavDrag(e)
  if (!hit) return
  e.preventDefault()
  e.dataTransfer.dropEffect = hit.kind === 'topic' ? 'move' : 'copy'
  dragPoint = { x: e.clientX, y: e.clientY }
  clearDropMarks()
  if (hit.kind === 'topic') {
    armedDrop = hit
    hit.target.classList.add(hit.where === 'before' ? 'drop-before' : hit.where === 'after' ? 'drop-after' : 'drop')
  } else hit.target.classList.add('drop')
}
const nav = document.querySelector('.nav')
nav.addEventListener('dragenter', hoverNavDrag)
nav.addEventListener('dragover', hoverNavDrag)
nav.addEventListener('dragleave', (e) => {
  const t = navTarget(e)
  if (t && !t.contains(e.relatedTarget)) t.classList.remove('drop', 'drop-before', 'drop-after')
})
nav.addEventListener('drop', (e) => {
  const t = navTarget(e)
  if (!t) return
  const hit = acceptNavDrag(e)
  if (!hit) return
  e.preventDefault()
  clearDropMarks()
  dropHandled = true
  armedDrop = null
  if (hit.kind === 'topic') {
    const id = hit.id
    topicDrag = null
    moveTopic(id, hit.move)
    return
  }
  const ids = JSON.parse(e.dataTransfer.getData(DRAG_IDS) || '[]')
  addToProject(t.dataset.project, ids)
})
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && topicDrag) dragCancelled = true }, true)
document.addEventListener('dragend', (e) => {
  const pending = !dropHandled && !dragCancelled ? armedDrop : null
  const point = e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : dragPoint
  const under = pending && point ? document.elementFromPoint(point.x, point.y) : null
  const commit = pending && under && (pending.target === under || pending.target.contains(under)) ? pending : null
  clearDropMarks()
  topicDrag = null
  armedDrop = null
  dragPoint = null
  dropHandled = false
  dragCancelled = false
  if (commit) moveTopic(commit.id, commit.move)
})

async function moveTopic(id, { parentId, index }) {
  const topic = state.projects.find((p) => p.id === id)
  if (!topic) return
  const name = topic.name
  const previous = topic.parent || null
  const next = parentId || null
  try {
    await api('projects/move', { id, parentId, index })
    await refresh()
    if (previous !== next) {
      const parent = next ? state.projects.find((p) => p.id === next) : null
      toast(next ? `Moved “${name}” under “${parent ? parent.name : 'topic'}”` : `Moved “${name}” to top level`)
    }
  } catch (error) { fail(error) }
}

// ---------- sidebar ----------

document.querySelector('.nav').addEventListener('click', (e) => {
  const item = e.target.closest('.nav-item')
  if (!item) return
  setProject(item.dataset.project)
  render()
  $('rows').scrollTop = 0
})

async function newTopic(parentId) {
  const parent = parentId ? state.projects.find((p) => p.id === parentId) : null
  const project = await promptName({
    title: parent ? 'New sub-topic' : 'New topic', submit: 'Create',
    action: (name) => api('projects/create', { name, parentId: parent ? parent.id : undefined }),
  })
  if (!project) return null
  setProject(project.id)
  await refresh()
  toast(parent ? `Created “${project.name}” in “${parent.name}”` : `Created “${project.name}”`)
  return project
}
async function renameTopic(project) {
  const renamed = await promptName({ title: 'Rename topic', submit: 'Rename', value: project.name, action: (name) => api('projects/rename', { id: project.id, name }) })
  if (!renamed) return
  await refresh()
  toast(`Renamed to “${renamed.name}”`)
}
async function deleteTopic(project) {
  const nodes = subtreeIds(project.id)
  const exclusive = exclusiveIds(project.id)
  const children = nodes.size - 1
  const only = exclusive.length
    ? `${plural(exclusive.length, 'reference')} ${exclusive.length === 1 ? 'belongs' : 'belong'} only to this topic${children ? ' (including its sub-topics)' : ''}. Delete them too, or keep them in the library? A reference that also belongs to another topic is kept either way.`
    : 'No references belong only to this topic. They stay in your library.'
  const nested = children === 1 ? ' and its sub-topic' : children > 1 ? ` and its ${children} sub-topics` : ''
  const choice = await askDeleteTopic({
    title: 'Delete topic',
    text: `Delete “${project.name}”${nested}? ${only}`,
  })
  if (!choice) return
  let deleteCopies = false
  if (choice === 'items' && exclusive.length) {
    const copies = state.attachments.filter((a) => exclusive.includes(a.itemId) && a.mode === 'copy')
    if (copies.length) {
      const copiesChoice = await askAboutCopies(exclusive.length, copies.length)
      if (!copiesChoice) return
      deleteCopies = copiesChoice === 'delete'
    }
  }
  try {
    const body = { id: project.id }
    if (choice === 'items') { body.deleteItems = true; body.deleteCopies = deleteCopies }
    await api('projects/delete', body)
    if (state.project && nodes.has(state.project)) setProject('')
    await refresh()
    toast(choice === 'items' && exclusive.length
      ? `Deleted “${project.name}” and ${plural(exclusive.length, 'reference')}`
      : `Deleted “${project.name}”`)
  } catch (error) { fail(error) }
}
$('project-new').addEventListener('click', () => newTopic(state.project || null))
$('project-rename').addEventListener('click', () => { const project = currentProject(); if (project) renameTopic(project) })
$('project-delete').addEventListener('click', () => { const project = currentProject(); if (project) deleteTopic(project) })

function openTopicMenu(id, x, y) {
  const topic = state.projects.find((p) => p.id === id)
  if (!topic) return
  closeMenus()
  const menu = $('row-menu')
  const itemBtn = (label, onclick) => el('button', { type: 'button', role: 'menuitem', onclick: () => { closeMenus(); onclick() } },
    el('span', { class: 'truncate' }, label))
  menu.replaceChildren(
    itemBtn('New sub-topic', () => newTopic(id)),
    itemBtn('Rename', () => renameTopic(topic)),
    itemBtn('Delete', () => deleteTopic(topic)),
  )
  placeMenu(menu, pointOf(x, y))
}

document.querySelector('.nav').addEventListener('contextmenu', (e) => {
  const item = e.target.closest('#project-list .nav-item')
  if (!item) return
  e.preventDefault()
  e.stopPropagation()
  openTopicMenu(item.dataset.project, e.clientX, e.clientY)
})

// ---------- selection actions ----------

async function addToProject(projectId, ids) {
  const project = state.projects.find((p) => p.id === projectId)
  if (!project || !ids.length) return
  try {
    const { added } = await api('projects/add', { id: projectId, itemIds: ids })
    await refresh()
    toast(added ? `Added ${plural(added, 'reference')} to “${project.name}”` : `Already in “${project.name}”`)
  } catch (error) { fail(error) }
}

function topicMenuItems(ids, { includeNew = true } = {}) {
  const topics = orderedTopics()
  const buttons = topics.length
    ? topics.map(({ topic: p, depth }) => el('button', { role: 'menuitem', onclick: () => { closeMenus(); addToProject(p.id, ids) } },
      el('span', { class: 'truncate' }, `${depth ? `${'· '.repeat(depth)}` : ''}${p.name}`), el('span', { class: 'muted' }, String(rollupIds(p.id).size))))
    : [el('div', { class: 'menu-empty' }, 'No topics yet')]
  if (!includeNew) return buttons
  buttons.push(el('button', { role: 'menuitem', onclick: async () => {
    closeMenus()
    const project = await promptName({ title: 'New topic', submit: 'Create', action: (name) => api('projects/create', { name }) })
    if (project) await addToProject(project.id, ids)
  } }, el('span', {}, '+ New topic…')))
  return buttons
}
$('btn-add-to').addEventListener('click', (e) => {
  e.stopPropagation()
  const menu = $('add-to-menu')
  const willOpen = menu.hidden
  closeMenus()
  if (!willOpen) return
  menu.replaceChildren(...topicMenuItems([...state.selected]))
  placeMenu(menu, rectOf($('btn-add-to')))
  $('btn-add-to').setAttribute('aria-expanded', 'true')
  menu.querySelector('button')?.focus({ preventScroll: true })
})

$('btn-remove-from').addEventListener('click', async () => {
  const project = currentProject()
  if (!project) return
  try {
    const { removed } = await api('projects/remove', { id: project.id, itemIds: [...state.selected] })
    await refresh()
    toast(`Removed ${plural(removed, 'reference')} from “${project.name}”`)
  } catch (error) { fail(error) }
})


async function deleteSelected() {
  const ids = [...state.selected]
  if (!ids.length) return
  const copies = state.attachments.filter((a) => ids.includes(a.itemId) && a.mode === 'copy')
  let deleteCopies = false
  if (copies.length) {
    const choice = await askAboutCopies(ids.length, copies.length)
    if (!choice) return
    deleteCopies = choice === 'delete'
  } else {
    const ok = await confirmAction({ title: 'Delete references', confirm: 'Delete',
      text: `Permanently delete ${plural(ids.length, 'reference')} from your library? ${currentProject() ? 'To only take them out of this topic, use “Remove from topic”.' : 'They are also removed from every topic.'}` })
    if (!ok) return
  }
  try {
    const { removed, copiesDeleted } = await api('items/delete', { ids, deleteCopies })
    state.selected.clear()
    await refresh()
    const removedCopies = copiesDeleted || 0
    const copyText = removedCopies === 1 ? '1 stored copy' : `${removedCopies} stored copies`
    toast(deleteCopies ? `Deleted ${plural(removed, 'reference')} and ${copyText}` : `Deleted ${plural(removed, 'reference')}`)
  } catch (error) { fail(error) }
}
$('btn-delete').addEventListener('click', deleteSelected)

// ---------- menus ----------

function closeMenus() {
  for (const m of document.querySelectorAll('.menu')) m.hidden = true
  for (const b of document.querySelectorAll('[aria-haspopup]')) b.setAttribute('aria-expanded', 'false')
}
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) closeMenus() })
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.target.closest('dialog[open]')) return
  if (document.querySelector('.menu:not([hidden])')) closeMenus()
})

const rectOf = (node) => {
  const r = node.getBoundingClientRect()
  return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
}
const pointOf = (x, y) => ({ left: x, right: x, top: y, bottom: y, width: 0, height: 0 })

function headerBox() {
  const head = document.querySelector('.table .row.head')
  if (!head || head.hidden) return null
  return head.getBoundingClientRect()
}

function hitsHeader(left, top, width, height, head) {
  if (!head) return false
  return left < head.right - 1 && left + width > head.left + 1 && top < head.bottom - 1 && top + Math.min(height, 280) > head.top + 1
}

/**
 * Put a fixed menu next to `anchor` and inside the viewport.
 * A control above the column header (Add to topic) opens just under that header, aligned with
 * the control, so the menu does not cover the titles. Anywhere else the menu stays by the click
 * and only shifts when it would actually cover the header.
 */
function placeMenu(menu, anchor) {
  const margin = 8
  menu.hidden = false
  menu.style.visibility = 'hidden'
  menu.style.maxHeight = 'none'
  menu.style.left = '0px'
  menu.style.top = '0px'
  const width = menu.offsetWidth
  const height = menu.scrollHeight
  const head = headerBox()
  let left = anchor.left
  if (left + width > window.innerWidth - margin) left = anchor.right - width
  left = Math.max(margin, Math.min(left, Math.max(margin, window.innerWidth - margin - width)))
  let top = anchor.bottom + 4
  if (height > window.innerHeight - margin - top && anchor.top - 4 - height >= margin) top = anchor.top - 4 - height
  top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - margin - Math.min(height, 160))))
  if (head && anchor.bottom <= head.top + 2) top = head.bottom + 4
  else if (hitsHeader(left, top, width, height, head)) {
    const beside = head.left - width - 4
    if (beside >= margin) left = beside
    else top = head.bottom + 4
  }
  top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - margin - 120)))
  const available = Math.max(120, window.innerHeight - margin - top)
  menu.style.maxHeight = `${available}px`
  menu.style.left = `${Math.round(left)}px`
  menu.style.top = `${Math.round(top)}px`
  menu.style.visibility = ''
}

/** A flyout beside its trigger, flipped to the left when the right edge would leave the window. */
function placeSubmenu(panel, trigger) {
  const margin = 8
  panel.hidden = false
  panel.style.visibility = 'hidden'
  panel.style.maxHeight = 'none'
  panel.style.left = '0px'
  panel.style.top = '0px'
  const width = panel.offsetWidth
  const height = panel.scrollHeight
  const tr = trigger.getBoundingClientRect()
  const head = headerBox()
  let left = tr.right + 4
  if (left + width > window.innerWidth - margin) left = tr.left - width - 4
  left = Math.max(margin, Math.min(left, Math.max(margin, window.innerWidth - margin - width)))
  let top = tr.top
  if (top + height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - margin - Math.min(height, window.innerHeight - margin * 2))
  if (hitsHeader(left, top, width, height, head)) top = Math.max(top, head.bottom + 4)
  top = Math.max(margin, top)
  const available = Math.max(120, window.innerHeight - margin - top)
  panel.style.maxHeight = `${available}px`
  panel.style.left = `${Math.round(left)}px`
  panel.style.top = `${Math.round(top)}px`
  panel.style.visibility = ''
}

function flyout(label, nodes) {
  const panel = el('div', { class: 'menu submenu', role: 'menu', hidden: true })
  panel.append(...nodes)
  const trigger = el('button', {
    type: 'button', role: 'menuitem', class: 'submenu-trigger', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (e) => {
      e.stopPropagation()
      const menu = $('row-menu')
      if (!panel.hidden) { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); return }
      for (const other of menu.querySelectorAll('.submenu')) if (other !== panel) other.hidden = true
      for (const other of menu.querySelectorAll('.submenu-trigger')) if (other !== trigger) other.setAttribute('aria-expanded', 'false')
      placeSubmenu(panel, trigger)
      trigger.setAttribute('aria-expanded', 'true')
    },
  }, el('span', { class: 'truncate' }, label), el('span', { class: 'muted', 'aria-hidden': 'true' }, '▸'))
  return el('div', { class: 'menu-sub' }, trigger, panel)
}

// ---------- export ----------

function askExport(label) {
  $('export-text').textContent = `Download ${label} as CSL JSON, BibTeX and RIS.`
  $('export-pdfs').checked = false
  const dialog = $('export-dialog')
  dialog.returnValue = ''
  dialog.showModal()
  $('export-download').focus()
  return new Promise((resolve) => {
    const go = () => dialog.close($('export-pdfs').checked ? 'pdfs' : 'bib')
    $('export-download').addEventListener('click', go)
    dialog.addEventListener('close', () => {
      $('export-download').removeEventListener('click', go)
      const value = dialog.returnValue
      resolve(value === 'pdfs' || value === 'bib' ? value : null)
    }, { once: true })
  })
}

$('btn-export').addEventListener('click', async () => {
  const { ids, name, label } = scope()
  if (!ids.length) return
  const choice = await askExport(label)
  if (!choice) return
  try {
    const res = await fetch('/api/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Zotlet-Token': TOKEN },
      body: JSON.stringify({ format: 'zip', ids, name, pdfs: choice === 'pdfs' }),
    })
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed')
    const disposition = res.headers.get('Content-Disposition') || ''
    const file = decodeURIComponent((/filename\*=UTF-8''([^;]+)/.exec(disposition) || [])[1] || `${name}.zip`)
    downloadBlob(await res.blob(), file)
    toast(`Exported ${label} → ${file}`)
  } catch (error) { fail(error) }
})

// ---------- PDFs dropped on the list: read the DOI, import the reference ----------

async function uploadPdf(file, query = '') {
  let res
  try {
    res = await fetch(`/api/pdf/import${query}`, { method: 'POST', body: file,
      headers: { 'Content-Type': 'application/pdf', 'X-Zotlet-Token': TOKEN, 'X-File-Name': encodeURIComponent(file.name) } })
  } catch { throw new Error('Cannot reach zotlet. Is the server still running?') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

function pdfRow(file) {
  const li = el('li', { class: 'pending' })
  const set = (kind, mark, what, fix = []) => {
    li.className = kind
    const kids = [el('span', { class: 'mark' }, mark), el('span', { class: 'file', title: file.name }, file.name),
      el('span', { class: 'what' }, ...[what].flat())]
    if (fix.length) kids.push(el('div', { class: 'fix' }, ...fix))
    li.replaceChildren(...kids)
  }
  set('pending', '…', el('span', { class: 'muted' }, 'Reading the DOI and looking it up…'))
  return { li, set }
}

function describe(result, set, retry, extras = []) {
  const title = el('b', {}, plain(result.title || '(untitled)'))
  if (result.status === 'added') return set('ok', '✓', ['Imported ', title, el('span', { class: 'muted' }, ` · ${result.doi}`)])
  if (result.status === 'duplicate') return set('warn', '•', ['Already in your library: ', title, el('span', { class: 'muted' }, ` · ${result.doi}`)])
  const input = el('input', { type: 'text', value: result.doi || '', placeholder: 'Type the DOI, e.g. 10.1016/j.plaphy.2026.111729', spellcheck: 'false', 'aria-label': 'DOI' })
  const go = el('button', { type: 'button', class: 'btn sm primary', onclick: () => retry(input.value) }, 'Import')
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click() } })
  const why = result.status === 'no-doi' ? 'No DOI found in this PDF' : `The DOI ${result.doi} could not be looked up: ${result.message}`
  set('bad', '✗', why, [input, go, ...extras.filter(Boolean)])
}

function noteKept(row, message) {
  const what = row?.li?.querySelector('.what')
  if (!what || !message) return
  what.append(el('span', { class: 'muted' }, ` · ${message}`))
}

/** A CSL JSON file, e.g. exported from Zotero (File → Export Library… → CSL JSON). */
async function importCslFile(file, project) {
  const row = pdfRow(file)
  $('pdf-results').append(row.li)
  try {
    let items
    try { items = JSON.parse(await file.text()) } catch { throw new Error('This file is not valid JSON') }
    if (!Array.isArray(items)) items = items && typeof items === 'object' && Array.isArray(items.items) ? items.items : [items]
    const r = await api('import-csl', { items, projectId: project?.id || undefined })
    row.set(r.added ? 'ok' : 'warn', r.added ? '✓' : '•', [`Imported ${plural(r.added, 'reference')}`,
      el('span', { class: 'muted' }, [r.duplicates && ` · ${r.duplicates} already in your library`, r.skipped && ` · ${r.skipped} skipped (no title)`].filter(Boolean).join(''))])
    return r.ids[0]
  } catch (error) { row.set('bad', '✗', error.message) }
  return null
}

/** Text in UTF-8, or (older CNKI exports) GB18030. */
async function readText(file) {
  const bytes = await file.arrayBuffer()
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { /* not UTF-8 */ }
  try { return new TextDecoder('gb18030').decode(bytes) } catch { return new TextDecoder().decode(bytes) }
}

/** A reference file exported from CNKI, Wanfang, VIP, EndNote…: EndNote, RefWorks, NoteExpress, RIS or BibTeX. */
async function importRefsFile(file, project) {
  const row = pdfRow(file)
  $('pdf-results').append(row.li)
  try {
    const r = await api('import-refs', { text: await readText(file), name: file.name, projectId: project?.id || undefined })
    row.set(r.added ? 'ok' : 'warn', r.added ? '✓' : '•', [`Imported ${plural(r.added, 'reference')}`,
      el('span', { class: 'muted' }, [r.duplicates && ` · ${r.duplicates} already in your library`, r.skipped && ` · ${r.skipped} skipped (no title)`].filter(Boolean).join(''))])
    return r.ids[0]
  } catch (error) { row.set('bad', '✗', error.message) }
  return null
}

const REF_FILE = /\.(txt|enw|net|ris|bib|bibtex|nbib|ciw)$/i

async function importPdfs(files) {
  let pdfs = files.filter(isPdfFile)
  const jsons = files.filter((f) => /\.json$/i.test(f.name) || f.type === 'application/json')
  const refs = files.filter((f) => !pdfs.includes(f) && !jsons.includes(f) && (REF_FILE.test(f.name) || f.type === 'text/plain'))
  if (!pdfs.length && !jsons.length && !refs.length) { toast('Drop PDFs or reference files (CNKI / EndNote / RIS / BibTeX export, CSL JSON)', 'error'); return }
  let mode = null
  if (pdfs.length) {
    mode = await chooseMode({
      title: pdfs.length === 1 ? 'Keep this PDF' : `Keep ${pdfs.length} PDFs`,
      text: pdfs.length === 1
        ? 'Store a copy of this PDF in zotlet, or only remember where the original file is? A linked file is never copied or deleted. This is asked every time.'
        : `Store copies of these ${pdfs.length} PDFs in zotlet, or only remember where the original files are? Linked files are never copied or deleted. This is asked every time.`,
    })
    if (!mode) pdfs = []
  }
  if (!pdfs.length && !jsons.length && !refs.length) return
  const project = currentProject()
  const others = jsons.length + refs.length
  $('pdf-title').textContent = others && !pdfs.length ? (others === 1 ? 'Import references' : `Import ${others} files`) : `Import ${pdfs.length === 1 && !others ? 'PDF' : `${pdfs.length + others} files`}`
  $('pdf-results').replaceChildren()
  $('pdf-summary').textContent = project ? `New references are also added to “${project.name}”.` : ''
  if (!$('pdf-dialog').open) $('pdf-dialog').showModal()
  const query = project ? `?projectId=${encodeURIComponent(project.id)}` : ''
  let touched = null
  for (const file of jsons) touched = (await importCslFile(file, project)) || touched
  for (const file of refs) touched = (await importRefsFile(file, project)) || touched
  for (const file of pdfs) {
    const row = pdfRow(file)
    $('pdf-results').append(row.li)
    const keep = async (itemId) => {
      try {
        const message = await keepDropped(file, itemId, mode)
        noteKept(row, message)
        await refresh()
        if (itemId) flashRow(itemId)
      } catch (error) { noteKept(row, error.message) }
    }
    const retry = async (text) => {
      try {
        const { results } = await api('import', { text, projectId: project?.id || undefined })
        const r = results[0]
        if (!r || r.status === 'error') throw new Error(r?.message || 'Not a DOI')
        describe({ status: r.status, title: r.title, doi: text.trim() }, row.set, retry)
        if (r.id) await keep(r.id)
      } catch (error) { toast(error.message, 'error') }
    }
    try {
      const result = await uploadPdf(file, query)
      const attachSelected = !result.id && state.selected.size === 1
        ? el('button', { type: 'button', class: 'btn sm', onclick: () => keep([...state.selected][0]) }, 'Attach to selected reference')
        : null
      describe(result, row.set, retry, [attachSelected])
      if (result.id) {
        await keep(result.id)
        touched = result.id
      }
    } catch (error) {
      row.set('bad', '✗', error.message)
    }
  }
  await refresh()
  if (touched) flashRow(touched)
}

function flashRow(id) {
  const row = document.querySelector(`.rows .row[data-id="${CSS.escape(id)}"]`)
  if (!row) return
  row.scrollIntoView({ block: 'nearest' })
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash')
}

// Drag PDFs from Finder / Explorer onto the list (internal row drags carry no files).
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files')
let dragDepth = 0
function clearRowDrop() { for (const n of document.querySelectorAll('.row.drop-target')) n.classList.remove('drop-target') }
function clearDrop() { dragDepth = 0; $('drop-hint').hidden = true; clearRowDrop() }
function showDropHint(e) {
  const hint = $('drop-hint')
  const row = e.target.closest('#rows .row')
  const strong = hint.querySelector('strong')
  const span = hint.querySelector('span')
  clearRowDrop()
  if (row) {
    row.classList.add('drop-target')
    const item = state.items.find((i) => i.id === row.dataset.id)
    strong.textContent = `Attach to “${plain(item?.title || 'this reference')}”`
    span.textContent = 'You will be asked whether to store a copy or only link to the file.'
  } else {
    strong.textContent = 'Drop PDFs or reference files to import'
    span.textContent = 'PDF: zotlet reads the DOI, then asks whether to store a copy or link the file. Reference files: an export from CNKI (知网), Wanfang or VIP (EndNote, RefWorks, NoteExpress), RIS, BibTeX, or CSL JSON from Zotero.'
  }
  hint.hidden = false
}
const table = document.querySelector('.table')
table.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; showDropHint(e) })
table.addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) clearDrop() })
table.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; showDropHint(e) })
// One file dialog at a time: a second drop waits until the first has asked copy-or-link.
let fileTask = Promise.resolve()
function queueFileTask(task) {
  const run = fileTask.then(task, task)
  fileTask = run.then(() => {}, () => {})
  return run
}
table.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return
  e.preventDefault()
  const row = e.target.closest('#rows .row')
  clearDrop()
  const files = [...e.dataTransfer.files]
  queueFileTask(async () => {
    const pdfs = files.filter(isPdfFile)
    const rest = files.filter((f) => !pdfs.includes(f))
    if (row && pdfs.length) {
      await attachDropped(row.dataset.id, pdfs)
      if (rest.length) await importPdfs(rest)
      return
    }
    await importPdfs(files)
  })
})
// Dropping a file anywhere else must not make the browser navigate away to it.
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault() })
window.addEventListener('drop', (e) => { if (hasFiles(e)) { e.preventDefault(); clearDrop() } })

// ---------- citation styles (repository) ----------

const FORMAT_NAMES = { 'author-date': 'author-date', numeric: 'numeric', note: 'note', label: 'label', author: 'author' }
let styleSearchTimer = null, styleSearchSeq = 0

function setStyleList(styles) {
  state.styles = styles
  renderInstalledStyles()
}

function styleActions(...buttons) { return el('div', { class: 'style-actions' }, ...buttons) }

function renderStyleResults({ total, results }, query) {
  const list = $('style-results')
  list.replaceChildren()
  $('style-status').textContent = !total ? `No styles match “${query}”.`
    : `${total.toLocaleString()} style${total === 1 ? '' : 's'}${query ? ` match “${query}”` : ''}${total > results.length ? ` · showing the first ${results.length}, type more to narrow down` : ''}`
  for (const r of results) {
    const meta = [FORMAT_NAMES[r.format] || r.format, r.fields.join(', '), r.dependent ? 'journal style' : 'independent style', r.updated && `updated ${r.updated}`].filter(Boolean).join(' · ')
    const install = el('button', { type: 'button', class: 'btn sm primary', onclick: async () => {
      install.disabled = true
      install.textContent = 'Installing…'
      showError($('styles-dialog'), '')
      try {
        const res = await api('styles/install', { name: r.name })
        setStyleList(res.styles)
        r.installed = true
        install.replaceWith(el('span', { class: 'badge' }, 'Installed'))
        const parent = res.installed.parent && res.styles.find((x) => x.id === res.installed.parent)
        toast(`Installed “${res.installed.title}”${parent ? ` (based on ${parent.label})` : ''} · choose it in Word / WPS under Document Preferences`)
      } catch (error) {
        install.disabled = false
        install.textContent = 'Install'
        showError($('styles-dialog'), error.message)
      }
    } }, 'Install')
    list.append(el('li', {},
      el('div', { class: 'style-text' }, el('span', { class: 'style-name', title: r.title }, r.title), el('span', { class: 'style-meta', title: meta }, meta)),
      styleActions(r.installed ? el('span', { class: 'badge' }, r.builtin ? 'Built-in' : 'Installed') : install)))
  }
}

async function searchStyles(refresh = false) {
  const query = $('style-query').value.trim()
  const seq = ++styleSearchSeq
  $('style-status').textContent = refresh ? 'Downloading the style list…' : 'Searching…'
  showError($('styles-dialog'), '')
  try {
    const result = await api('styles/search', { query, refresh })
    if (seq === styleSearchSeq) renderStyleResults(result, query)
  } catch (error) {
    if (seq !== styleSearchSeq) return
    $('style-status').textContent = ''
    $('style-results').replaceChildren()
    showError($('styles-dialog'), `${error.message}. Check your internet connection, or add a .csl file you downloaded yourself.`)
  }
}

function renderInstalledStyles() {
  const list = $('style-installed')
  list.replaceChildren()
  $('styles-installed-count').textContent = String(state.styles.length)
  const byId = new Map(state.styles.map((s) => [s.id, s]))
  for (const s of state.styles) {
    const usedBy = state.styles.filter((d) => d.parent === s.id)
    const meta = [s.builtin ? 'built-in' : 'installed by you', s.format, s.parent && `uses ${byId.get(s.parent)?.label || s.parent}`,
      usedBy.length && `needed by ${usedBy.length} journal style${usedBy.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')
    const buttons = []
    if (!s.builtin) {
      buttons.push(el('button', { type: 'button', class: 'btn sm danger', disabled: usedBy.length > 0, title: usedBy.length ? 'Remove the journal styles that use it first' : '', onclick: async () => {
        showError($('styles-dialog'), '')
        try {
          const res = await api('styles/remove', { id: s.id })
          setStyleList(res.styles)
          toast(`Removed “${s.title}”`)
        } catch (error) { showError($('styles-dialog'), error.message) }
      } }, 'Remove'))
    }
    list.append(el('li', {},
      el('div', { class: 'style-text' }, el('span', { class: 'style-name', title: s.title }, s.title), el('span', { class: 'style-meta' }, meta)),
      styleActions(...buttons)))
  }
}

function setStylesTab(name) {
  for (const b of $('styles-tabs').children) b.classList.toggle('active', b.dataset.tab === name)
  for (const p of $('styles-dialog').querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== name
  showError($('styles-dialog'), '')
  if (name === 'get') setTimeout(() => $('style-query').focus(), 0)
}

function openStylesDialog() {
  setStylesTab('get')
  renderInstalledStyles()
  $('styles-dialog').showModal()
  searchStyles()
}

$('btn-styles').addEventListener('click', openStylesDialog)
$('styles-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setStylesTab(b.dataset.tab) })
$('style-query').addEventListener('input', () => { clearTimeout(styleSearchTimer); styleSearchTimer = setTimeout(() => searchStyles(), 250) })
$('style-query').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(styleSearchTimer); searchStyles() } })
$('style-add-file').addEventListener('click', () => $('style-file').click())
$('style-file').addEventListener('change', async (e) => {
  const file = e.target.files[0]
  e.target.value = ''
  if (!file) return
  showError($('styles-dialog'), '')
  try {
    const res = await api('styles/add', { xml: await file.text() })
    setStyleList(res.styles)
    setStylesTab('installed')
    toast(`Added “${res.installed.title}”`)
  } catch (error) { showError($('styles-dialog'), error.message) }
})

// ---------- dialogs ----------

function showError(container, message) {
  const box = container.querySelector('[data-error]')
  box.textContent = message
  box.hidden = !message
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]')) dialog.close()
    // Backdrop click (outside the dialog box) closes it.
    if (e.target === dialog) {
      const r = dialog.getBoundingClientRect()
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close()
    }
  })
}

/** Ask for a name; `action(name)` runs on submit and may throw to keep the dialog open. */
function promptName({ title, submit, value = '', action }) {
  const dialog = $('name-dialog'), form = $('name-form'), input = $('name-input')
  $('name-title').textContent = title
  $('name-submit').textContent = submit
  input.value = value
  showError(dialog, '')
  dialog.showModal()
  input.select()
  return new Promise((resolve) => {
    let result = null
    const onSubmit = async (e) => {
      e.preventDefault()
      $('name-submit').disabled = true
      try { result = await action(input.value); dialog.close() }
      catch (error) { showError(dialog, error.message); input.focus() }
      finally { $('name-submit').disabled = false }
    }
    form.addEventListener('submit', onSubmit)
    dialog.addEventListener('close', () => { form.removeEventListener('submit', onSubmit); resolve(result) }, { once: true })
  })
}

function confirmAction({ title, text, confirm }) {
  const dialog = $('confirm-dialog')
  $('confirm-also').hidden = true
  dialog.classList.remove('roomy')
  $('confirm-ok').className = 'btn danger-solid'
  $('confirm-title').textContent = title
  $('confirm-text').textContent = text
  $('confirm-ok').textContent = confirm
  dialog.returnValue = ''
  dialog.showModal()
  $('confirm-ok').focus()
  return new Promise((resolve) => {
    const ok = () => dialog.close('ok')
    $('confirm-ok').addEventListener('click', ok)
    dialog.addEventListener('close', () => { $('confirm-ok').removeEventListener('click', ok); resolve(dialog.returnValue === 'ok') }, { once: true })
  })
}

/** Keep the references, or also delete the ones that would belong to no topic afterwards. */
function askDeleteTopic({ title, text }) {
  const dialog = $('confirm-dialog')
  $('confirm-title').textContent = title
  $('confirm-text').textContent = text
  $('confirm-ok').textContent = 'Keep references'
  $('confirm-ok').className = 'btn'
  $('confirm-also').hidden = false
  dialog.classList.add('roomy')
  dialog.returnValue = ''
  dialog.showModal()
  $('confirm-ok').focus()
  return new Promise((resolve) => {
    const keep = () => dialog.close('keep')
    const items = () => dialog.close('items')
    $('confirm-ok').addEventListener('click', keep)
    $('confirm-also').addEventListener('click', items)
    dialog.addEventListener('close', () => {
      $('confirm-ok').removeEventListener('click', keep)
      $('confirm-also').removeEventListener('click', items)
      $('confirm-also').hidden = true
      $('confirm-ok').className = 'btn danger-solid'
      dialog.classList.remove('roomy')
      const value = dialog.returnValue
      resolve(value === 'keep' || value === 'items' ? value : null)
    }, { once: true })
  })
}

/** Copy or link. Nothing is pre-selected: Enter does not pick either. */
function chooseMode({ title, text }) {
  $('file-mode-title').textContent = title
  $('file-mode-text').textContent = text
  const dialog = $('file-mode-dialog')
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise((resolve) => {
    const copy = () => dialog.close('copy')
    const link = () => dialog.close('link')
    $('file-mode-copy').addEventListener('click', copy)
    $('file-mode-link').addEventListener('click', link)
    dialog.addEventListener('close', () => {
      $('file-mode-copy').removeEventListener('click', copy)
      $('file-mode-link').removeEventListener('click', link)
      const value = dialog.returnValue
      resolve(value === 'copy' || value === 'link' ? value : null)
    }, { once: true })
  })
}

function askAboutCopies(items, copies) {
  const copyText = copies === 1 ? '1 stored PDF copy' : `${copies} stored PDF copies`
  $('copies-text').textContent = `Delete ${plural(items, 'reference')}? ${copyText} will be removed only if you ask. Linked original files are never deleted. Keeping the copies leaves them in zotlet’s files folder.`
  const dialog = $('copies-dialog')
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise((resolve) => {
    const keep = () => dialog.close('keep')
    const del = () => dialog.close('delete')
    $('copies-keep').addEventListener('click', keep)
    $('copies-delete').addEventListener('click', del)
    dialog.addEventListener('close', () => {
      $('copies-keep').removeEventListener('click', keep)
      $('copies-delete').removeEventListener('click', del)
      const value = dialog.returnValue
      resolve(value === 'keep' || value === 'delete' ? value : null)
    }, { once: true })
  })
}

function confirmMissing(file) {
  const where = file.path ? ` (${file.path})` : ''
  $('file-missing-text').textContent = file.mode === 'link'
    ? `“${file.filename}” cannot be found${where}. It may have been moved or renamed. Choose the file again to update the link. The original file is not deleted.`
    : `The stored copy “${file.filename}” cannot be found${where}. Choose a PDF to replace it.`
  const dialog = $('file-missing-dialog')
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise((resolve) => {
    const pick = () => dialog.close('pick')
    $('file-missing-pick').addEventListener('click', pick)
    dialog.addEventListener('close', () => {
      $('file-missing-pick').removeEventListener('click', pick)
      resolve(dialog.returnValue === 'pick')
    }, { once: true })
  })
}

async function uploadAttachment(file, itemId) {
  let res
  try {
    res = await fetch(`/api/files/attach?itemId=${encodeURIComponent(itemId)}&mode=copy`, {
      method: 'POST', body: file,
      headers: { 'Content-Type': 'application/pdf', 'X-Zotlet-Token': TOKEN, 'X-File-Name': encodeURIComponent(file.name) },
    })
  } catch { throw new Error('Cannot reach zotlet. Is the server still running?') }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

/** After a drop: copy uses the bytes already read; link asks the system chooser for a real path. */
async function keepDropped(file, itemId, mode) {
  if (!itemId || !mode) return null
  if (mode === 'copy') {
    await uploadAttachment(file, itemId)
    return 'A copy is stored with this reference.'
  }
  toast('Choose the original PDF in the file window zotlet just opened. The path from the drop is not used.')
  const chosen = await api('files/choose', { title: `Link “${file.name}”` })
  if (chosen.cancelled) return 'The PDF was not linked.'
  await api('files/attach', { itemId, mode: 'link', path: chosen.path })
  return 'Linked to the original file.'
}

async function addPdfTo(itemId) {
  const item = state.items.find((i) => i.id === itemId)
  const mode = await chooseMode({
    title: 'Add a PDF',
    text: `Add a PDF to “${plain(item?.title || 'this reference')}”. Store a copy, or only link to the original file? A linked file is never copied or deleted. This is asked every time.`,
  })
  if (!mode) return
  toast('Choose the PDF in the file window zotlet just opened.')
  try {
    const chosen = await api('files/choose', { title: 'Choose a PDF' })
    if (chosen.cancelled) return
    await api('files/attach', { itemId, mode, path: chosen.path })
    await refresh()
    toast(mode === 'copy' ? 'Stored a copy of the PDF' : 'Linked the PDF')
  } catch (error) { fail(error) }
}

async function attachDropped(itemId, pdfs) {
  const item = state.items.find((i) => i.id === itemId)
  const mode = await chooseMode({
    title: pdfs.length === 1 ? 'Add this PDF' : `Add ${pdfs.length} PDFs`,
    text: `Add ${pdfs.length === 1 ? 'this PDF' : 'these PDFs'} to “${plain(item?.title || 'this reference')}”. Store a copy, or only link to the original file? A linked file is never copied or deleted.`,
  })
  if (!mode) return
  let kept = 0
  for (const file of pdfs) {
    try {
      if (mode === 'copy') await uploadAttachment(file, itemId)
      else {
        toast('Choose the original PDF in the file window zotlet just opened.')
        const chosen = await api('files/choose', { title: `Link “${file.name}”` })
        if (chosen.cancelled) continue
        await api('files/attach', { itemId, mode: 'link', path: chosen.path })
      }
      kept++
    } catch (error) { fail(error) }
  }
  await refresh()
  if (kept) toast(mode === 'copy' ? (kept === 1 ? 'Stored 1 copy' : `Stored ${kept} copies`) : (kept === 1 ? 'Linked 1 PDF' : `Linked ${kept} PDFs`))
}

async function openSystemPdf(itemId) {
  try {
    const res = await api('files/open', { itemId })
    if (res.missing) {
      const again = await confirmMissing(res.file)
      if (again) await repick(res.file)
    }
  } catch (error) { fail(error) }
}

let ocrpWin = null
async function openInOcrp(itemId, fileId) {
  try {
    const res = await api('files/check', fileId ? { id: fileId } : { itemId })
    if (res.missing) {
      const again = await confirmMissing(res.file)
      if (again) await repick(res.file)
      return
    }
    const file = res.file
    let acked = false
    if (typeof BroadcastChannel === 'function') {
      const ch = new BroadcastChannel('zotlet-ocrp')
      try {
        acked = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(false), 80)
          ch.onmessage = (e) => {
            const d = e.data || {}
            if (d.type === 'ack' && d.id === file.id) { clearTimeout(timer); resolve(true) }
          }
          ch.postMessage({ type: 'open', id: file.id, filename: file.filename, mode: file.mode, token: TOKEN })
        })
      } finally { ch.close() }
    }
    if (acked) {
      if (ocrpWin && !ocrpWin.closed) ocrpWin.focus()
      return
    }
    ocrpWin = window.open(`/ocrp/#zotlet=${encodeURIComponent(file.id)}&mode=${encodeURIComponent(file.mode)}`, 'zotlet-ocrp')
    if (ocrpWin) ocrpWin.focus()
  } catch (error) { fail(error) }
}

async function repick(file) {
  toast('Choose the PDF in the file window zotlet just opened.')
  try {
    const chosen = await api('files/choose', { title: `Find “${file.filename}”` })
    if (chosen.cancelled) return
    await api('files/replace', { id: file.id, mode: file.mode, path: chosen.path })
    await refresh()
    toast(file.mode === 'copy' ? 'Replaced the stored copy' : 'Updated the link')
  } catch (error) { fail(error) }
}

async function setPrimaryFile(id) {
  try {
    await api('files/primary', { id })
    await refresh()
  } catch (error) { fail(error) }
}

async function detachFile(file) {
  const ok = await confirmAction({
    title: 'Remove PDF',
    confirm: 'Remove',
    text: file.mode === 'copy'
      ? `Remove “${file.filename}”? The copy stored by zotlet is deleted. A file you still have elsewhere is not.`
      : `Remove the link to “${file.filename}”? The original file is not deleted.`,
  })
  if (!ok) return
  try {
    await api('files/detach', { id: file.id })
    await refresh()
    toast(file.mode === 'copy' ? 'Removed the stored copy' : 'Removed the link')
  } catch (error) { fail(error) }
}

function openRowMenu(itemId, x, y) {
  closeMenus()
  const item = state.items.find((i) => i.id === itemId)
  const files = filesOf(itemId)
  const menu = $('row-menu')
  const itemBtn = (label, hint, onclick) => el('button', { type: 'button', role: 'menuitem', onclick: () => { closeMenus(); onclick() } },
    el('span', { class: 'truncate' }, label), hint ? el('span', { class: 'muted' }, hint) : null)
  const parts = []
  if (files.length) parts.push(itemBtn('Open PDF', null, () => openInOcrp(itemId)))
  parts.push(itemBtn('Add PDF…', null, () => addPdfTo(itemId)))
  if (files.length) {
    parts.push(flyout(`PDFs (${files.length})`, [
      ...files.map((file) => {
        const hint = !file.exists ? 'Missing' : file.primary ? 'Primary' : 'Make primary'
        return el('div', { class: 'pdf-line' },
          el('button', { type: 'button', class: 'pdf-name', title: file.exists ? (file.primary ? 'Open' : 'Make primary') : 'Choose the file again', onclick: () => {
            closeMenus()
            if (!file.exists) repick(file)
            else if (!file.primary) setPrimaryFile(file.id)
            else openInOcrp(itemId, file.id)
          } }, file.filename),
          el('span', { class: `hint${file.exists ? '' : ' missing'}` }, hint),
          el('button', { type: 'button', class: 'mini danger', onclick: () => { closeMenus(); detachFile(file) } }, 'Remove'))
      }),
      el('div', { class: 'sep' }),
      el('button', { type: 'button', role: 'menuitem', class: 'pdf-system', onclick: () => { closeMenus(); openSystemPdf(itemId) } }, 'Open in system reader'),
    ]))
  }
  parts.push(el('div', { class: 'sep' }))
  const ids = state.selected.has(itemId) ? [...state.selected] : [itemId]
  if (state.projects.length) {
    parts.push(flyout('Add to topic', topicMenuItems(ids, { includeNew: true })))
    parts.push(el('div', { class: 'sep' }))
  }
  if (currentProject() && ids.some((id) => currentProject().itemIds.includes(id))) {
    parts.push(itemBtn(`Remove from ${currentProject().name}`, null, () => $('btn-remove-from').click()))
  }
  parts.push(itemBtn('Edit', null, () => openRefDialog(item)))
  const n = state.selected.has(itemId) ? state.selected.size : 1
  parts.push(itemBtn(n > 1 ? `Delete ${n}` : 'Delete', null, () => deleteSelected()))
  menu.replaceChildren(...parts)
  placeMenu(menu, pointOf(x, y))
}

$('btn-edit').addEventListener('click', () => {
  if (state.selected.size !== 1) return
  openRefDialog(state.items.find((i) => state.selected.has(i.id)))
})
$('btn-add-pdf').addEventListener('click', () => {
  if (state.selected.size !== 1) return
  addPdfTo([...state.selected][0])
})
document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest('#rows .row') && !e.target.closest('#row-menu')) closeMenus()
})
$('rows').addEventListener('scroll', () => { if (!$('row-menu').hidden) closeMenus() }, { passive: true })

// ---------- add / edit reference ----------

let editing = null // item being edited, or null when adding

function setTab(name) {
  for (const b of $('ref-tabs').children) b.classList.toggle('active', b.dataset.tab === name)
  for (const p of $('ref-dialog').querySelectorAll('[data-panel]')) p.hidden = p.dataset.panel !== name
  const focus = name === 'import' ? $('import-text') : $('manual-form').elements.title
  setTimeout(() => focus.focus(), 0)
}
$('ref-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab) })

const dateToText = (d) => (d?.['date-parts']?.[0] || []).map((n, i) => (i ? String(n).padStart(2, '0') : String(n))).join('-') || d?.literal || ''
const namesToText = (names = []) => names.map((n) => (n.literal ? `{${n.literal}}`
  : [[n['non-dropping-particle'], n.family].filter(Boolean).join(' '), [n.given, n['dropping-particle']].filter(Boolean).join(' '), n.suffix].filter(Boolean).join(', '))).join('\n')

function textToNames(text) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
    const literal = /^\{(.+)\}$/.exec(line)
    if (literal) return { literal: literal[1].trim() }
    if (line.includes(',')) {
      const [family, given, suffix] = line.split(',').map((s) => s.trim())
      return Object.fromEntries(Object.entries({ family, given, suffix }).filter(([, v]) => v))
    }
    const parts = line.split(/\s+/)
    if (parts.length === 1) return { family: parts[0] }
    return { family: parts.pop(), given: parts.join(' ') }
  })
}
function textToDate(text) {
  const t = text.trim()
  if (!t) return null
  const m = /^(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?$/.exec(t)
  if (!m) throw new Error('Enter the date as YYYY, YYYY-MM or YYYY-MM-DD')
  const parts = [m[1], m[2], m[3]].filter(Boolean).map(Number)
  if (parts[1] && (parts[1] < 1 || parts[1] > 12)) throw new Error('The month must be between 1 and 12')
  if (parts[2] && (parts[2] < 1 || parts[2] > 31)) throw new Error('The day must be between 1 and 31')
  return { 'date-parts': [parts] }
}

const FORM_FIELDS = ['title', 'author', 'type', 'issued', 'container-title', 'volume', 'issue', 'page', 'DOI', 'PMID', 'publisher', 'URL', 'abstract']
function itemToForm(item = {}) {
  return Object.fromEntries(FORM_FIELDS.map((k) => [k,
    k === 'author' ? namesToText(item.author) : k === 'issued' ? dateToText(item.issued) : k === 'type' ? (item.type || 'article-journal') : String(item[k] ?? '')]))
}

function openRefDialog(item = null) {
  editing = item
  const dialog = $('ref-dialog'), form = $('manual-form')
  const project = currentProject()
  $('ref-dialog-title').textContent = item ? 'Edit reference' : 'Add references'
  $('ref-tabs').hidden = !!item
  $('manual-submit').textContent = item ? 'Save changes' : 'Add reference'
  $('manual-key').hidden = !item
  if (item) $('manual-key').replaceChildren('Citation key ', el('code', {}, item.id), ' — kept stable when you edit.')
  $('manual-hint').textContent = !item && project ? `Will also be added to “${project.name}”.` : ''
  $('import-target').hidden = !project
  $('import-target').textContent = project ? `Imported references will also be added to “${project.name}”.` : ''
  const values = itemToForm(item || {})
  // Unknown types (e.g. "review") are shown as-is instead of silently changing.
  const typeSelect = form.elements.type
  typeSelect.querySelector('[data-extra]')?.remove()
  if (![...typeSelect.options].some((o) => o.value === values.type)) typeSelect.append(el('option', { value: values.type, dataset: { extra: '1' } }, values.type))
  for (const k of FORM_FIELDS) form.elements[k].value = values[k]
  form.dataset.initial = JSON.stringify(values)
  showError(form, '')
  showError($('import-form'), '')
  if (!item) { $('import-text').value = ''; $('import-results').hidden = true; $('import-results').replaceChildren() }
  dialog.showModal()
  setTab(item ? 'manual' : 'import')
}
$('btn-new').addEventListener('click', () => openRefDialog())

$('manual-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.target, initial = JSON.parse(form.dataset.initial)
  showError(form, '')
  try {
    const values = Object.fromEntries(FORM_FIELDS.map((k) => [k, form.elements[k].value]))
    if (!values.title.trim()) { form.elements.title.focus(); throw new Error('A title is required') }
    // Only send what changed, so fields the form cannot represent survive an edit.
    const fields = {}
    for (const k of FORM_FIELDS) {
      if (editing && values[k] === initial[k]) continue
      fields[k] = k === 'author' ? textToNames(values[k]) : k === 'issued' ? textToDate(values[k]) : values[k].trim() || null
    }
    $('manual-submit').disabled = true
    if (editing) {
      if (Object.keys(fields).length) await api('items/update', { id: editing.id, fields })
      $('ref-dialog').close()
      await refresh()
      toast('Reference saved')
    } else {
      const result = await api('items/create', { fields, projectId: state.project || undefined })
      $('ref-dialog').close()
      await refresh()
      reveal(result.id)
      toast(`Added ${result.id}`)
    }
  } catch (error) { showError(form, error.message) }
  finally { $('manual-submit').disabled = false }
})

$('import-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const form = e.target, text = $('import-text').value
  showError(form, '')
  if (!text.trim()) { $('import-text').focus(); return showError(form, 'Paste at least one DOI or PMID, or reference text') }
  const list = $('import-results')
  list.hidden = false
  list.replaceChildren(el('li', { class: 'pending' }, el('span', { class: 'mark' }, '…'), el('span', { class: 'ident' }, 'Looking up'), el('span', { class: 'detail muted' }, 'Contacting doi.org / PubMed…')))
  $('import-submit').disabled = true
  try {
    const { results } = await api('import', { text, projectId: state.project || undefined })
    list.replaceChildren(...results.map((r) => el('li', { class: r.status === 'error' ? 'failed' : r.status },
      el('span', { class: 'mark' }, r.status === 'added' ? '✓' : r.status === 'duplicate' ? '•' : '✕'),
      el('span', { class: 'ident truncate', title: r.input }, r.input),
      el('span', { class: 'detail', title: r.title || r.message || '' },
        r.status === 'error' ? r.message : r.status === 'duplicate' ? `Already in library as ${r.id}` : plain(r.title)))))
    const added = results.filter((r) => r.status === 'added').length
    const dupes = results.filter((r) => r.status === 'duplicate').length
    const errors = results.length - added - dupes
    await refresh()
    const ok = results.filter((r) => r.status !== 'error').map((r) => r.id)
    if (ok.length) reveal(...ok)
    if (!errors) { $('import-text').value = '' }
    else { $('import-text').value = results.filter((r) => r.status === 'error').map((r) => r.input).join('\n') }
    if (!$('ref-dialog').open) toast([added && `Imported ${plural(added, 'reference')}`, dupes && `${dupes} already present`, errors && `${errors} failed`].filter(Boolean).join(' · '), errors && !added ? 'error' : '')
  } catch (error) {
    list.hidden = true
    showError(form, error.message)
  } finally { $('import-submit').disabled = false }
})
$('import-text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('import-form').requestSubmit() }
})

/** Select and scroll to freshly added rows. */
function reveal(...ids) {
  const visible = new Set(state.visible.map((i) => i.id))
  const shown = ids.filter((id) => visible.has(id))
  if (!shown.length) return
  state.selected = new Set(shown)
  state.anchor = shown[0]
  syncSelection()
  const row = [...$('rows').children].find((r) => r.dataset.id === shown[0])
  row?.scrollIntoView({ block: 'nearest' })
  for (const r of $('rows').children) if (state.selected.has(r.dataset.id)) r.classList.add('flash')
}

// ---------- sidebar width (drag the handle between the sidebar and the list, like svguest) ----------

const SIDEBAR_DEFAULT = 196, SIDEBAR_MIN = 140, SIDEBAR_MAX = 360
const sidebarResizer = $('sidebar-resizer'), layoutEl = document.querySelector('.layout')
function sidebarMax() { return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(window.innerWidth * 0.45))) }
function sidebarWidth() { return Math.round(document.querySelector('.sidebar').getBoundingClientRect().width) }
function setSidebarWidth(width, persist) {
  const w = Math.max(SIDEBAR_MIN, Math.min(sidebarMax(), Math.round(width)))
  layoutEl.style.setProperty('--sb-w', w + 'px')
  sidebarResizer.setAttribute('aria-valuenow', String(w))
  if (persist) store.set('zotlet-sidebar-w', String(w))
  return w
}
function resetSidebarWidth() {
  layoutEl.style.removeProperty('--sb-w')
  store.remove('zotlet-sidebar-w')
  sidebarResizer.setAttribute('aria-valuenow', String(SIDEBAR_DEFAULT))
}
(function initSidebarWidth() {
  const saved = Number(store.get('zotlet-sidebar-w'))
  if (saved >= SIDEBAR_MIN) setSidebarWidth(saved, false)
  let drag = null
  sidebarResizer.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    drag = { x: e.clientX, w: sidebarWidth() }
    sidebarResizer.setPointerCapture(e.pointerId)
    sidebarResizer.classList.add('dragging')
    document.body.classList.add('resizing')
    e.preventDefault()
  })
  sidebarResizer.addEventListener('pointermove', (e) => {
    if (drag) setSidebarWidth(drag.w + e.clientX - drag.x, true)
  })
  const stop = (e) => {
    if (!drag) return
    drag = null
    sidebarResizer.classList.remove('dragging')
    document.body.classList.remove('resizing')
    try { sidebarResizer.releasePointerCapture(e.pointerId) } catch { /* already released */ }
  }
  sidebarResizer.addEventListener('pointerup', stop)
  sidebarResizer.addEventListener('pointercancel', stop)
  sidebarResizer.addEventListener('dblclick', resetSidebarWidth)
  sidebarResizer.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      setSidebarWidth(sidebarWidth() + (e.key === 'ArrowRight' ? 10 : -10), true)
    } else if (e.key === 'Home') { e.preventDefault(); resetSidebarWidth() }
  })
})()
window.addEventListener('resize', () => {
  if (store.get('zotlet-sidebar-w') != null) setSidebarWidth(sidebarWidth(), false)
})

// ---------- theme ----------

/** The theme button in the top bar: light ↔ dark, kept in localStorage (theme.js applies it before paint). */
function applyTheme(theme, persist = true) {
  const dark = theme === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (persist) store.set('zotlet-theme', dark ? 'dark' : 'light')
  const button = $('btn-theme')
  if (button) {
    button.dataset.themeState = dark ? 'dark' : 'light'
    button.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme')
    button.title = dark ? 'Theme: dark · click for light' : 'Theme: light · click for dark'
  }
}
$('btn-theme').addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
})
applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light', false)

// ---------- about ----------

function aboutVersion() { return state.version ? `v${state.version}` : '' }
$('btn-about').addEventListener('click', () => {
  $('about-version').textContent = aboutVersion()
  const dialog = $('about-dialog')
  if (!dialog.open) dialog.showModal()
})
$('about-version').addEventListener('click', async () => {
  const text = `zotlet ${state.version || ''}`.trim(), button = $('about-version')
  try { await navigator.clipboard.writeText(text) } catch { return }
  button.textContent = 'Copied'; button.classList.add('hi')
  setTimeout(() => { button.textContent = aboutVersion(); button.classList.remove('hi') }, 1200)
})

// ---------- keyboard ----------

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return
  const typing = e.target.closest('input, textarea, select')
  if (e.key === 'Escape') {
    closeMenus()
    if (!typing && state.selected.size) { state.selected.clear(); syncSelection() }
    return
  }
  if (typing) return
  const mod = e.metaKey || e.ctrlKey
  if (e.key === '/' || (mod && e.key.toLowerCase() === 'f')) { e.preventDefault(); $('search').focus(); $('search').select() }
  else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); state.selected = new Set(state.visible.map((i) => i.id)); syncSelection() }
  else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected.size) { e.preventDefault(); deleteSelected() }
  else if (e.key === 'Enter' && state.selected.size === 1) { e.preventDefault(); openRefDialog(state.items.find((i) => state.selected.has(i.id))) }
  else if (!mod && e.key.toLowerCase() === 'n') { e.preventDefault(); openRefDialog() }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    const ids = state.visible.map((i) => i.id)
    if (!ids.length) return
    const current = state.cursor && ids.includes(state.cursor) ? ids.indexOf(state.cursor) : -1
    const next = Math.max(0, Math.min(ids.length - 1, current + (e.key === 'ArrowDown' ? 1 : -1)))
    select(ids[next], { range: e.shiftKey })
    ;[...$('rows').children][next]?.scrollIntoView({ block: 'nearest' })
  }
})

// A page left open across a restart still has the previous process's token. Ping compares the
// session that served this page with the one running now; API calls keep rejecting the old token.
let stale = false
function unsavedEdit() { return !!document.querySelector('dialog[open]') }
function serverLooksDifferent(ping) {
  if (PAGE_SESSION && ping.session && ping.session !== PAGE_SESSION) return true
  const shown = state.version || ''
  return !!(shown && ping.version && shown !== ping.version)
}
function showStaleBanner() {
  const banner = $('stale-banner')
  if (banner) banner.hidden = false
  if (stale) return
  stale = true
  if (unsavedEdit()) return
  const key = 'zotlet-stale-reload'
  try {
    if (sessionStorage.getItem(key) === PAGE_SESSION) return
    sessionStorage.setItem(key, PAGE_SESSION)
  } catch { /* private mode: reload once anyway */ }
  location.reload()
}
async function checkSession() {
  if (stale) return
  let ping
  try {
    const res = await fetch('/api/ping')
    if (!res.ok) return
    ping = await res.json()
  } catch { return }
  if (serverLooksDifferent(ping)) showStaleBanner()
}
$('stale-reload')?.addEventListener('click', () => location.reload())

// Pick up changes made elsewhere (CLI, another tab) when the window regains focus.
window.addEventListener('focus', () => {
  checkSession()
  if (!document.querySelector('dialog[open]')) refresh().catch((error) => { if (!stale) fail(error) })
})
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSession() })

checkSession()
refresh().catch(fail)
