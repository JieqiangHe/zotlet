// End-to-end checks in a real browser. Skipped automatically when Playwright is not installed.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fixture, fakeFetch, tempDir, makePdf, pdfObjects } from './helpers.js'
import { buildOrSkip, startInternet, javaServer, fakeDocument, httpCommand, unzip, unzipRaw } from './zotlet.js'

let playwright = null
try { playwright = createRequire(import.meta.url)('playwright') } catch { /* optional */ }
const SHOTS = process.env.ZOTLET_SCREENSHOTS // optional folder for screenshots
const skip = (!playwright && 'Playwright is not installed') || buildOrSkip()

const ELSEVIER = '10.1016/j.plaphy.2026.111729'
let server, browser, page, dir, chooseFile

// Serves Zotero's style index and one journal style; everything else goes to `next`.
const JOURNAL_STYLE = fs.readFileSync(new URL('./fixtures/dependent-style.csl', import.meta.url), 'utf8')
const styleNet = (next) => async (url, init) => {
  url = String(url)
  if (String(url) === 'https://www.zotero.org/styles-files/styles.json') {
    return Response.json([
      { title: 'Plant Physiology and Biochemistry', name: 'plant-physiology-and-biochemistry', dependent: 1, categories: { format: 'author-date', fields: ['botany'] }, updated: '2018-02-16' },
      { title: 'Nature', name: 'nature', dependent: 0, categories: { format: 'numeric', fields: ['science'] } },
    ])
  }
  if (String(url) === 'https://www.zotero.org/styles/plant-physiology-and-biochemistry') return new Response(JOURNAL_STYLE)
  if (String(url) === 'https://www.zotero.org/styles/elsevier-harvard') return new Response(fs.readFileSync(new URL('./fixtures/styles/elsevier-harvard.csl', import.meta.url), 'utf8'))
  return next(url, init)
}
let internet
/** The library as the server sees it. */
const snapshot = async () => (await fetch(new URL('api/state', server.url), { headers: { 'X-Zotlet-Token': server.token } })).json()

before(async () => {
  if (skip) return
  dir = path.join(tempDir(), '.zotlet')
  fs.mkdirSync(dir)
  const items = [
    { id: 'olsen2023', type: 'article-journal', title: 'CRISPR screens in <i>Zea mays</i> reveal new regulators', author: [{ family: 'Olsen', given: 'Kai' }, { family: 'Ng', given: 'Mei' }], 'container-title': 'Nature Plants', issued: { 'date-parts': [[2023, 5]] }, DOI: '10.1038/s41477-023-0001-1' },
    { id: 'mcelreath2020', type: 'book', title: 'Statistical Rethinking', author: [{ family: 'McElreath', given: 'Richard' }], publisher: 'CRC Press', issued: { 'date-parts': [[2020]] } },
  ]
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(items))
  fs.writeFileSync(path.join(dir, 'web-state.json'), JSON.stringify({ version: 1, projects: [],
    added: { olsen2023: '2026-11-01T09:00:00.000Z', mcelreath2020: '2026-11-02T09:00:00.000Z' } }))
  internet = await startInternet(styleNet(fakeFetch({ dois: { [ELSEVIER]: fixture('elsevier-crossref.json') }, pmids: { 31452104: fixture('pubmed.json') } })))
  chooseFile = path.join(dir, 'choose.txt')
  fs.writeFileSync(chooseFile, 'cancel\n')
  server = await javaServer(dir, { fetchBase: internet.base, env: { ZOTLET_CHOOSE_FILE: chooseFile } })
  const chrome = process.env.ZOTLET_CHROME
  browser = await playwright.chromium.launch(chrome ? { executablePath: chrome, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {})
  const context = await browser.newContext({ viewport: { width: 1280, height: 760 }, acceptDownloads: true })
  page = await context.newPage()
  page.errors = []
  page.on('pageerror', (e) => page.errors.push(e))
  await page.goto(server.url)
  await page.waitForSelector('.rows .row')
})
after(async () => {
  await browser?.close()
  server?.close()
  internet?.close()
  if (page) assert.deepEqual(page.errors.map(String), [])
})

const shot = async (name) => {
  if (!SHOTS) return
  fs.mkdirSync(SHOTS, { recursive: true })
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}
const rowTitles = () => page.$$eval('.rows .row .cell.title', (cells) => cells.map((c) => c.textContent))
// Locator polling, not page.waitForFunction: zotlet's CSP forbids eval, which some browsers apply to that helper.
async function until(check) {
  const start = Date.now()
  while (Date.now() - start < 5000) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  assert.fail('timed out')
}
const rowCount = (n) => until(async () => (await page.locator('.rows .row').count()) === n)

/** HTML5 drag of a topic row. `drop: false` is Chrome swallowing drop after a real mouse release. */
async function dragTopic(page, fromName, toName, { drop = true, ratio = 0.5 } = {}) {
  return page.evaluate(({ fromName, toName, drop, ratio }) => {
    const label = (n) => (n.querySelector('.nav-name') || n).textContent
    const src = [...document.querySelectorAll('#project-list .nav-item')].find((n) => label(n) === fromName)
    const dst = [...document.querySelectorAll('.nav-item')].find((n) => label(n).includes(toName))
    const rect = dst.getBoundingClientRect()
    const x = rect.left + Math.min(40, rect.width / 2)
    const y = rect.top + rect.height * ratio
    const dt = new DataTransfer()
    const fire = (el, type) => {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y })
      el.dispatchEvent(ev)
      return ev.defaultPrevented
    }
    fire(src, 'dragstart')
    const enterPrevented = fire(dst, 'dragenter')
    fire(dst, 'dragover')
    if (drop) fire(dst, 'drop')
    fire(src, 'dragend')
    return { enterPrevented }
  }, { fromName, toName, drop, ratio })
}

/** The move notice is on screen, not merely written into a hidden toast node. */
async function movedToast(page, text) {
  await until(async () => page.evaluate((text) => {
    const t = document.getElementById('toast')
    const r = t.getBoundingClientRect()
    const cs = getComputedStyle(t)
    return t.matches(':popover-open') && !t.hidden && r.height > 8 && r.width > 8 && Number(cs.opacity) > 0.9 && (t.textContent || '').includes(text)
  }, text))
}

test('library loads with the top bar in the required order', { skip }, async () => {
  const order = await page.$$eval('.topbar .tbtn, .topbar .search', (nodes) => nodes.map((n) => n.id || n.className))
  assert.deepEqual(order, ['btn-new', 'btn-styles', 'btn-export', 'btn-about', 'search', 'btn-github', 'btn-theme'])
  // A compact 32px menu bar (svguest's #mMenuBar): flat 24px buttons on the left, the 16px logo.
  const flat = await page.$$eval('.topbar .tbtn', (bs) => bs.map((b) => Math.round(b.getBoundingClientRect().height)))
  assert.equal(flat.length, 6, 'Add references, Styles, Export, About, GitHub, theme') && assert.ok(flat.every((h) => h === 24), `flat buttons 24px: ${JSON.stringify(flat)}`)
  const brand = await page.$eval('.brand', (n) => { const r = n.getBoundingClientRect(); const svg = n.querySelector('svg').getBoundingClientRect(); return { w: r.width, h: svg.height, svg: !!n.querySelector('svg'), label: n.getAttribute('aria-label') } })
  assert.ok(brand.svg && brand.w > 20 && Math.abs(brand.h - 16) <= 1 && brand.label === 'zotlet', `the zotlet logo lockup sits in the top bar at 16px: ${JSON.stringify(brand)}`)
  assert.equal(await page.getAttribute('#btn-github', 'href'), 'https://github.com/JieqiangHe/zotlet')
  assert.equal(await page.getAttribute('#btn-github', 'target'), '_blank')
  assert.equal(await page.getAttribute('#btn-github', 'rel'), 'noopener')
  const box = (sel) => page.$eval(sel, (n) => n.getBoundingClientRect().toJSON())
  const [topbar, panel, sidebar, search, aboutBtn, github, theme] = await Promise.all(['.topbar', '.panel', '.sidebar', '.search', '#btn-about', '#btn-github', '#btn-theme'].map(box))
  assert.equal(Math.round(topbar.height), 32)
  assert.ok(search.left > aboutBtn.right, 'the search field is pushed right of the menu buttons')
  assert.ok(github.left >= search.right && theme.left >= github.right, 'GitHub and the theme button are to the right of the search field')
  assert.ok(topbar.right - theme.right <= 8, `the theme button ends at the right edge: ${topbar.right - theme.right}`)
  assert.equal((await page.$$('.statusbar, #style-select, #btn-bib')).length, 0, 'removed for simplicity')
  assert.equal((await rowTitles()).length, 2)
  assert.equal(await page.textContent('#count-all'), '2')
  const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  assert.equal(await page.$('.app-foot, #app-version'), null, 'the bottom version bar is gone')
  // Seamless panes: the panel touches the sidebar's right edge and the bottom of the window.
  assert.ok(Math.abs(panel.left - sidebar.right) <= 1, `panel ${panel.left} vs sidebar ${sidebar.right}`)
  assert.ok(Math.abs(panel.bottom - (await page.evaluate(() => window.innerHeight))) <= 1, `the panel reaches the bottom, no blank strip: ${panel.bottom}`)
  await page.click('#btn-about')
  await page.waitForSelector('#about-dialog[open]')
  const aboutText = await page.textContent('#about-dialog')
  assert.match(aboutText, new RegExp(version.replace(/\./g, '\\.')))
  assert.match(aboutText, /reference manager and PDF reader/)
  assert.match(aboutText, /ocrp \(GPL 3\+\)/)
  assert.match(aboutText, /pdf\.js \(Apache 2\.0\)/)
  assert.equal(await page.getAttribute('#about-dialog .ab-links a', 'href'), 'https://github.com/JieqiangHe/zotlet')
  await assertDialogLaidOut('#about-dialog')
  await page.keyboard.press('Escape')
  await page.waitForSelector('#about-dialog', { state: 'hidden' })
  await shot('01-library')
})

test('the sidebar resizes by dragging its edge and remembers the width', { skip }, async () => {
  const width = () => page.$eval('.sidebar', (n) => n.getBoundingClientRect().width)
  const before = await width()
  const box = await page.locator('#sidebar-resizer').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 })
  await page.mouse.up()
  const after = await width()
  assert.ok(Math.abs(after - (before + 60)) <= 2, `drag +60: ${before} → ${after}`)
  const [panelLeft, sidebarRight] = await page.evaluate(() => [document.querySelector('.panel').getBoundingClientRect().left, document.querySelector('.sidebar').getBoundingClientRect().right])
  assert.ok(Math.abs(panelLeft - sidebarRight) <= 1, 'the list follows the sidebar edge')
  await page.reload()
  await page.waitForSelector('.rows .row')
  assert.ok(Math.abs((await width()) - after) <= 1, 'the width is remembered after a reload')
  await page.locator('#sidebar-resizer').dblclick()
  assert.ok(Math.abs((await width()) - before) <= 1, 'double-click resets the width')
  assert.equal(await page.evaluate(() => localStorage.getItem('zotlet-sidebar-w')), null)
})

test('table columns resize by dragging the header dividers, remember, and reset', { skip }, async () => {
  await page.setViewportSize({ width: 1280, height: 760 })
  await page.reload()
  await page.waitForSelector('.rows .row')
  const widths = () => page.evaluate(() => {
    const head = [...document.querySelector('.row.head').querySelectorAll('.cell.sort')].map((n) => n.getBoundingClientRect().width)
    const row = [...document.querySelector('.rows .row').children].slice(1).map((n) => n.getBoundingClientRect().width)
    const rights = (() => {
      const hs = [...document.querySelectorAll('.row.head .cell.sort')].map((n) => n.getBoundingClientRect().right)
      const rs = [...document.querySelector('.rows .row').children].slice(1).map((n) => n.getBoundingClientRect().right)
      return hs.map((v, i) => Math.abs(v - rs[i]))
    })()
    return { head, row, rights }
  })
  const resizer = (i) => page.locator('.col-resizer').nth(i)
  assert.equal(await page.locator('#col-resizers').isVisible(), true)
  assert.equal(await page.locator('.col-resizer:visible').count(), 4, 'one divider between each pair of the five columns')
  const sortBefore = await page.evaluate(() => localStorage.getItem('zotlet-sort'))
  const activeBefore = await page.$$eval('.row.head .cell.sort.active', (n) => n.length)

  // Authors | Year (handle 1) dragged 90px right: Authors grows 90, Year gives down to its 44px
  // minimum and Journal gives the rest; Title and Added do not move (cascade).
  const before = await widths()
  const box = await (await resizer(1).boundingBox())
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  const after = await widths()
  assert.ok(Math.abs(after.head[1] - (before.head[1] + 90)) <= 2, `Authors grew 90: ${before.head[1]} → ${after.head[1]}`)
  assert.ok(Math.abs(after.head[2] - 44) <= 1, `Year stops at its minimum: ${after.head[2]}`)
  const journalGave = 90 - (before.head[2] - 44)
  assert.ok(Math.abs(after.head[3] - (before.head[3] - journalGave)) <= 2, `Journal gave the rest: ${before.head[3]} → ${after.head[3]}`)
  assert.ok(Math.abs(after.head[4] - before.head[4]) <= 1, 'Added is untouched')
  assert.ok(Math.abs(after.head[0] - before.head[0]) <= 1, 'Title is untouched')
  for (let k = 0; k < 5; k++) assert.ok(Math.abs(after.head[k] - after.row[k]) <= 1, `header and row column ${k} match`)
  assert.ok(after.rights.every((d) => d <= 1), `right edges line up: ${JSON.stringify(after.rights)}`)
  const dragged = await (await resizer(1).boundingBox())
  assert.ok(Math.abs((dragged.x - box.x) - 90) <= 2, 'the divider follows the pointer 1:1')
  assert.equal(await page.evaluate(() => localStorage.getItem('zotlet-sort')), sortBefore, 'dragging does not sort')
  assert.equal(await page.$$eval('.row.head .cell.sort.active', (n) => n.length), activeBefore)

  // Title | Authors (handle 0) dragged 40px right: Title takes 40 from Authors.
  const box0 = await (await resizer(0).boundingBox())
  await page.mouse.move(box0.x + box0.width / 2, box0.y + box0.height / 2)
  await page.mouse.down()
  await page.mouse.move(box0.x + box0.width / 2 + 40, box0.y + box0.height / 2, { steps: 4 })
  await page.mouse.up()
  const after2 = await widths()
  assert.ok(Math.abs(after2.head[0] - (after.head[0] + 40)) <= 2, `Title grew 40: ${after.head[0]} → ${after2.head[0]}`)
  assert.ok(Math.abs(after2.head[1] - (after.head[1] - 40)) <= 2, `Authors gave 40: ${after.head[1]} → ${after2.head[1]}`)
  assert.ok(`${await page.evaluate(() => localStorage.getItem('zotlet-cols'))}`.includes('"title"'), 'the shares are stored')

  // Reload: the custom widths come back from localStorage.
  await page.reload()
  await page.waitForSelector('.rows .row')
  const restored = await widths()
  for (let k = 0; k < 5; k++) assert.ok(Math.abs(restored.head[k] - after2.head[k]) <= 1, `column ${k} restored after reload`)
  assert.equal(await page.locator('.col-resizer:visible').count(), 4)

  // Narrow window with custom widths: no horizontal overflow, dividers follow the hidden Journal column.
  await page.setViewportSize({ width: 700, height: 600 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 0), 'no horizontal overflow at 700px with custom widths')
  await until(async () => (await page.locator('.col-resizer:visible').count()) === 3)
  await page.setViewportSize({ width: 1280, height: 760 })
  await until(async () => (await page.locator('.col-resizer:visible').count()) === 4)

  // Double-click resets to the default widths and clears the stored value.
  const db = await resizer(1).boundingBox()
  await page.mouse.dblclick(db.x + db.width / 2, db.y + db.height / 2)
  assert.equal(await page.evaluate(() => localStorage.getItem('zotlet-cols')), null)
  const reset = await widths()
  assert.ok(Math.abs(reset.head[1] - before.head[1]) <= 1 && Math.abs(reset.head[2] - before.head[2]) <= 1 && Math.abs(reset.head[3] - before.head[3]) <= 1, `default widths restored: ${reset.head}`)

  // Header buttons (Year included) still sort after the reset.
  await page.click('.cell.sort[data-sort="year"]')
  assert.equal(await page.textContent('.cell.sort[data-sort="year"] .arrow'), '▼')
  await page.click('.cell.sort[data-sort="year"]')
  await page.click('.cell.sort[data-sort="year"]')
  assert.equal(await page.textContent('.cell.sort[data-sort="year"] .arrow'), '', 'back to the default order')
})

test('DOI / PMID import from the New dialog', { skip }, async () => {
  await page.click('#btn-new')
  await page.fill('#import-text', `${ELSEVIER}\nPMID 31452104\nbogus`)
  await page.click('#import-submit')
  await page.waitForSelector('#import-results li.added')
  const statuses = await page.$$eval('#import-results li', (lis) => lis.map((li) => li.className))
  assert.deepEqual(statuses, ['added', 'added', 'failed'])
  await shot('02-import')
  await page.click('#ref-dialog .dialog-head [data-close]')
  await rowCount(4)
  assert.ok((await rowTitles()).some((t) => t.includes('Arabidopsis')))
})

test('project buttons: create, add references, rename, remove', { skip }, async () => {
  await page.click('#project-new')
  await page.fill('#name-input', 'Drought review')
  await page.click('#name-submit')
  await page.waitForSelector('#project-list .nav-item.active')
  assert.equal(await page.textContent('#view-title'), 'Drought review')
  assert.ok(await page.isVisible('#empty'))
  await shot('03-empty-project')

  await page.click('.nav-item[data-project=""]')
  await rowCount(4)
  await page.click('.rows .row >> nth=0')
  await page.click('.rows .row >> nth=1', { modifiers: ['Shift'] })
  assert.equal(await page.textContent('#selection-count'), '2 selected')
  await shot('04-selection')
  await page.click('#btn-add-to')
  await page.click('#add-to-menu button:has-text("Drought review")')
  await page.waitForSelector('#project-list .nav-item .count:text-is("2")')

  await page.click('#project-list .nav-item')
  await rowCount(2)

  await page.click('#project-rename')
  await page.fill('#name-input', 'Drought & heat review')
  await page.click('#name-submit')
  await page.waitForSelector('#project-list .nav-item:has-text("Drought & heat review")')

  await page.click('.rows .row >> nth=0')
  await page.click('#btn-remove-from')
  await rowCount(1)
  assert.equal(await page.textContent('#count-all'), '4')
  await shot('05-project')
})

test('export: the dialog offers PDFs, off by default, and downloads the topic zip', { skip }, async () => {
  await page.click('#btn-export')
  await page.waitForSelector('#export-dialog[open]')
  assert.equal(await page.isChecked('#export-pdfs'), false)
  assert.match(await page.textContent('#export-dialog'), /Include PDFs/)
  assert.match(await page.textContent('#export-text'), /Drought/)
  await assertDialogLaidOut('#export-dialog')
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-download')])
  assert.equal(download.suggestedFilename(), 'Drought & heat review.zip')
  const zip = fs.readFileSync(await download.path())
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'a zip file')
  const names = zip.toString('latin1')
  for (const ext of ['ris', 'json', 'bib']) assert.ok(names.includes(`Drought & heat review.${ext}`), ext)
  const unpacked = unzip(zip)
  assert.equal(unpacked['README.txt'].includes('\r\nPDFs\r\n'), false, 'the default export does not add a PDF section')
  assert.equal(Object.keys(unpacked).some((name) => name.endsWith('.pdf')), false)
  assert.match(await page.getAttribute('#btn-export', 'title'), /topic “Drought & heat review”/)
})

test('deleting a project keeps its references in the library', { skip }, async () => {
  await page.click('#project-delete')
  await page.click('#confirm-ok')
  await page.waitForSelector('#projects-empty:not([hidden])')
  assert.equal(await page.textContent('#view-title'), 'All references')
  await rowCount(4)
  assert.ok(await page.isDisabled('#project-rename'))
})

test('double-click edits a reference and keeps its key', { skip }, async () => {
  await page.dblclick('.rows .row:has-text("Statistical Rethinking") .cell.title')
  await page.fill('#manual-form [name="title"]', 'Statistical Rethinking (2nd ed.)')
  await page.click('#manual-submit')
  await page.waitForSelector('.rows .row:has-text("2nd ed.")')
  const lib = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'))
  assert.equal(lib.find((i) => i.id === 'mcelreath2020').title, 'Statistical Rethinking (2nd ed.)')
})

test('search filters the list and shows an empty state', { skip }, async () => {
  await page.fill('#search', 'zea')
  await rowCount(1)
  await page.fill('#search', 'no such thing')
  await page.waitForSelector('#empty:not([hidden])')
  await shot('07-no-match')
  await page.click('#empty button')
  await rowCount(4)
  assert.equal(await page.inputValue('#search'), '')
  // The clear button appears while there is text, and Esc / the button clear it.
  assert.ok(await page.isHidden('#search-clear'))
  await page.fill('#search', 'zea')
  await rowCount(1)
  await shot('07b-search-typed')
  await page.click('#search-clear')
  await rowCount(4)
  assert.ok(await page.isHidden('#search-clear'))
  assert.equal(await page.getAttribute('#search', 'placeholder'), 'Search all references…')
})

test('dark mode switch persists across reloads', { skip }, async () => {
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme)
  const start = await theme()
  assert.equal(await page.getAttribute('#btn-theme', 'data-theme-state'), start)
  await page.click('#btn-theme')
  const flipped = await theme()
  assert.notEqual(flipped, start)
  assert.equal(await page.getAttribute('#btn-theme', 'data-theme-state'), flipped)
  assert.equal(await page.getAttribute('#btn-theme', 'title'), flipped === 'dark' ? 'Theme: dark · click for light' : 'Theme: light · click for dark')
  await page.reload()
  await page.waitForSelector('.rows .row')
  assert.equal(await theme(), flipped)
  assert.equal(await page.getAttribute('#btn-theme', 'data-theme-state'), flipped, 'the button shows the stored theme after a reload')
  if (flipped !== 'dark') await page.click('#btn-theme')
  await shot('08-dark')
  await page.click('#btn-new')
  await page.click('[data-tab="manual"]')
  await shot('09-dark-manual')
  await page.keyboard.press('Escape')
})

// Regression: dialog bodies once collapsed to 0px in Safari, clipping the form and its buttons.
async function assertDialogLaidOut(selector) {
  const problems = await page.evaluate((selector) => {
    const dialog = document.querySelector(selector)
    const box = dialog.getBoundingClientRect()
    const out = []
    for (const body of dialog.querySelectorAll('.dialog-body')) {
      if (body.closest('[hidden]')) continue
      if (body.clientHeight < 40) out.push(`body height ${body.clientHeight}`)
    }
    for (const el of dialog.querySelectorAll('button, textarea, input, select')) {
      if (el.closest('[hidden]') || el.closest('details:not([open])')) continue
      const r = el.getBoundingClientRect()
      if (!r.width || !r.height) continue
      if (el.closest('.dialog-body')?.scrollHeight > el.closest('.dialog-body')?.clientHeight) continue // scrollable: may be off-screen
      if (r.top < box.top - 1 || r.bottom > box.bottom + 1) out.push(`${el.tagName}#${el.id || el.name || el.textContent.trim()} outside dialog`)
    }
    return out
  }, selector)
  assert.deepEqual(problems, [], selector)
}

test('every dialog lays out its body and buttons inside the box', { skip }, async () => {
  for (const viewport of [{ width: 1280, height: 760 }, { width: 900, height: 420 }]) {
    await page.setViewportSize(viewport)
    await page.click('#btn-new')
    await assertDialogLaidOut('#ref-dialog')
    assert.ok(await page.isVisible('#import-submit'))
    await page.click('[data-tab="manual"]')
    await assertDialogLaidOut('#ref-dialog')
    await page.click('#ref-dialog .dialog-head [data-close]')

    await page.click('#btn-styles')
    await page.waitForSelector('#styles-dialog[open]')
    await assertDialogLaidOut('#styles-dialog')
    await page.click('#styles-dialog .dialog-foot .primary')

    await page.click('#project-new')
    await assertDialogLaidOut('#name-dialog')
    await page.keyboard.press('Escape')

    await page.click('#btn-about')
    await page.waitForSelector('#about-dialog[open]')
    await assertDialogLaidOut('#about-dialog')
    await page.keyboard.press('Escape')
    await page.waitForSelector('#about-dialog', { state: 'hidden' })
  }
  await page.setViewportSize({ width: 1280, height: 760 })
  await page.click('#btn-new')
  await shot('11-import-dialog')
  await page.click('[data-tab="manual"]')
  await shot('12-manual-dialog')
  await page.keyboard.press('Escape')
})

test('narrow window: no horizontal overflow', { skip }, async () => {
  await page.setViewportSize({ width: 700, height: 600 })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  assert.ok(overflow <= 0, `horizontal overflow ${overflow}px`)
  await shot('10-narrow')
  await page.setViewportSize({ width: 1280, height: 760 })
})

const nextPicker = async () => {
  for (let k = 0; !server.opened.length; k++) {
    if (k > 3000) throw new Error('the picker was never opened')
    await new Promise((r) => setTimeout(r, 10))
  }
  return server.opened.shift()
}

test('citation picker (opened by Word / WPS): search, select, insert; style picker', { skip }, async () => {
  const { items } = await snapshot()
  // A word processor asks for a citation over the HTTP citing protocol (23119); zotlet opens the browser picker (ZOTLET_PICKER=web).
  const doc = fakeDocument()
  const done = httpCommand(server, doc, 'addEditCitation')
  const picker = await page.context().newPage()
  picker.on('pageerror', (e) => page.errors.push(e))
  await picker.goto(await nextPicker())
  await picker.waitForSelector('#pick-rows .row')
  assert.equal(await picker.$$eval('#pick-rows .row', (rows) => rows.length), items.length)
  await picker.fill('#pick-search', 'rethinking')
  await until(async () => (await picker.locator('#pick-rows .row').count()) === 1)
  const picked = await picker.getAttribute('#pick-rows .row', 'data-id')
  // The picker has no page / prefix / suffix fields any more (removed).
  assert.equal(await picker.locator('#pick-locator').count(), 0, 'no locator line')
  assert.equal(await picker.locator('#pick-more').count(), 0, 'no … button')
  await picker.click('#pick-rows .row')
  assert.equal(await picker.isDisabled('#pick-ok'), false)
  await picker.fill('#pick-search', '')
  await picker.selectOption('#pick-style', 'cell')
  if (SHOTS) await picker.screenshot({ path: path.join(SHOTS, '20-picker.png') })
  await picker.setViewportSize({ width: 700, height: 600 })
  assert.ok(await picker.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no horizontal overflow')
  if (SHOTS) await picker.screenshot({ path: path.join(SHOTS, '21-picker-narrow.png') })
  await picker.keyboard.press('Enter')
  await done
  assert.equal(doc.fields.length, 1, 'the citation was inserted')
  const citeItems = JSON.parse(doc.fields[0].code.slice(doc.fields[0].code.indexOf('{'))).citationItems
  assert.deepEqual(citeItems.map((c) => c.id), [picked])
  assert.equal(citeItems[0].locator, undefined, 'a new citation carries no locator')
  assert.match(doc.data, /styles\/cell/)
  await picker.waitForSelector('#pick-message:not([hidden])')
  await picker.close().catch(() => {})

  // Editing a citation that already has a page keeps it: the picker no longer edits page / prefix / suffix.
  const editing = fakeDocument()
  editing.fields.push({ id: 'f1', code: `ITEM CSL_CITATION ${JSON.stringify({ citationID: 'abcd1234', properties: {}, citationItems: [
    { id: picked, locator: '7', label: 'page', prefix: 'see', suffix: 'for details', itemData: { id: picked, title: 'Statistical Rethinking', author: [{ family: 'McElreath', given: 'Richard' }], issued: { 'date-parts': [[2020]] } } }] })}`, text: '(McElreath, 2020, p. 7)' })
  editing.cursor = 'f1'
  const editDone = httpCommand(server, editing, 'addEditCitation')
  const editPage = await page.context().newPage()
  await editPage.goto(await nextPicker())
  await editPage.waitForSelector('#pick-rows .row.selected')
  assert.equal(await editPage.locator('#pick-locator').count(), 0)
  const again = editPage.locator(`#pick-rows .row[data-id="${picked}"]`)
  await again.click()
  assert.equal(await editPage.isDisabled('#pick-ok'), true)
  await again.click()
  await editPage.click('#pick-ok')
  await editDone
  const editedItems = JSON.parse(editing.fields[0].code.slice(editing.fields[0].code.indexOf('{'))).citationItems
  assert.deepEqual([editedItems[0].locator, editedItems[0].label, editedItems[0].prefix, editedItems[0].suffix], ['7', 'page', 'see', 'for details'], 'reselecting preserves all modifiers')
  await editPage.close().catch(() => {})

  const prefs = fakeDocument()
  const styleDone = httpCommand(server, prefs, 'setDocPrefs')
  const stylePage = await page.context().newPage()
  await stylePage.goto(await nextPicker())
  await stylePage.waitForSelector('#pick-rows .row.selected')
  await stylePage.click('#pick-rows .row:nth-child(2)')
  if (SHOTS) await stylePage.screenshot({ path: path.join(SHOTS, '22-style-picker.png') })
  await stylePage.click('#pick-ok')
  await styleDone
  assert.match(prefs.data, /styles\/science/)
  await stylePage.close().catch(() => {})

  // Closing the tab without answering cancels the request.
  const untouched = fakeDocument()
  const closed = httpCommand(server, untouched, 'addEditCitation')
  const gone = await page.context().newPage()
  await gone.goto(await nextPicker())
  await gone.waitForSelector('#pick-rows .row')
  await gone.close({ runBeforeUnload: true })
  await closed
  assert.deepEqual([untouched.fields.length, untouched.completed], [0, 1])
})

test('styles: search the repository, install a journal style, remove it', { skip }, async () => {
  await page.setViewportSize({ width: 1280, height: 760 })
  await page.click('#btn-styles')
  await page.waitForSelector('#styles-dialog[open] #style-results li')
  await page.fill('#style-query', 'plant physiology')
  await until(async () => (await page.locator('#style-results li').count()) === 1)
  await assertDialogLaidOut('#styles-dialog')
  await shot('30-styles-search')
  await page.click('#style-results li button:has-text("Install")')
  await page.waitForSelector('#style-results li .badge')
  await page.click('#styles-tabs [data-tab="installed"]')
  const row = '#style-installed li:has-text("Plant Physiology and Biochemistry")'
  assert.match(await page.textContent(row), /uses Elsevier Harvard/)
  await assertDialogLaidOut('#styles-dialog')
  await shot('31-styles-installed')
  await page.click(`${row} button:has-text("Remove")`)
  await until(async () => !/Plant Physiology and Biochemistry/.test(await page.locator('#style-installed').innerText()))
  await page.keyboard.press('Escape')
})

async function dropPdf(selector, name, bytes) {
  const dataTransfer = await page.evaluateHandle(({ name, data }) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type: 'application/pdf' }))
    return dt
  }, { name, data: bytes.toString('base64') })
  await page.dispatchEvent(selector, 'dragenter', { dataTransfer })
  await page.dispatchEvent(selector, 'dragover', { dataTransfer })
  return dataTransfer
}

test('drop PDFs: the DOI is read and the reference imported; type a DOI when none is found', { skip }, async () => {
  await page.setViewportSize({ width: 1280, height: 760 })
  await page.click('.nav-item[data-project=""]')
  const before = (await snapshot()).items.length
  const article = makePdf({ pages: ['[(Plant Physiology and Biochemistry)-300(https://doi.org/10.1016/j.plaphy.2026.111729)]TJ'] })
  const dt = await dropPdf('.table', 'elsevier.pdf', article)
  assert.ok(await page.isVisible('#drop-hint'))
  await shot('40-pdf-drop-hint')
  await page.dispatchEvent('.table', 'drop', { dataTransfer: dt })
  await page.waitForSelector('#pdf-results li.warn')  // a drop is stored as a copy; nothing is asked
  assert.match(await page.textContent('#pdf-results li'), /Already in your library: .*10\.1016\/j\.plaphy\.2026\.111729/)
  await page.waitForSelector('.rows .row[data-has-pdf="1"]')
  assert.ok(await page.isHidden('#drop-hint'))

  // No DOI in the file: type it in the result row.
  const dt2 = await dropPdf('.table', 'notes.pdf', makePdf({ pages: ['(Lab notes without an identifier)Tj'] }))
  await page.dispatchEvent('.table', 'drop', { dataTransfer: dt2 })
  await page.waitForSelector('#pdf-results li.bad')
  assert.match(await page.textContent('#pdf-results li.bad'), /No DOI found/)
  await assertDialogLaidOut('#pdf-dialog')
  await shot('41-pdf-no-doi')
  await page.fill('#pdf-results li.bad input', '10.1016/j.plaphy.2026.111729')
  await page.click('#pdf-results li.bad button')
  await page.waitForSelector('#pdf-results li.warn')
  await page.click('#pdf-dialog .dialog-foot .primary')
  assert.equal((await snapshot()).items.length, before)
})

test('double-click opens the primary PDF in ocrp, or the system reader from the menu; Edit still edits', { skip }, async () => {
  const row = page.locator('.rows .row[data-has-pdf="1"]').first()
  await row.waitFor()
  const context = page.context()
  await context.route('https://cdnjs.cloudflare.com/**', (route) => route.abort())
  try {
    const before = server.pdfOpens.length
    const popupPromise = page.waitForEvent('popup')
    await row.locator('.cell.title').dblclick()
    const reader = await popupPromise
    await reader.waitForSelector('meta[name="zotlet-token"]', { state: 'attached' })
    assert.match(reader.url(), /\/ocrp\/(#|$)/)
    assert.equal(await reader.getAttribute('meta[name="zotlet-token"]', 'content'), server.token)
    assert.equal(server.pdfOpens.length, before, 'the system reader is not called')
    assert.equal(await page.$('#ref-dialog[open]'), null)
    await reader.close().catch(() => {})
  } finally { await context.unroute('https://cdnjs.cloudflare.com/**') }
  await row.click()
  await page.click('#btn-edit')
  await page.waitForSelector('#ref-dialog[open]')
  assert.equal(await page.textContent('#ref-dialog-title'), 'Edit reference')
  await page.keyboard.press('Escape')
  await row.click({ button: 'right' })
  await page.waitForSelector('#row-menu:not([hidden])')
  const menu = await page.textContent('#row-menu')
  assert.match(menu, /Open PDF/)
  assert.match(menu, /Add PDF/)
  assert.match(menu, /Edit/)
  await page.click('#row-menu .submenu-trigger:has-text("PDFs")')
  await page.waitForSelector('#row-menu .submenu:not([hidden]) button:has-text("Open in system reader")')
  const opens = server.pdfOpens.length
  await page.click('#row-menu .submenu:not([hidden]) button:has-text("Open in system reader")')
  for (let k = 0; server.pdfOpens.length === opens && k < 50; k++) await new Promise((r) => setTimeout(r, 50))
  assert.ok(server.pdfOpens.length > opens, 'Open in system reader uses the system reader')
  await row.click({ button: 'right' })
  await page.waitForSelector('#row-menu:not([hidden])')
  await page.click('#row-menu button:has-text("Edit")')
  await page.waitForSelector('#ref-dialog[open]')
  await page.keyboard.press('Escape')
  await shot('42-pdf-row')
})

test('Add PDF stores a copy through the page\'s file input; Link external PDF… keeps the original', { skip }, async () => {
  const item = (await snapshot()).items.find((i) => String(i.title).includes('Statistical Rethinking'))
  const row = page.locator(`.rows .row[data-id="${item.id}"]`)
  await row.click()
  // Add PDF… opens a hidden <input type="file"> (no second process window); the chosen bytes become a stored copy.
  const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), page.click('#btn-add-pdf')])
  assert.equal(await page.$eval('input[type=file][accept=".pdf,application/pdf"]', (i) => i.hidden && i.multiple), true, 'a hidden multiple .pdf input, created on demand')
  await fc.setFiles({ name: 'chosen.pdf', mimeType: 'application/pdf', buffer: makePdf({ pages: ['(chosen)Tj'] }) })
  await page.waitForSelector(`.rows .row[data-id="${item.id}"][data-has-pdf="1"]`)
  const copies = (await snapshot()).attachments.filter((a) => a.itemId === item.id && a.mode === 'copy')
  assert.equal(copies.length, 1, JSON.stringify((await snapshot()).attachments))
  assert.equal(fs.existsSync(copies[0].path), true)

  // Reuse the very same input on another reference. Its handler must not retain the first id.
  const other = page.locator(`.rows .row:not([data-id="${item.id}"])`).first()
  const otherId = await other.getAttribute('data-id')
  await other.click()
  const [second] = await Promise.all([page.waitForEvent('filechooser'), page.click('#btn-add-pdf')])
  const different = makePdf({ pages: ['(Second upload)Tj'] })
  const refreshed = page.waitForResponse((r) => r.url().endsWith('/api/state'))
  await second.setFiles({ name: 'second-upload.pdf', mimeType: 'application/pdf', buffer: different })
  await refreshed
  const uploads = (await snapshot()).attachments.filter((a) => ['chosen.pdf', 'second-upload.pdf'].includes(a.filename))
  assert.deepEqual(uploads.map((a) => a.itemId), [item.id, otherId])
  assert.deepEqual(fs.readFileSync(uploads[1].path), different)

  // Link external PDF… (PDFs submenu) asks the native chooser for a path and never copies the file.
  const pdfPath = path.join(dir, 'linked.pdf')
  fs.writeFileSync(pdfPath, makePdf({ pages: ['(linked)Tj'] }))
  fs.writeFileSync(chooseFile, `${pdfPath}\n`)
  await row.click({ button: 'right' })
  await page.waitForSelector('#row-menu:not([hidden])')
  assert.equal(await page.$('#row-menu > button:has-text("Link external PDF…")'), null, 'with PDFs, linking sits in the submenu, the top level stays short')
  await page.click('#row-menu .submenu-trigger:has-text("PDFs")')
  await page.waitForSelector('#row-menu .submenu:not([hidden]) button:has-text("Link external PDF…")')
  await page.click('#row-menu .submenu:not([hidden]) button:has-text("Link external PDF…")')
  await until(async () => (await snapshot()).attachments.some((a) => a.itemId === item.id && a.mode === 'link' && a.path === pdfPath))
  assert.equal(fs.existsSync(pdfPath), true)
  assert.equal(fs.readFileSync(pdfPath).length > 0, true)
  fs.writeFileSync(chooseFile, 'cancel\n')
})

test('a second PDF opens in the already-open ocrp reader through BroadcastChannel', { skip }, async () => {
  const context = page.context()
  await context.route('https://cdnjs.cloudflare.com/**', (route) => route.abort())
  try {
    const rows = page.locator('.rows .row[data-has-pdf="1"]')
    await until(async () => (await rows.count()) >= 2)
    const pagesBefore = context.pages().length
    const popupPromise = page.waitForEvent('popup')
    await rows.nth(0).locator('.cell.title').dblclick()
    const reader = await popupPromise
    await reader.waitForSelector('meta[name="zotlet-token"]', { state: 'attached' })
    assert.match(reader.url(), /\/ocrp\/(#|$)/)
    assert.equal(context.pages().length, pagesBefore + 1)
    const before = server.pdfOpens.length
    await page.evaluate(() => {
      window.readerFocusCount = 0
      window.webkit = { messageHandlers: { zotletFocusReader: { postMessage: () => { window.readerFocusCount++ } } } }
    })
    await rows.nth(1).locator('.cell.title').dblclick()
    await until(() => page.evaluate(() => window.readerFocusCount === 1))
    await page.evaluate(() => { delete window.webkit; delete window.readerFocusCount })
    assert.equal(context.pages().length, pagesBefore + 1, 'the existing reader is reused, no third page')
    assert.equal(server.pdfOpens.length, before, 'the system reader is not used')
    await reader.close().catch(() => {})
  } finally { await context.unroute('https://cdnjs.cloudflare.com/**') }
})

async function readerCopy(name, pages) {
  const itemId = (await snapshot()).items[0].id
  const response = await fetch(new URL('api/files/attach?mode=copy&itemId=' + encodeURIComponent(itemId), server.url), {
    method: 'POST', body: makePdf({ pages }), headers: {
      'Content-Type': 'application/pdf', 'X-Zotlet-Token': server.token, 'X-File-Name': encodeURIComponent(name),
    },
  })
  assert.equal(response.status, 200)
  return (await response.json()).file
}

const readerUrl = (file) => new URL('ocrp/#zotlet=' + file.id + '&mode=copy', server.url).href
const pendingPath = (file) => file.path + '.pending.json'
const pendingOf = (file) => JSON.parse(fs.readFileSync(pendingPath(file), 'utf8'))
const pdfText = (file) => pdfObjects(fs.readFileSync(file.path))
const commentBox = '.item.c textarea.ce'
async function typeComment(reader, text) {
  await reader.evaluate(() => { comment('passage', [[1, 50, 300, 200, 11]], null) })
  await reader.fill(commentBox, text)
}

test('standalone ocrp keeps local notes and exports Markdown without contacting the bridge', { skip }, async () => {
  const reader = await page.context().newPage()
  reader.on('pageerror', (e) => page.errors.push(e))
  const calls = []
  reader.on('request', (r) => { if (r.url().includes('/api/')) calls.push(r.url()) })
  try {
    const url = new URL('standalone.html', server.url).href
    await reader.route(url, (route) => route.fulfill({
      contentType: 'text/html', body: fs.readFileSync(new URL('../java/ocrp/index.html', import.meta.url)),
    }))
    // Supply the pinned CDN files locally without injecting any Zotlet meta tags.
    await reader.route('https://cdnjs.cloudflare.com/**', (route) => {
      const name = path.basename(route.request().url())
      return route.fulfill({ contentType: 'application/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
        body: fs.readFileSync(new URL('../java/build/pdfjs/' + name, import.meta.url)) })
    })
    await reader.goto(url)
    await reader.evaluate(async (bytes) => {
      window.showSaveFilePicker = undefined
      await openPdf(Uint8Array.from(bytes).buffer, 'local.pdf')
    }, [...makePdf({ pages: ['(standalone)Tj'] })])
    await typeComment(reader, 'local comment')
    await until(() => reader.evaluate(() => !!localStorage['mrdN:' + fpr()]))
    assert.deepEqual(await reader.evaluate(() => [zTok, zotId, typeof window.__zotletFlush]), ['', '', 'undefined'])
    const [file] = await Promise.all([reader.waitForEvent('download', { timeout: 5000 }), reader.keyboard.press('Control+s')])
    assert.equal(file.suggestedFilename(), 'local.notes.md')
    assert.match(fs.readFileSync(await file.path(), 'utf8'), /local comment/)
    await reader.evaluate(() => { window.dispatchEvent(new Event('pagehide')); tabClose(0) })
    assert.deepEqual(calls, [])
  } finally { await reader.close() }
})

test('ocrp isolates concurrent saves, deduplicates opens and protects the active tab on pagehide', { skip }, async () => {
  const a = await readerCopy('alpha.pdf', ['(only in alpha)Tj'])
  const b = await readerCopy('beta.pdf', ['(only in beta)Tj', '(beta second page)Tj'])
  const reader = await page.context().newPage()
  reader.on('pageerror', (e) => page.errors.push(e))
  try {
    await reader.goto(readerUrl(a))
    await reader.waitForSelector('body.pdf')
    const fp = await reader.evaluate(() => zFp)
    await reader.evaluate((id) => Promise.all([zOpen(id, 'copy'), zOpen(id, 'copy')]), b.id)
    assert.equal(await reader.evaluate(() => TABS.length), 2)
    await reader.evaluate(() => tabGo(0))
    await typeComment(reader, 'alpha note')
    const pending = reader.waitForResponse((r) => r.url().includes('/pending-notes?id=' + a.id) && r.request().method() === 'POST')
    await reader.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    assert.equal((await pending).status(), 200)
    assert.equal(pendingOf(a).fp, fp)
    assert.equal(pendingOf(a).notes[0].out, 'alpha note')
    assert.equal(fs.existsSync(pendingPath(b)), false)
    // Switch synchronously in zPlan's first await. Hold the worker replies until BOTH jobs exist.
    await reader.evaluate(() => {
      const worker = zWorker(), post = worker.postMessage.bind(worker), jobs = []
      worker.postMessage = (...args) => {
        jobs.push(args)
        if (jobs.length === 2) {
          worker.postMessage = post
          for (const job of jobs.reverse()) post(...job)
        }
      }
      window.firstWrite = zSave(zotId, false)
      tabGo(1)
    })
    await typeComment(reader, 'beta note')
    await reader.evaluate(() => { window.secondWrite = zSave(zotId, true) })
    await until(() => reader.evaluate(() => Object.keys(zInFlight).length === 0))
    assert.deepEqual(await reader.evaluate(() => Promise.all([window.firstWrite, window.secondWrite])), [true, true])
    for (const [file, own, other] of [[a, 'alpha', 'beta'], [b, 'beta', 'alpha']]) {
      const text = pdfText(file)
      assert.ok(text.includes('only in ' + own) && text.includes(own + ' note'), file.filename)
      assert.ok(!text.includes('only in ' + other) && !text.includes(other + ' note'))
      assert.equal(fs.existsSync(pendingPath(file)), false)
    }
    assert.deepEqual(await reader.evaluate(() => TABS.map((_, i) => tabView(i).zDirty)), [false, false])
    // A background result belongs to the original document even while a linked tab is active.
    const original = path.join(dir, 'protected-link.pdf'), linkedBytes = makePdf({ pages: ['(Read only)Tj'] })
    fs.writeFileSync(original, linkedBytes)
    const linkResponse = await fetch(new URL('api/files/attach', server.url), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zotlet-Token': server.token },
      body: JSON.stringify({ itemId: a.itemId, mode: 'link', path: original }),
    })
    const link = (await linkResponse.json()).file
    await reader.evaluate((id) => zOpen(id, 'link'), link.id)
    assert.equal(await reader.evaluate(() => zotMode), 'link')
    await reader.evaluate(() => {
      const o = tabView(0).notes[0]
      o.out = 'translation finished in background'
      noteChanged(o)
      tabClose(0)
    })
    await until(async () => fs.existsSync(pendingPath(a)))
    assert.equal(pendingOf(a).notes[0].out, 'translation finished in background')
    assert.equal(pendingOf(a).fp, fp)
    assert.equal(await reader.evaluate(() => zDirty), false)
    await typeComment(reader, 'kept outside the linked PDF')
    const noteWritten = reader.waitForResponse((r) => r.url().includes('/api/ocrp/notes?') && r.request().method() === 'POST')
    await reader.evaluate(() => window.__zotletFlush())
    assert.ok((await noteWritten).ok())
    // Export a linked PDF, then switch to a managed tab while pdf.js is still getting the bytes.
    const before = fs.readFileSync(b.path)
    const [download] = await Promise.all([reader.waitForEvent('download', { timeout: 5000 }), reader.evaluate(() => {
      window.showSaveFilePicker = undefined
      const exporting = npdf()
      tabGo(0)
      return exporting
    })])
    assert.equal(download.suggestedFilename(), 'protected-link.ocrp.pdf')
    const exported = pdfObjects(fs.readFileSync(await download.path()))
    assert.match(exported, /Read only/)
    assert.match(exported, /kept outside the linked PDF/)
    assert.doesNotMatch(exported, /only in beta/)
    assert.deepEqual(fs.readFileSync(b.path), before)
    assert.deepEqual(fs.readFileSync(original), linkedBytes)
    assert.equal(fs.existsSync(original + '.pending.json'), false)
  } finally { await reader.close() }
})

test('ocrp flush waits for the last edit, textarea shortcuts save and failures stay dirty', { skip }, async () => {
  const a = await readerCopy('flight.pdf', ['(flight test)Tj'])
  const reader = await page.context().newPage()
  reader.on('pageerror', (e) => page.errors.push(e))
  try {
    await reader.goto(readerUrl(a))
    await reader.waitForSelector('body.pdf')
    await typeComment(reader, 'first edit')
    // Delay the first HTTP write, then edit again and start the native quit handshake.
    await reader.evaluate(() => {
      const send = window.fetch.bind(window)
      window.posts = 0
      window.fetch = async (url, options) => {
        if (String(url).includes('/save-pdf?') && ++window.posts === 1) await new Promise((resolve) => { window.resumeWrite = resolve })
        return send(url, options)
      }
      window.autoSave = zSave(zotId, false)
    })
    await until(() => reader.evaluate(() => !!window.resumeWrite))
    await reader.fill(commentBox, 'latest edit')
    await reader.evaluate(() => {
      window.flushDone = false
      window.quit = window.__zotletFlush().then((n) => { window.flushDone = true; return n })
    })
    await until(async () => fs.existsSync(pendingPath(a)))
    assert.equal(pendingOf(a).notes[0].out, 'latest edit')
    assert.equal(await reader.evaluate(() => window.flushDone), false)
    await reader.evaluate(() => window.resumeWrite())
    await until(() => reader.evaluate(() => window.flushDone))
    assert.deepEqual(await reader.evaluate(() => Promise.all([window.quit, window.autoSave, window.posts, zDirty])), [1, true, 2, false])
    assert.match(pdfText(a), /latest edit/)
    assert.equal(fs.existsSync(pendingPath(a)), false)

    await reader.route('**/api/files/save-pdf?*', (route) => route.fulfill({ status: 503, json: { error: 'test failure' } }), { times: 1 })
    await reader.fill(commentBox, 'retry after failure')
    assert.equal(await reader.evaluate(() => zSave(zotId, true)), false)
    assert.equal(await reader.evaluate(() => zDirty), true)
    assert.match(await reader.textContent('#mWarn'), /test failure/)
    for (const key of ['Meta+s', 'Control+s']) {
      await reader.fill(commentBox, 'shortcut ' + key)
      assert.equal(await reader.evaluate(() => document.activeElement.tagName), 'TEXTAREA')
      // Cancel the debounce to prove the request came from the shortcut itself.
      await reader.evaluate(() => clearTimeout(zNoteT['pdf:' + zotId]))
      const saved = reader.waitForResponse((r) => r.url().includes('/save-pdf?id=' + a.id), { timeout: 5000 })
      await reader.keyboard.press(key)
      assert.equal((await saved).status(), 200)
      await until(() => reader.evaluate(() => !zDirty && !zInFlight[zotId]))
      assert.equal(await reader.textContent('#mWarn'), 'Saved to the PDF')
      assert.ok(pdfText(a).includes('shortcut ' + key))
    }
  } finally { await reader.close() }
})

test('ocrp restores an empty pending list over embedded notes, then strips the PDF and ignores a foreign fingerprint', { skip }, async () => {
  const a = await readerCopy('clear.pdf', ['(Clear me)Tj'])
  const reader = await page.context().newPage()
  reader.on('pageerror', (e) => page.errors.push(e))
  try {
    await reader.goto(readerUrl(a))
    await reader.waitForSelector('body.pdf')
    await typeComment(reader, 'must disappear')
    assert.equal(await reader.evaluate(() => zSave(zotId, true)), true)
    const baked = fs.readFileSync(a.path)
    assert.match(pdfText(a), /ocrp-notes\.json/)
    await reader.evaluate(() => { clrAll(); window.dispatchEvent(new Event('pagehide')) })
    await until(async () => fs.existsSync(pendingPath(a)))
    const tombstone = pendingOf(a)
    assert.deepEqual(tombstone.notes, [])
    assert.equal(tombstone.annOff, true)
    assert.deepEqual(fs.readFileSync(a.path), baked)
    await reader.reload()
    await reader.waitForSelector('body.pdf')
    assert.deepEqual(await reader.evaluate(() => [zFp, N.length, annOff, zDirty]), [tombstone.fp, 0, true, true])
    await until(() => reader.evaluate(() => !zDirty))
    assert.equal(fs.existsSync(pendingPath(a)), false)
    await reader.reload()
    await reader.waitForSelector('body.pdf')
    assert.deepEqual(await reader.evaluate(async () => [N.length, Object.keys(await pdf.getAttachments() || {}),
      (await (await pdf.getPage(1)).getAnnotations()).map((v) => v.subtype), zDirty]), [0, [], [], false])
    const orphan = { ...tombstone, fp: 'not-this-pdf', notes: [{ k: 'c', t: 'old', out: 'wrong' }] }
    const res = await fetch(new URL('api/files/pending-notes?id=' + a.id, server.url), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zotlet-Token': server.token }, body: JSON.stringify(orphan),
    })
    assert.ok(res.ok)
    await reader.reload()
    await reader.waitForSelector('body.pdf')
    assert.deepEqual(await reader.evaluate(() => [N.length, annOff, zDirty]), [0, false, false])
  } finally { await reader.close() }
})

test('ocrp saves notes into the stored PDF itself: a worker autosave, no rewrite on plain open, delete, pending recovery, ⌘S', { skip }, async () => {
  const item = (await snapshot()).items.find((i) => String(i.title).includes('Statistical Rethinking'))
  const pdf = makePdf({ pages: ['[(page one words)Tj', '(page two words)Tj'] })
  const res = await fetch(new URL(`api/files/attach?itemId=${encodeURIComponent(item.id)}&mode=copy`, server.url), {
    method: 'POST', body: pdf, headers: { 'Content-Type': 'application/pdf', 'X-Zotlet-Token': server.token, 'X-File-Name': encodeURIComponent('autosave.pdf') },
  })
  const att = (await res.json()).file
  assert.ok(fs.existsSync(att.path))
  const reader = await page.context().newPage()
  const errors = []
  reader.on('pageerror', (e) => errors.push(String(e)))
  try {
    await reader.setViewportSize({ width: 1280, height: 860 })
    await reader.goto(new URL(`ocrp/#zotlet=${encodeURIComponent(att.id)}&mode=copy`, server.url).href)
    await reader.waitForSelector('body.pdf', { timeout: 20000 })
    assert.equal(await reader.evaluate(() => pdfjsLib.GlobalWorkerOptions.workerSrc), '/ocrp/pdf.worker.min.js', 'pdf.js comes from zotlet, not the CDN')
    assert.equal(await reader.$eval('script[src*="pdf.min.js"]', (n) => n.getAttribute('src')), '/ocrp/pdf.min.js')
    // Opening alone never rewrites the file.
    const original = fs.readFileSync(att.path)
    await new Promise((r) => setTimeout(r, 2200))
    assert.deepEqual(fs.readFileSync(att.path), original, 'opening an untouched copy does not rewrite it')
    // A comment (typed) is written into the PDF by the worker within the debounce, with a standard Highlight and the notes file.
    await reader.evaluate(() => { comment('page one words', [[1, 50, 300, 200, 11]], null) })
    await reader.fill('.item.c textarea.ce', 'saved in place')
    await until(async () => Buffer.compare(fs.readFileSync(att.path), original) !== 0)
    let text = pdfObjects(fs.readFileSync(att.path))
    assert.match(text, /\/Subtype \/Highlight|\/Highlight/)
    assert.match(text, /ocrp-notes\.json/)
    assert.match(text, /saved in place/)
    assert.equal(fs.existsSync(att.path + '.pending.json'), false)
    const annotated = fs.readFileSync(att.path)
    // what the file on disk shows to any reader (Preview, iPad, Zotero): parsed with the reader's own pdf.js
    const onDisk = () => reader.evaluate(async (id) => { const bytes = await (await fetch('/api/files/raw?id=' + encodeURIComponent(id), { headers: { 'X-Zotlet-Token': zTok } })).arrayBuffer(); const d = await pdfjsLib.getDocument({ data: bytes }).promise; return { annots: (await (await d.getPage(1)).getAnnotations()).map((a) => a.subtype), files: Object.keys(await d.getAttachments() || {}), text: await (await d.getAttachment ? null : null) } }, att.id)
    assert.deepEqual(await onDisk(), { annots: ['Highlight'], files: ['ocrp-notes.json'], text: null }, 'a standard PDF Highlight annotation and the notes file, as any reader sees them')
    // Reopening restores from the PDF and leaves the bytes alone; deleting the last note strips Highlight and attachment.
    await reader.reload(); await reader.waitForSelector('body.pdf', { timeout: 20000 })
    await until(async () => (await reader.evaluate(() => N.length)) === 1)
    await new Promise((r) => setTimeout(r, 2000))
    assert.deepEqual(fs.readFileSync(att.path), annotated, 'reopening an annotated copy does not rewrite it')
    const afterReopen = await reader.evaluate(() => ({ zotId, zotMode, zBase: zBase && zBase.byteLength, N: N.length, has: N.filter(has).length }))
    assert.deepEqual(afterReopen, { zotId: att.id, zotMode: 'copy', zBase: annotated.length, N: 1, has: 1 }, 'the reopened tab keeps the file as its clean base')
    await reader.evaluate(() => kill(N[0]))
    // pdf-lib keeps the old objects as unreferenced ones in its object stream, so ask the reader's own pdf.js what the
    // file shows: no annotations and no attachments on the page any more.
    await until(async () => { const v = await onDisk(); return v.annots.length === 0 && v.files.length === 0 })
    assert.deepEqual(await onDisk(), { annots: [], files: [], text: null })
    const clean = fs.readFileSync(att.path)
    // Quitting (Zotlet.app calls window.__zotletFlush): the active tab is saved into the PDF at once…
    await reader.evaluate(() => { comment('page one words', [[1, 50, 300, 200, 11]], null) })
    await reader.fill('.item.c textarea.ce', 'saved on quit')
    await reader.evaluate(() => { clearTimeout(zNoteT['pdf:' + zotId]) }) // the debounce never gets its turn
    assert.equal(await reader.evaluate(() => window.__zotletFlush()), 1, 'the flush handled the dirty tab')
    await until(async () => /saved on quit/.test(pdfObjects(fs.readFileSync(att.path))))
    assert.equal(fs.existsSync(att.path + '.pending.json'), false, 'a tab that could save left nothing pending')
    // …a background tab whose save cannot run (the reader is going away) leaves its notes beside the PDF, and the
    // next open bakes them in and removes that file.
    const secondBytes = makePdf({ pages: ['[(second document)Tj'] })
    const second = (await (await fetch(new URL(`api/files/attach?itemId=${encodeURIComponent(item.id)}&mode=copy`, server.url), {
      method: 'POST', body: secondBytes, headers: { 'Content-Type': 'application/pdf', 'X-Zotlet-Token': server.token, 'X-File-Name': 'second.pdf' },
    })).json()).file
    await reader.evaluate((id) => zOpen(id, 'copy'), second.id)
    await until(async () => (await reader.evaluate(() => TABS.length)) === 2 && (await reader.evaluate(() => zotId)) === second.id)
    await reader.evaluate(() => { comment('second document', [[1, 50, 300, 200, 11]], null) })
    await reader.fill('.item.c textarea.ce', 'recovered note')
    await reader.evaluate(() => tabGo(0)) // switch away before the save
    assert.equal(await reader.evaluate(() => window.__zotletFlush()), 1, 'the flush handled the dirty background tab')
    assert.equal(JSON.parse(fs.readFileSync(second.path + '.pending.json', 'utf8')).notes[0].out, 'recovered note')
    assert.deepEqual(fs.readFileSync(second.path), secondBytes, 'a background tab that could not save left the PDF alone')
    await reader.evaluate((id) => zOpen(id, 'copy'), second.id)
    await until(async () => (await reader.evaluate(() => zotId)) === second.id && !fs.existsSync(second.path + '.pending.json'))
    await until(async () => (await reader.evaluate(() => N.filter(has).length)) === 1)
    assert.equal(await reader.evaluate(() => zDirty), false, 'the baked-in pending notes count as saved')
    // ⌘S flushes at once instead of waiting for the debounce.
    await reader.evaluate(() => { N[0].out = 'flushed by hand'; zChanged(); clearTimeout(zNoteT['pdf:' + zotId]) })
    await reader.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, code: 'KeyS', bubbles: true, cancelable: true })))
    await until(async () => /flushed by hand/.test(pdfObjects(fs.readFileSync(second.path))))
    assert.equal(await reader.evaluate(() => zDirty), false)
    assert.deepEqual(errors, [])
  } finally { await reader.close().catch(() => {}) }
})

test('drop a CSL JSON file (e.g. exported from Zotero) to import its references', { skip }, async () => {
  const before = (await snapshot()).items.length
  const json = Buffer.from(JSON.stringify([
    { id: 'http://zotero.org/users/1/items/AAA', type: 'article-journal', title: 'From Zotero', author: [{ family: 'Curie', given: 'Marie' }], issued: { 'date-parts': [['1903']] }, DOI: '10.5555/zotero-1' },
    { id: 'x', type: 'book', title: 'Statistical Rethinking (2nd ed.)' },
    { note: 'no title' },
  ]))
  const dataTransfer = await page.evaluateHandle((data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([atob(data)], 'Exported Items.json', { type: 'application/json' }))
    return dt
  }, json.toString('base64'))
  await page.dispatchEvent('.table', 'dragenter', { dataTransfer })
  await page.dispatchEvent('.table', 'drop', { dataTransfer })
  await page.waitForSelector('#pdf-results li.ok')
  assert.match(await page.textContent('#pdf-results li'), /Imported 2 references · 1 skipped/)
  await page.click('#pdf-dialog .dialog-foot .primary')
  assert.equal((await snapshot()).items.length, before + 2)
  await page.waitForSelector('.rows .row:has-text("From Zotero")')
})

test('drop a file exported from CNKI (知网; here EndNote format in GBK) to import Chinese references', { skip }, async () => {
  const before = (await snapshot()).items.length
  const dataTransfer = await page.evaluateHandle((data) => {
    const dt = new DataTransfer()
    dt.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], 'CNKI-20261113.txt', { type: 'text/plain' }))
    return dt
  }, 'JTAgSm91cm5hbCBBcnRpY2xlDQolQSDC7bfmzfoNCiVBIMDutOTTog0KJVQgxru5+7+5xObQ1NHQvr+1xLvYucsNCiVKINSw0tXRp7GoDQolRCAyMDE2DQolViA0Mw0KJU4gMDkNCiVQIDE3MDEtMTcxMg0K')
  await page.dispatchEvent('.table', 'dragenter', { dataTransfer })
  await page.dispatchEvent('.table', 'drop', { dataTransfer })
  await page.waitForSelector('#pdf-results li.ok')
  assert.match(await page.textContent('#pdf-results li'), /Imported 1 reference/)
  await page.click('#pdf-dialog .dialog-foot .primary')
  const items = (await snapshot()).items
  assert.equal(items.length, before + 1)
  const item = items.find((i) => i.id === 'ma2016')
  assert.deepEqual([item.title, item.language, item.issue], ['苹果抗逆性研究的回顾', 'zh-CN', '9'])
  // Chinese names are shown whole.
  const row = page.locator('.rows .row:has-text("苹果抗逆性研究的回顾")')
  assert.equal((await row.locator('.cell.authors').textContent()).trim(), '马锋旺、李翠英')
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '16-chinese.png') })
})

test('columns sort, including by import time (Added), and the choice is remembered', { skip }, async () => {
  await page.setViewportSize({ width: 1280, height: 760 })
  await page.click('.nav-item[data-project=""]')
  await page.waitForSelector('.rows .row')
  const keys = () => page.$$eval('.rows .row', (rows) => rows.map((r) => r.dataset.id))
  const { items } = await snapshot()
  const importOrder = items.map((i) => i.id)
  assert.deepEqual(await keys(), [...importOrder].reverse(), 'default: newest import first')

  await page.click('.cell.sort[data-sort="added"]')
  assert.deepEqual(await keys(), [...importOrder].reverse(), 'Added: newest first')
  assert.equal(await page.textContent('.cell.sort[data-sort="added"] .arrow'), '▼')
  await page.click('.cell.sort[data-sort="added"]')
  assert.deepEqual(await keys(), importOrder, 'Added again: oldest first')
  assert.match(await page.textContent(`.rows .row[data-id="${importOrder.at(-1)}"] .cell.added`), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  await shot('50-sort-added')

  await page.click('.cell.sort[data-sort="title"]')
  const titles = await page.$$eval('.rows .row .cell.title', (cells) => cells.map((c) => c.textContent.toLowerCase()))
  assert.deepEqual(titles, [...titles].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
  await page.click('.cell.sort[data-sort="year"]')
  const years = await page.$$eval('.rows .row .cell.year', (cells) => cells.map((c) => Number(c.textContent) || 0).filter(Boolean))
  assert.deepEqual(years, [...years].sort((a, b) => b - a), 'year: newest first')

  await page.reload()
  await page.waitForSelector('.rows .row')
  assert.equal(await page.textContent('.cell.sort[data-sort="year"] .arrow'), '▼', 'sort survives a reload')
  await page.click('.cell.sort[data-sort="year"]')
  await page.click('.cell.sort[data-sort="year"]')
  assert.equal(await page.textContent('.cell.sort[data-sort="year"] .arrow'), '', 'third click: back to default')
})

test('topics: nested counts, filing, search, export, picker, delete', { skip }, async () => {
  await page.click('.nav-item[data-project=""]')
  const libraryCount = Number(await page.textContent('#count-all'))

  await page.click('#project-new')
  await page.fill('#name-input', 'Chapter')
  await page.click('#name-submit')
  await page.waitForSelector('#project-list .nav-item.active:has-text("Chapter")')
  // New, while a topic is open, creates a sub-topic of it.
  await page.click('#project-new')
  await page.fill('#name-input', 'Experiment')
  await page.click('#name-submit')
  await page.waitForSelector('#project-list .nav-item.active:has-text("Experiment")')
  const nested = await page.$eval('#project-list .nav-item.active', (n) => n.dataset.depth)
  assert.equal(nested, '1')

  await page.click('.nav-item[data-project=""]')
  await page.click('.rows .row:has-text("Statistical Rethinking")')
  await page.click('#btn-add-to')
  await page.waitForSelector('#add-to-menu:not([hidden])')
  const placed = await page.evaluate(() => {
    const menu = document.querySelector('#add-to-menu').getBoundingClientRect()
    const btn = document.querySelector('#btn-add-to').getBoundingClientRect()
    const head = document.querySelector('.row.head').getBoundingClientRect()
    const covers = menu.top < head.bottom - 1 && menu.bottom > head.top + 1 && menu.left < head.right && menu.right > head.left
    return { menu, btn, head, covers, vw: window.innerWidth, vh: window.innerHeight }
  })
  assert.equal(placed.covers, false, 'Add to topic does not cover the column header')
  assert.ok(placed.menu.top >= placed.head.bottom - 1, `menu top ${placed.menu.top} vs header ${placed.head.bottom}`)
  assert.ok(placed.menu.left >= 8 && placed.menu.right <= placed.vw - 7, 'menu stays inside the window')
  assert.ok(placed.menu.bottom <= placed.vh - 7)
  assert.ok(placed.menu.left < placed.btn.right + 8 && placed.menu.right > placed.btn.left - 8, 'menu lines up with the Add to topic button')
  await page.click('#add-to-menu button:has-text("Experiment")')
  await page.waitForSelector('#project-list .nav-item:has-text("Chapter") .count:text-is("1")')
  await page.waitForSelector('#project-list .nav-item:has-text("Experiment") .count:text-is("1")')

  await page.click('#project-list .nav-item:has-text("Chapter")')
  await rowCount(1)
  const tagRow = page.locator('.rows .row.has-topics').first()
  await tagRow.click()
  assert.equal(await page.isHidden('#btn-remove-from'), true, 'only a child membership is visible')
  await page.click('#btn-add-to')
  await page.click('#add-to-menu button:has-text("Chapter")')
  await page.waitForSelector('#btn-remove-from:not([hidden])')
  await tagRow.click({ button: 'right' })
  await page.click('#row-menu button:has-text("Remove from Chapter")')
  await until(async () => (await snapshot()).projects.find((p) => p.name === 'Chapter').itemIds.length === 0)
  await page.waitForSelector('#btn-remove-from[hidden]', { state: 'attached' })
  assert.equal((await snapshot()).projects.find((p) => p.name === 'Experiment').itemIds.length, 1)
  await page.keyboard.press('Escape')
  assert.match(await tagRow.locator('.topic-tags').textContent(), /Experiment/)
  assert.equal(await tagRow.locator('.cell.title .topic-tags').count(), 1)
  assert.equal(await tagRow.locator('.cell.authors .topic-tags').count(), 0, 'tags do not sit in the Authors column')
  const chipStyle = await tagRow.locator('.topic-chip').first().evaluate((n) => {
    const s = getComputedStyle(n)
    return { fontSize: s.fontSize, weight: Number(s.fontWeight), bg: s.backgroundColor, dir: getComputedStyle(n.closest('.cell.title')).flexDirection }
  })
  assert.equal(chipStyle.fontSize, '12px')
  assert.ok(chipStyle.weight >= 500, `chip weight ${chipStyle.weight}`)
  assert.notEqual(chipStyle.bg, 'rgba(0, 0, 0, 0)')
  assert.equal(chipStyle.dir, 'row', 'tags sit on the same line as the title')
  const lines = await tagRow.evaluate((n) => {
    const title = n.querySelector('.title-text').getBoundingClientRect()
    const chip = n.querySelector('.topic-chip').getBoundingClientRect()
    const row = n.getBoundingClientRect()
    return { sameLine: Math.abs((title.top + title.bottom) / 2 - (chip.top + chip.bottom) / 2) < 8, after: chip.left >= title.right, height: row.height }
  })
  assert.ok(lines.sameLine && lines.after, `topic chips are on the title line, after it: ${JSON.stringify(lines)}`)
  assert.equal(lines.height, 28, 'a row with topics keeps the normal row height')
  assert.match(await page.getAttribute('#search', 'placeholder'), /Chapter/)
  await page.fill('#search', 'rethinking')
  await rowCount(1)
  await page.fill('#search', 'no-such-topic-term')
  await page.waitForSelector('#empty:not([hidden])')
  await page.click('#search-clear')
  await rowCount(1)

  assert.match(await page.getAttribute('#btn-export', 'title'), /topic “Chapter”/)
  await page.click('#btn-export')
  await page.waitForSelector('#export-dialog[open]')
  assert.equal(await page.isChecked('#export-pdfs'), false)
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-download')])
  assert.equal(download.suggestedFilename(), 'Chapter.zip')
  const files = unzip(fs.readFileSync(await download.path()))
  assert.ok(files['Chapter.json'].includes('Statistical Rethinking'), 'the topic export includes references from its sub-topics')
  assert.ok(!files['Chapter.json'].includes('CRISPR'), 'references outside the topic are not exported')

  await page.click('.nav-item[data-project=""]')
  await page.click('#project-new')
  await page.fill('#name-input', 'Published')
  await page.click('#name-submit')
  await page.waitForSelector('#project-list .nav-item.active:has-text("Published")')
  await page.click('.nav-item[data-project=""]')
  await page.click('.rows .row:has-text("Statistical Rethinking")', { button: 'right' })
  await page.waitForSelector('#row-menu:not([hidden])')
  await page.click('#row-menu .submenu-trigger:has-text("Add to topic")')
  await page.waitForSelector('#row-menu .submenu:not([hidden])')
  await page.click('#row-menu .submenu button:has-text("Published")')
  await page.waitForSelector('.rows .row:has-text("Statistical Rethinking") .topic-tags:has-text("Published")')
  const tags = await page.locator('.rows .row:has-text("Statistical Rethinking") .topic-tags').textContent()
  assert.match(tags, /Experiment/)
  assert.match(tags, /Published/)

  await page.click('#project-list .nav-item:has-text("Experiment")')
  await page.click('.rows .row')
  await page.click('#btn-remove-from')
  await page.waitForSelector('#project-list .nav-item:has-text("Experiment") .count:text-is("0")')
  await page.click('.nav-item[data-project=""]')
  assert.equal(await page.textContent('#count-all'), String(libraryCount))
  assert.equal(await page.locator('.rows .row:has-text("Statistical Rethinking") .topic-tags').textContent(), 'Published')

  // Drag Experiment onto Published: it becomes a sub-topic, and the reference moves with the rollup.
  // A real Chrome mouse drag does not put the custom MIME type where a synthetic DataTransfer
  // would, and it does not fire drop on All references unless dragenter was cancelled. Dispatch
  // the same events the browser does, including one sequence with no drop.
  await page.click('.rows .row:has-text("Statistical Rethinking")')
  await page.click('#btn-add-to')
  await page.click('#add-to-menu button:has-text("Experiment")')
  await page.waitForSelector('#project-list .nav-item:has-text("Experiment") .count:text-is("1")')
  const drag = await dragTopic(page, 'Experiment', 'Published')
  assert.equal(drag.enterPrevented, true, 'dragenter is cancelled so Chrome will fire drop')
  await movedToast(page, 'Moved “Experiment” under “Published”')
  await until(async () => (await snapshot()).projects.find((p) => p.name === 'Experiment')?.parent
    === (await snapshot()).projects.find((p) => p.name === 'Published')?.id)
  assert.equal(await page.locator('#project-list .nav-item', { hasText: 'Experiment' }).getAttribute('data-depth'), '1')
  // Chrome delivers dragenter/dragover for All references and then no drop event.
  const lifted = await dragTopic(page, 'Experiment', 'All references', { drop: false })
  assert.equal(lifted.enterPrevented, true, 'All references cancels dragenter')
  await movedToast(page, 'Moved “Experiment” to top level')
  await until(async () => (await snapshot()).projects.find((p) => p.name === 'Experiment')?.parent === undefined)
  assert.equal(await page.locator('#project-list .nav-item', { hasText: 'Experiment' }).getAttribute('data-depth'), '0')
  await dragTopic(page, 'Experiment', 'Published')
  await movedToast(page, 'Moved “Experiment” under “Published”')
  await until(async () => (await snapshot()).projects.find((p) => p.name === 'Experiment')?.parent
    === (await snapshot()).projects.find((p) => p.name === 'Published')?.id)

  await page.click('#project-list .nav-item:has-text("Published")')
  await page.click('#project-rename')
  await page.fill('#name-input', 'Published work')
  await page.click('#name-submit')
  await page.waitForSelector('#project-list .nav-item:has-text("Published work")')

  const topicId = (await snapshot()).projects.find((p) => p.name === 'Published work').id
  await until(async () => (await snapshot()).activeTopic === topicId)
  const doc = fakeDocument()
  const done = httpCommand(server, doc, 'addEditCitation')
  const picker = await page.context().newPage()
  picker.on('pageerror', (e) => page.errors.push(e))
  await picker.goto(await nextPicker())
  await picker.waitForSelector('#pick-rows .row')
  assert.equal(await picker.inputValue('#pick-project'), topicId)
  assert.equal(await picker.locator('#pick-rows .row').count(), 1, 'the picker opens on the topic, including its sub-topic')
  assert.equal(await picker.$('.pdf-mark'), null, 'the picker does not show PDFs')
  await picker.selectOption('#pick-project', { value: '' })
  await until(async () => (await picker.locator('#pick-rows .row').count()) > 1)
  await picker.click('#pick-cancel')
  await done
  assert.equal(doc.fields.length, 0, 'cancel inserts nothing')
  await picker.close().catch(() => {})

  await page.click('#project-delete')
  await page.waitForSelector('#confirm-dialog.roomy[open] #confirm-also:not([hidden])')
  assert.match(await page.textContent('#confirm-text'), /sub-topic/)
  assert.match(await page.textContent('#confirm-text'), /only to this topic/)
  assert.equal((await page.getAttribute('#confirm-ok', 'class') || '').includes('danger'), false, 'Keep references is not a destructive button')
  assert.match(await page.getAttribute('#confirm-also', 'class'), /danger-solid/)
  const dialogBox = await page.$eval('#confirm-dialog', (n) => {
    const box = n.getBoundingClientRect()
    const text = n.querySelector('#confirm-text').getBoundingClientRect()
    const line = parseFloat(getComputedStyle(n.querySelector('#confirm-text')).lineHeight)
    return { width: box.width, textRight: text.right, boxRight: box.right, line }
  })
  assert.ok(dialogBox.width >= 480, `delete dialog width ${dialogBox.width}`)
  assert.ok(dialogBox.textRight <= dialogBox.boxRight + 1, 'delete dialog text stays inside the box')
  assert.ok(dialogBox.line >= 18, `line height ${dialogBox.line}`)
  await assertDialogLaidOut('#confirm-dialog')
  await page.click('#confirm-ok')
  await page.waitForSelector('#view-title:text-is("All references")')
  assert.equal(await page.locator('#project-list .nav-item', { hasText: 'Published work' }).count(), 0)
  assert.equal(await page.locator('#project-list .nav-item', { hasText: 'Experiment' }).count(), 0)
  assert.equal(await page.textContent('#count-all'), String(libraryCount))

  await page.click('#project-new')
  await page.fill('#name-input', 'Solo')
  await page.click('#name-submit')
  await page.waitForSelector('#view-title:text-is("Solo")')
  await page.click('#btn-new')
  await page.click('[data-tab="manual"]')
  await page.fill('#manual-form [name="title"]', 'Topic only paper')
  await page.click('#manual-submit')
  await page.waitForSelector('.rows .row:has-text("Topic only paper")')
  assert.equal(await page.locator('#project-list .nav-item', { hasText: 'Solo' }).locator('.count').textContent(), '1')
  await page.click('#project-delete')
  await page.waitForSelector('#confirm-also:not([hidden])')
  await page.click('#confirm-also')
  await page.waitForSelector('#view-title:text-is("All references")')
  assert.equal(await page.locator('.rows .row:has-text("Topic only paper")').count(), 0)
  assert.equal(await page.textContent('#count-all'), String(libraryCount))
  await shot('60-topics')
})

test('topic chips show two names and +N, with the full list on hover', { skip }, async () => {
  await page.click('.nav-item[data-project=""]')
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    await page.click('#project-new')
    await page.fill('#name-input', name)
    await page.click('#name-submit')
    await page.waitForSelector(`#view-title:text-is("${name}")`)
  }
  await page.click('.nav-item[data-project=""]')
  await page.click('.rows .row:has-text("Statistical Rethinking")')
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    await page.click('#btn-add-to')
    await page.click(`#add-to-menu button:has-text("${name}")`)
    await until(async () => new RegExp(name).test((await page.textContent('#toast')) || ''))
  }
  const tags = page.locator('.rows .row:has-text("Statistical Rethinking") .topic-tags')
  await tags.waitFor()
  assert.deepEqual(await tags.locator('.topic-chip').allTextContents(), ['Alpha', 'Beta', '+1'])
  const cut = await tags.locator('.topic-chip').evaluateAll((chips) => chips.map((c) => c.scrollWidth > c.clientWidth + 1))
  assert.deepEqual(cut, [false, false, false], 'the chips keep their text at normal width')
  const shrink = await tags.evaluate((n) => [getComputedStyle(n).flexShrink, getComputedStyle(n.querySelector('.topic-chip')).flexShrink])
  assert.deepEqual(shrink, ['1', '1'], 'the tags can shrink like the title when space is short')
  assert.equal(await tags.getAttribute('title'), 'Alpha, Beta, Gamma')
  assert.equal(await tags.locator('.more').getAttribute('title'), 'Alpha, Beta, Gamma')
  for (const name of ['Gamma', 'Beta', 'Alpha']) {
    await page.click(`#project-list .nav-item:has-text("${name}")`)
    await page.click('#project-delete')
    await page.waitForSelector('#confirm-dialog[open]')
    await page.click('#confirm-ok')
    await page.waitForSelector('#view-title:text-is("All references")')
  }
})

test('row menu stays usable with several PDFs, and export can include them', { skip }, async () => {
  const item = (await snapshot()).items.find((i) => String(i.title).includes('Statistical Rethinking'))
  const pdf = makePdf({ pages: ['(menu)Tj'] })
  for (const name of ['One.pdf', 'Two.pdf', 'Three.pdf', 'Four.pdf']) {
    const res = await fetch(new URL(`api/files/attach?itemId=${encodeURIComponent(item.id)}&mode=copy`, server.url), {
      method: 'POST', body: pdf,
      headers: { 'Content-Type': 'application/pdf', 'X-Zotlet-Token': server.token, 'X-File-Name': encodeURIComponent(name) },
    })
    assert.equal(res.status, 200, await res.text())
  }
  await page.reload()
  const row = page.locator(`.rows .row[data-id="${item.id}"]`)
  await row.waitFor()
  await row.click({ button: 'right' })
  await page.waitForSelector('#row-menu:not([hidden])')
  const fit = await page.evaluate(() => {
    const menu = document.querySelector('#row-menu')
    const button = (label) => [...menu.children].find((n) => n.tagName === 'BUTTON' && n.textContent.trim().startsWith(label))
    const box = menu.getBoundingClientRect()
    const inside = (el) => {
      if (!el) return false
      const r = el.getBoundingClientRect()
      return r.height > 0 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1
    }
    const head = document.querySelector('.row.head').getBoundingClientRect()
    return {
      scroll: menu.scrollHeight > menu.clientHeight + 2,
      edit: inside(button('Edit')),
      del: inside(button('Delete')),
      open: inside(button('Open PDF')),
      belowHeader: box.top >= head.bottom - 1 || box.right <= head.left + 1,
    }
  })
  assert.equal(fit.scroll, false, 'common actions fit without a scrollbar')
  assert.equal(fit.edit, true)
  assert.equal(fit.del, true)
  assert.equal(fit.open, true)
  assert.equal(fit.belowHeader, true, 'the row menu does not cover the column header')
  await page.click('#row-menu .submenu-trigger:has-text("PDFs")')
  await page.waitForSelector('#row-menu .submenu:not([hidden]) .pdf-line')
  assert.ok(await page.locator('#row-menu .pdf-line').count() >= 4)
  assert.match(await page.locator('#row-menu .pdf-line').first().textContent(), /Remove/)
  assert.match(await page.locator('#row-menu .submenu:not([hidden])').textContent(), /Open in system reader/)
  await page.keyboard.press('Escape')
  await page.click('.nav-item[data-project=""]')
  await page.click('#btn-export')
  await page.waitForSelector('#export-dialog[open]')
  await page.check('#export-pdfs')
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-download')])
  const files = unzipRaw(fs.readFileSync(await download.path()))
  const readme = files['README.txt'].toString('utf8')
  assert.match(readme, /included: files\//)
  assert.match(readme, /stored copy "One.pdf"/)
  assert.ok(Object.keys(files).some((name) => name.endsWith('One.pdf')))
  assert.equal(files[Object.keys(files).find((name) => name.endsWith('One.pdf'))].subarray(0, 5).toString('latin1'), '%PDF-')
})

test('a restarted server asks the open page to reload', { skip }, async () => {
  await page.evaluate(() => sessionStorage.removeItem('zotlet-stale-reload'))
  await page.click('#project-new')
  await page.waitForSelector('#name-dialog[open]')
  await page.route('**/api/ping', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ app: 'zotlet', version: '0.0.0-stale', session: 'not-this-process' }),
  }))
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForSelector('#stale-banner:not([hidden])')
    assert.match(await page.textContent('#stale-banner'), /restarted or updated/)
    assert.equal(await page.$('#name-dialog[open]') !== null, true, 'an open edit is not thrown away')
    assert.equal(page.url(), server.url)
    // The modal dialog makes the rest of the page inert, so close it before using Reload.
    await page.keyboard.press('Escape')
    await page.waitForSelector('#name-dialog', { state: 'hidden' })
    await page.unroute('**/api/ping')
    await Promise.all([page.waitForEvent('load'), page.click('#stale-reload')])
    await page.waitForSelector('.rows .row')
    assert.equal(await page.$('#stale-banner:not([hidden])'), null)
  } finally {
    await page.unroute('**/api/ping').catch(() => {})
  }
})

test('a stale token on an action shows the reload banner and still fails', { skip }, async () => {
  await page.reload()
  await page.waitForSelector('.rows .row')
  await page.evaluate(() => sessionStorage.removeItem('zotlet-stale-reload'))
  await page.route('**/api/projects/create', (route) => route.fulfill({
    status: 403,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'The page is out of date. Reload it.' }),
  }))
  try {
    await page.click('#project-new')
    await page.fill('#name-input', 'Should not be created')
    await page.click('#name-submit')
    await page.waitForSelector('#stale-banner:not([hidden])')
    assert.match(await page.textContent('#name-dialog'), /out of date/)
    assert.equal((await snapshot()).projects.some((p) => p.name === 'Should not be created'), false)
    await page.keyboard.press('Escape')
    await page.unroute('**/api/projects/create')
    await page.reload()
    await page.waitForSelector('.rows .row')
    await page.evaluate(() => sessionStorage.removeItem('zotlet-stale-reload'))
  } finally {
    await page.unroute('**/api/projects/create').catch(() => {})
  }
})

test('with nothing unsaved, a restarted server reloads the page', { skip }, async () => {
  await page.reload()
  await page.waitForSelector('.rows .row')
  await page.evaluate(() => {
    sessionStorage.removeItem('zotlet-stale-reload')
    document.querySelector('dialog[open]')?.close()
  })
  await page.route('**/api/ping', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ app: 'zotlet', version: '9.9.9', session: 'restarted' }),
  }))
  try {
    const loaded = page.waitForEvent('load')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await loaded
    await page.waitForSelector('#stale-banner:not([hidden])')
    assert.match(await page.textContent('#stale-banner'), /restarted or updated/)
  } finally {
    await page.unroute('**/api/ping').catch(() => {})
    await page.evaluate(() => sessionStorage.removeItem('zotlet-stale-reload'))
    await page.reload()
    await page.waitForSelector('.rows .row')
  }
})
