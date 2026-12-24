// zotlet in WPS Office (文字): the CORS rules that let zotlet's add-in (a local WebView) talk to the
// citation service directly, the installer (zotlet wps-install / office-install), and the add-in
// itself — java/wps/wps.js run in an in-memory WPS (test/fakewps.js) against a real zotlet: fields,
// document data, rich text, bibliography layout, footnotes, bookmarks, picker cancel, unlink, and a
// document that goes WPS → Word → WPS unchanged. Skipped when no JDK is installed.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { tempDir } from './helpers.js'
import { ROOT, buildOrSkip, javaServer, answerPicker } from './zotlet.js'
import { createWps, loadAddIn } from './fakewps.js'

const skip = buildOrSkip()
const JAR = path.join(ROOT, 'java', 'build', 'lib', 'zotlet.jar')
const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
const ITEMS = [
  { id: 'olsen2023', type: 'article-journal', title: 'CRISPR screens in <i>Zea mays</i> reveal new regulators', author: [{ family: 'Olsen', given: 'Kai' }, { family: 'Ng', given: 'Mei' }],
    'container-title': 'Nature Plants', issued: { 'date-parts': [[2023, 5]] }, volume: '9', page: '12-20', DOI: '10.1038/s41477-023-0001-1' },
  { id: 'mcelreath2020', type: 'book', title: 'Statistical Rethinking', author: [{ family: 'McElreath', given: 'Richard' }], publisher: 'CRC Press', issued: { 'date-parts': [[2020]] } },
  { id: 'wang2024', type: 'article-journal', title: '苹果对高浓度 CO<sub>2</sub> 的光合响应', author: [{ family: '王', given: '小明' }, { family: '李', given: '四' }],
    'container-title': '园艺学报', issued: { 'date-parts': [[2024]] }, volume: '51', page: '30-38' },
]
const servers = []
after(() => { for (const s of servers) s.close() })

async function start(env = {}, items = ITEMS) {
  const dir = path.join(tempDir(), '.zotlet')
  fs.mkdirSync(path.join(dir, 'styles'), { recursive: true })
  for (const name of ['gb-t-7714-2015-numeric-bilingual.csl', 'gb-t-7714-2015-author-date-bilingual.csl']) {
    fs.copyFileSync(new URL(`./fixtures/styles/${name}`, import.meta.url), path.join(dir, 'styles', name))
  }
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(items))
  const server = await javaServer(dir, { env })
  servers.push(server)
  return server
}

const plain = (value) => JSON.parse(JSON.stringify(value))

// ---------- the server side ----------

test('the WPS add-in may call the citation service from a local WebView (Origin null, file, 127.0.0.1), from nowhere else', { skip }, async () => {
  const { http: port } = await start()
  const base = `http://127.0.0.1:${port}/connector/`
  const preflight = async (headers) => { const res = await fetch(base + 'document/execCommand', { method: 'OPTIONS', headers }); await res.arrayBuffer(); return res }
  const local = await preflight({ Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type, x-zotero-connector-api-version, x-zotlet-wps', 'Access-Control-Request-Private-Network': 'true' })
  assert.equal(local.status, 200)
  assert.equal(local.headers.get('access-control-allow-origin'), '*')
  assert.equal(local.headers.get('access-control-allow-private-network'), 'true')
  assert.equal(local.headers.get('access-control-allow-methods'), 'POST, GET, OPTIONS')
  for (const name of ['Content-Type', 'X-Zotero-Connector-API-Version', 'X-Zotero-Version', 'Zotero-Allowed-Request', 'X-Zotlet-WPS']) assert.ok(local.headers.get('access-control-allow-headers').includes(name), name)
  const served = await preflight({ Origin: 'http://127.0.0.1:23121', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-zotero-connector-api-version' })
  assert.equal(served.headers.get('access-control-allow-origin'), 'http://127.0.0.1:23121', 'the add-in served by zotlet itself is echoed')
  const file = await preflight({ Origin: 'file://', 'Access-Control-Request-Headers': 'zotero-allowed-request' })
  assert.equal(file.headers.get('access-control-allow-origin'), 'file://', 'so is the add-in loaded from the jsaddons folder')
  const foreign = await preflight({ Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-zotlet-wps' })
  assert.equal(foreign.status, 200)
  assert.equal(foreign.headers.get('access-control-allow-origin'), null, 'another site is not allowed, whatever headers it sends')
  const ordinary = await preflight({ Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' })
  assert.equal(ordinary.headers.get('access-control-allow-origin'), null, 'nor a request without the add-in headers (as before)')
  // The request itself carries the same headers.
  const res = await fetch(base + 'ping', { method: 'POST', headers: { Origin: 'null', 'Content-Type': 'application/json', 'X-Zotero-Connector-API-Version': '3', 'X-Zotlet-WPS': '1' }, body: '{}' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), '*')
  assert.equal(res.headers.get('access-control-allow-private-network'), 'true')
  assert.match(await res.text(), /prefs/)
  const marker = await fetch(base + 'ping', { method: 'POST', headers: { Origin: 'http://localhost:23121', 'Content-Type': 'application/json', 'Zotero-Allowed-Request': '1' }, body: '{}' })
  assert.equal(marker.headers.get('access-control-allow-origin'), 'http://localhost:23121')
  await marker.arrayBuffer()
  const evilHost = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/connector/ping', headers: { Host: 'evil.example:23119', Origin: 'null', 'X-Zotlet-WPS': '1' } }, (r) => { r.resume(); resolve(r.statusCode) }).on('error', reject)
  })
  assert.equal(evilHost, 400, 'the Host check comes first')
})

test('zotlet serves its WPS add-in under /wps/ (nothing outside that folder; a CSP for that WebView only)', { skip }, async () => {
  const { url } = await start()
  const index = await fetch(new URL('/wps/', url))
  assert.equal(index.status, 200)
  assert.match(index.headers.get('content-type'), /text\/html/)
  assert.match(index.headers.get('content-security-policy'), /connect-src 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/)
  assert.match(await index.text(), /<script src="wps.js"><\/script>/)
  const script = await fetch(new URL('/wps/wps.js', url))
  assert.match(script.headers.get('content-type'), /javascript/)
  assert.match(await script.text(), /root\.Zotlet = \{/)
  const ribbon = await (await fetch(new URL('/wps/ribbon.xml', url))).text()
  assert.equal((ribbon.match(/<button [^>]*size="normal"/g) || []).length, 5, 'five small text buttons: this WPS shows no add-in images, and a large button would leave the icon area empty')
  assert.doesNotMatch(ribbon, /image=|imageMso=/)
  for (const id of ['zotletAddEditCitation', 'zotletAddEditBibliography', 'zotletRefresh', 'zotletPreferences', 'zotletUnlink']) assert.ok(ribbon.includes(`id="${id}"`), id)
  assert.equal(await (await fetch(new URL('/wps', url))).text(), await (await fetch(new URL('/wps/index.html', url))).text())
  for (const bad of ['/wps/../package.json', '/wps/%2e%2e/package.json', '/wps/images/../../public/app.js', '/wps/nothing.js', '/wps/images', '/wps/images/none.png', '/wps/%E0%A4%A']) {
    const res = await fetch(new URL(bad, url))
    assert.equal(res.status, 404, bad)
    await res.arrayBuffer()
  }
  const page = await fetch(url)
  assert.equal(page.headers.get('content-security-policy'), "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'", "the app's page keeps its strict CSP")
  await page.arrayBuffer()
})

test('zotlet wps-install / office-install: the add-in goes into the jsaddons folder; other add-ins and their list are kept', { skip }, () => {
  const run = (command, env = {}, args = []) => spawnSync('java', [`-Duser.home=${tempDir()}`, '-jar', JAR, command, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', ZOTLET_WORD_MODE: '', ...env } })
  assert.match(spawnSync('java', ['-jar', JAR, 'help'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }).stdout, /wps-install \[--port N\] +put the zotlet tab into WPS Office/)
  const none = run('wps-install')
  if (process.platform === 'darwin') {
    // macOS: WPS's sandbox container or ~/.kingsoft decides; neither is there, so nothing to do.
    assert.equal(none.status, 1, 'no WPS: nothing to do')
    assert.match(none.stdout, /WPS Office was not found/)
  } else {
    // Windows / Linux: an explicit wps-install creates the jsaddons folder in the user's home.
    assert.equal(none.status, 0, none.stdout + none.stderr)
    assert.match(none.stdout, /installed the zotlet tab in WPS/)
  }

  const addons = path.join(tempDir(), 'jsaddons')
  const theirs = '<jsplugin name="their-tool" type="wps" url="http://127.0.0.1:3888/" version="1.0" enable="enable" install="null"/>'
  fs.mkdirSync(path.join(addons, 'zotlet_0.0.1'), { recursive: true })
  fs.writeFileSync(path.join(addons, 'zotlet_0.0.1', 'old.txt'), 'old')
  fs.mkdirSync(path.join(addons, 'their-tool_1.0'))
  fs.writeFileSync(path.join(addons, 'their-tool_1.0', 'keep.txt'), 'keep')
  fs.writeFileSync(path.join(addons, 'publish.xml'), `<?xml version="1.0" encoding="UTF-8"?>\r\n<jsplugins>\r\n  ${theirs}\r\n</jsplugins>\r\n`)
  fs.writeFileSync(path.join(addons, 'jsplugins.xml'), `<jsplugins>${theirs}</jsplugins>`)
  const env = { ZOTLET_WPS_ADDONS_DIR: addons }

  const first = run('wps-install', env)
  assert.equal(first.status, 0, first.stdout + first.stderr)
  assert.match(first.stdout, /installed the zotlet tab in WPS/)
  const installed = path.join(addons, `zotlet_${VERSION}`)
  for (const file of ['index.html', 'main.js', 'wps.js', 'ribbon.xml']) {
    assert.deepEqual(fs.readFileSync(path.join(installed, file)), fs.readFileSync(path.join(ROOT, 'java', 'wps', file)), file)
  }
  assert.equal(fs.existsSync(path.join(addons, 'zotlet_0.0.1')), false, 'the old version folder is removed')
  assert.equal(fs.readFileSync(path.join(addons, 'their-tool_1.0', 'keep.txt'), 'utf8'), 'keep', 'another add-in stays')
  const entry = `<jsplugin name="zotlet" type="wps" url="http://127.0.0.1:23121/wps/" version="${VERSION}" enable="enable_dev" install="null"/>`
  const list = fs.readFileSync(path.join(addons, 'publish.xml'), 'utf8')
  assert.ok(list.includes(entry), 'registered with the url zotlet serves the add-in from')
  assert.ok(list.includes(theirs), 'the other add-in is in the list as it was')
  assert.ok(list.startsWith('<?xml version="1.0" encoding="UTF-8"?>\r\n<jsplugins>'), 'the existing file is edited in place')
  assert.equal(list.split('\r\n').filter((line) => line.includes('name="zotlet"')).length, 1)
  assert.ok(fs.readFileSync(path.join(addons, 'jsplugins.xml'), 'utf8').includes(entry), 'jsplugins.xml is kept in step')
  assert.equal(fs.readdirSync(addons).some((name) => name.includes('.zotlet-tmp')), false, 'no temporary file is left')

  const before = fs.statSync(path.join(addons, 'publish.xml')).mtimeMs
  const again = run('wps-install', env)
  assert.equal(again.status, 0, again.stdout + again.stderr)
  assert.match(again.stdout, /already installed/)
  assert.equal(fs.statSync(path.join(addons, 'publish.xml')).mtimeMs, before, 'nothing is written when the same version is in place')
  assert.equal(fs.readFileSync(path.join(addons, 'publish.xml'), 'utf8'), list)

  // A changed folder is written anew (and still one entry).
  fs.writeFileSync(path.join(installed, 'leftover.txt'), 'x')
  const renewed = run('wps-install', env)
  assert.match(renewed.stdout, /installed the zotlet tab/)
  assert.equal(fs.existsSync(path.join(installed, 'leftover.txt')), false, 'the folder is replaced, not merged')
  assert.equal(fs.readFileSync(path.join(addons, 'publish.xml'), 'utf8'), list)

  // office-install does both; one of the two is enough for success.
  const appData = path.join(tempDir(), 'AppData', 'Roaming')
  fs.mkdirSync(path.join(appData, 'Microsoft', 'Word'), { recursive: true })
  const both = run('office-install', { ...env, ZOTLET_WORD_MODE: 'windows', APPDATA: appData })
  assert.equal(both.status, 0, both.stdout + both.stderr)
  assert.match(both.stdout, /✓ .*Zotero tab.*Word/)
  assert.match(both.stdout, /✓ .*WPS/)
  assert.ok(fs.existsSync(path.join(appData, 'Microsoft', 'Word', 'STARTUP', 'Zotero.dotm')))
  const onlyWps = run('office-install', env)
  assert.equal(onlyWps.status, 0, onlyWps.stdout + onlyWps.stderr)
  assert.match(onlyWps.stdout, /✗ Microsoft Word (was not found|runs on macOS and Windows only)/)
  assert.match(onlyWps.stdout, /✓ .*WPS/)

  const urls = () => fs.readFileSync(path.join(addons, 'publish.xml'), 'utf8')
  const portEnv = { ...env, ZOTLET_PORT: '32142' }
  for (const command of ['wps-install', 'office-install']) {
    assert.equal(run(command, portEnv).status, 0)
    assert.ok(urls().includes('http://127.0.0.1:32142/wps/'))
    assert.equal(run(command, portEnv, ['--port', '32143']).status, 0)
    assert.ok(urls().includes('http://127.0.0.1:32143/wps/'))
    const before = urls()
    assert.equal(run(command, portEnv, ['--port', '65536']).status, 1)
    assert.equal(urls(), before, 'invalid port leaves the add-in list alone')
    assert.ok(urls().includes(theirs))
  }

  // A list that is no list is never overwritten.
  const broken = path.join(tempDir(), 'broken')
  fs.mkdirSync(broken)
  fs.writeFileSync(path.join(broken, 'publish.xml'), '<html>nope</html>')
  const refused = run('wps-install', { ZOTLET_WPS_ADDONS_DIR: broken })
  assert.equal(refused.status, 1, refused.stdout + refused.stderr)
  assert.match(refused.stdout, /publish\.xml is not a WPS add-in list/)
  assert.equal(fs.readFileSync(path.join(broken, 'publish.xml'), 'utf8'), '<html>nope</html>')
})

test('at start zotlet installs the add-in with the port it runs on (ZOTLET_WPS_INSTALL=0 turns that off)', { skip }, async () => {
  const addons = path.join(tempDir(), 'jsaddons')
  fs.mkdirSync(addons)
  const server = await start({ ZOTLET_WPS_INSTALL: '1', ZOTLET_WPS_ADDONS_DIR: addons })
  let list = ''
  for (let k = 0; k < 200 && !list; k++) { await new Promise((r) => setTimeout(r, 20)); list = fs.existsSync(path.join(addons, 'publish.xml')) ? fs.readFileSync(path.join(addons, 'publish.xml'), 'utf8') : '' }
  assert.ok(list.includes(`url="http://127.0.0.1:${new URL(server.url).port}/wps/"`), list)
  const off = path.join(tempDir(), 'off')
  await start({ ZOTLET_WPS_ADDONS_DIR: off })
  await new Promise((r) => setTimeout(r, 300))
  assert.equal(fs.existsSync(path.join(off, 'publish.xml')), false, 'not installed when turned off')
})

// ---------- the add-in in an in-memory WPS ----------

/** zotlet and a WPS with an empty document ("Intro", an empty paragraph, "After"); `click` presses a zotlet-tab button. */
async function inWps() {
  const server = await start()
  const wps = createWps({ text: 'Intro \r\rAfter\r' })
  const addin = loadAddIn(wps, { port: server.http })
  const click = async (command, choose) => {
    const picked = choose ? answerPicker(server, choose) : Promise.resolve(null)
    const ran = await addin.Zotlet.run(command)
    assert.equal(ran, true, `${command} did not run: ${[...addin.warnings, ...addin.alerts].slice(-3).join(' | ') || '(no message)'}`)
    return picked
  }
  return { server, wps, doc: wps.doc, Zotlet: addin.Zotlet, alerts: addin.alerts, questions: addin.questions, click }
}
const data = (doc) => doc.property('ZOTERO_PREF')
const citations = (doc) => doc.fieldList().filter((f) => /^ADDIN ZOTERO_ITEM/.test(f.code))
const bibliography = (doc) => doc.fieldList().find((f) => /^ADDIN ZOTERO_BIBL/.test(f.code))
const textOf = (runs) => runs.map((r) => r.text).join('')
const only = (runs, flag) => runs.filter((r) => r[flag]).map((r) => r.text)
const citationIds = (field) => JSON.parse(field.code.slice(field.code.indexOf('{'))).citationItems.map((c) => c.id)

test('WPS: a first citation with the style choice, rich text, locator / prefix / suffix; editing it inside and right after it', { skip }, async () => {
  const { doc, wps, click, alerts, Zotlet } = await inWps()
  wps.selection.Start = 6 // the end of "Intro "
  await click('addEditCitation', () => ({ ids: ['olsen2023'], style: 'nature', citationItems: [{ id: 'olsen2023', locator: '12', prefix: 'see ', suffix: ', fig. 2' }] }))
  assert.deepEqual(alerts, [])
  let fields = citations(doc)
  assert.equal(fields.length, 1, 'one citation field, the temporary one became it')
  assert.equal(doc.tempFields(), 0)
  assert.match(fields[0].code, /^ADDIN ZOTERO_ITEM CSL_CITATION \{"citationID":"[A-Za-z0-9]{8}","properties":\{"formattedCitation":/)
  assert.match(data(doc), /^<data data-version="3" zotero-version="6\.0\.0"><session id="[A-Za-z0-9]{8}"\/><style id="http:\/\/www\.zotero\.org\/styles\/nature" hasBibliography="1" bibliographyStyleHasBeenSet="0"\/><prefs><pref name="fieldType" value="Field"\/>/)
  assert.equal(doc.text(), 'Intro ' + textOf(fields[0].runs) + '\r\rAfter\r', 'the citation is where the cursor was; the other paragraphs are intact')
  assert.deepEqual(only(fields[0].runs, 'sup'), [textOf(fields[0].runs)], 'Nature prints the whole citation as one superscript run')
  assert.match(textOf(fields[0].runs), /^see 1, p\. 12,? fig\. 2$/, 'prefix, number with page locator, suffix')
  assert.ok(['i', 'b', 'sub', 'u', 'sc'].every((flag) => fields[0].runs.every((r) => !r[flag])), 'nothing else is formatted')
  const code = JSON.parse(fields[0].code.slice(fields[0].code.indexOf('{')))
  assert.deepEqual([code.citationItems[0].locator, code.citationItems[0].prefix, code.citationItems[0].suffix], ['12', 'see', ', fig. 2'])
  assert.equal(code.properties.formattedCitation, `<sup>${textOf(fields[0].runs)}</sup>`)
  assert.match(code.citationItems[0].uris[0], /^http:\/\/zotero\.org\/users\/local\/zotlet\/items\/[A-Z0-9]{8}$/, 'a Zotero item URI')
  assert.equal(code.citationItems[0].itemData.id, 'olsen2023', 'the embedded item')
  assert.equal([...doc.props.keys()].filter((k) => k.startsWith('ZOTERO_PREF_')).length, Math.ceil(data(doc).length / 255), 'the document data is split into pieces of 255')

  // The cursor inside the citation: Add/Edit Citation edits it.
  wps.selection.Start = doc.main.fields()[0].Result.Start + 2
  await click('addEditCitation', () => ({ ids: ['mcelreath2020'] }))
  fields = citations(doc)
  assert.equal(fields.length, 1, 'edited in place')
  assert.deepEqual(citationIds(fields[0]), ['mcelreath2020'])
  assert.equal(textOf(fields[0].runs), '1')
  // The cursor right after the citation (the character before it is the field's end): still that citation.
  wps.selection.Start = doc.main.fields()[0].Result.End + 1
  const spec = await click('addEditCitation', () => null)
  assert.equal(spec.selected[0], 'mcelreath2020', 'the citation before the cursor was opened for editing')
  assert.equal(spec.mode, 'cite')
  assert.equal(citations(doc).length, 1, 'cancelling changes nothing')
  assert.equal(doc.tempFields(), 0)
  // Somewhere else: a new, second citation.
  wps.selection.Start = doc.pos(doc.text().indexOf('After'))
  await click('addEditCitation', () => ({ ids: ['olsen2023'] }))
  fields = citations(doc)
  assert.equal(fields.length, 2)
  assert.deepEqual(fields.map((f) => textOf(f.runs)), ['1', '2'], 'the second citation gets the next number')
  assert.equal(doc.text(), 'Intro 1\r\r2After\r')

  // The HTML → runs conversion, and the document-data pieces.
  assert.deepEqual(plain(Zotlet.htmlToSegments('<i>a</i><b>b</b><sup>c</sup><sub>d</sub><u>e</u><span style="font-variant:small-caps">f</span>&amp;&#x1F600;&ndash;g')),
    [{ text: 'a', i: true, b: false, sup: false, sub: false, u: false, sc: false }, { text: 'b', i: false, b: true, sup: false, sub: false, u: false, sc: false },
      { text: 'c', i: false, b: false, sup: true, sub: false, u: false, sc: false }, { text: 'd', i: false, b: false, sup: false, sub: true, u: false, sc: false },
      { text: 'e', i: false, b: false, sup: false, sub: false, u: true, sc: false }, { text: 'f', i: false, b: false, sup: false, sub: false, u: false, sc: true },
      { text: '&\u{1F600}–g', i: false, b: false, sup: false, sub: false, u: false, sc: false }])
  const bibRuns = plain(Zotlet.htmlToSegments('<div class="csl-bib-body">\n  <div class="csl-entry">\n    <div class="csl-left-margin">1. </div><div class="csl-right-inline">A <i>jour</i> <b>1</b>.</div>\n  </div>\n  <div class="csl-entry">B &amp; C</div>\n</div>'))
  assert.equal(bibRuns.map((r) => r.text).join(''), '1. \tA jour 1.\rB & C', 'entries become paragraphs; the number is followed by a tab')
  assert.deepEqual(bibRuns.filter((r) => r.i).map((r) => r.text), ['jour'])
  assert.deepEqual(bibRuns.filter((r) => r.b).map((r) => r.text), ['1'])
  assert.deepEqual(plain(Zotlet.htmlToSegments('<span class="nocase">N</span><a href="x">y</a><em>e</em><strong>s</strong>')), [{ text: 'N', i: false, b: false, sup: false, sub: false, u: false, sc: false }, { text: 'y', i: false, b: false, sup: false, sub: false, u: false, sc: false },
    { text: 'e', i: true, b: false, sup: false, sub: false, u: false, sc: false }, { text: 's', i: false, b: true, sup: false, sub: false, u: false, sc: false }], 'other tags only carry their text')
  assert.deepEqual(plain(Zotlet.chunks('x'.repeat(254) + '\u{1F600}' + 'y'.repeat(300))).map((c) => c.length), [254, 255, 47], 'pieces of at most 255 units that keep a surrogate pair together')
  assert.deepEqual(plain(Zotlet.chunks('中文'.repeat(200))).map((c) => c.length), [255, 145])
})

test('WPS: the bibliography takes Document.setBibliographyStyle (twips → points) and keeps the text after it in a paragraph of its own', { skip }, async () => {
  const { server, doc, wps, click } = await inWps()
  const port = server.http
  wps.selection.Start = 6
  await click('addEditCitation', () => ({ ids: ['olsen2023', 'mcelreath2020'], style: 'nature' }))
  // The bibliography in the empty second paragraph.
  wps.selection.Start = doc.pos(doc.text().indexOf('\r') + 1) // the empty second paragraph
  await click('addEditBibliography')
  let bib = bibliography(doc)
  assert.ok(bib, 'bibliography field')
  assert.equal(doc.fieldList().length, 2)
  assert.equal(doc.tempFields(), 0)
  let paragraphs = doc.main.paragraphs()
  assert.deepEqual(paragraphs.map((p) => p.text.replace(/\t/g, '⇥').slice(0, 14)), ['Intro 1,2', '1.⇥Olsen, K. &', '2.⇥McElreath, ', 'After'], 'the bibliography replaced the empty paragraph')
  assert.match(paragraphs[1].text, /^1\.\tOlsen, K\. & Ng, M\. CRISPR screens in Zea mays reveal new regulators\. Nature Plants 9, 12–20 \(2023\)\.$/, 'the whole first entry')
  assert.equal(bib.text.split('\r').length, 2, 'two entries in one field: ' + JSON.stringify(bib.text))
  assert.match(bib.text, /^1\.\tOlsen[\s\S]*\r2\.\tMcElreath/)
  const format = paragraphs[1].format
  assert.equal(format.style, 'Bibliography')
  assert.equal(format.line, 24, 'Nature line spacing 2 → 480 twips → 24 pt')
  assert.equal(format.rule, 4)
  assert.equal(format.after, 0)
  assert.ok(format.left > 10 && format.left < 40, 'in points: ' + format.left)
  assert.equal(format.first, -format.left, 'hanging indent')
  assert.deepEqual(format.tabs.map((t) => [t.position, t.alignment, t.leader]), [[format.left, 0, 0]], 'one tab stop at the left indent')
  assert.deepEqual(paragraphs[3].format, { first: 0, left: 0, line: 12, rule: 0, after: 0, tabs: [], style: 'Normal' }, 'the paragraph after the bibliography is untouched')
  assert.ok(only(bib.runs, 'i').includes('Zea mays') && only(bib.runs, 'i').includes('Nature Plants'), 'italic species name and journal')
  assert.ok(only(bib.runs, 'b').includes('9'), 'Nature prints the volume bold')

  // A third citation, in "After": the bibliography grows and every entry is formatted.
  wps.selection.Start = doc.pos(doc.text().indexOf('After') + 5)
  await click('addEditCitation', () => ({ ids: ['wang2024'] }))
  await click('refresh')
  bib = bibliography(doc)
  paragraphs = doc.main.paragraphs()
  assert.deepEqual(paragraphs.map((p) => p.text.replace(/\t/g, '⇥').slice(0, 12)), ['Intro 1,2', '1.⇥Olsen, K.', '2.⇥McElreath', '3.⇥王小明 & 李四.', 'After3'], 'one paragraph per entry')
  assert.ok(paragraphs.slice(1, 4).every((p) => p.format.style === 'Bibliography' && p.format.first === -p.format.left && p.format.line === 24), 'every bibliography paragraph is formatted')
  assert.ok(only(bib.runs, 'sub').includes('2'), 'the CO<sub>2</sub> of the third title is subscript')
  assert.equal(paragraphs[4].format.first, 0, 'the body paragraph keeps its own format')

  // A bibliography put into a paragraph that has text: the text after it gets a paragraph of its own.
  const other = createWps({ text: 'Tail\r' })
  const second = loadAddIn(other, { port: port })
  const doc2 = other.doc
  doc2.rebuild(['Intro ', null, '\rTail\r'], [{ code: 'ITEM CSL_CITATION {"citationID":"abcd1234","properties":{},"citationItems":[{"id":"olsen2023","itemData":{"id":"olsen2023","type":"article-journal","title":"CRISPR screens in <i>Zea mays</i>","author":[{"family":"Olsen","given":"K"}],"issued":{"date-parts":[[2023]]}}}]}', text: '1' }],
    { ZOTERO_PREF_1: '<data data-version="3" zotero-version="6.0.0"><session id="abcd1234"/><style id="http://www.zotero.org/styles/nature" hasBibliography="1" bibliographyStyleHasBeenSet="0"/><prefs><pref name="fieldType" value="Field"/></prefs></data>' })
  other.selection.Start = doc2.pos(doc2.text().indexOf('Tail'))
  const click2 = async (command, choose) => {
    const picked = choose ? answerPicker(server, choose) : Promise.resolve(null)
    const ran = await second.Zotlet.run(command)
    assert.equal(ran, true, `${command} did not run: ${[...second.warnings, ...second.alerts].slice(-3).join(' | ') || '(no message)'}`)
    return picked
  }
  await click2('refresh')
  await click2('addEditBibliography')
  paragraphs = doc2.main.paragraphs()
  // On failure, say what the document holds: the fields, the picker requests and any alert (a picker nobody
  // answered, or a session error, leaves the bibliography out while the citation stays).
  const held = { fields: doc2.fieldList().map((f) => f.code.slice(0, 60)), temps: doc2.tempFields(), pickers: server.opened.length, alerts: second.alerts.slice(), text: JSON.stringify(doc2.text()) }
  assert.deepEqual(paragraphs.map((p) => p.text.replace(/\t/g, '⇥').slice(0, 10)), ['Intro 1', '1.⇥Olsen, ', 'Tail'], 'a paragraph mark was inserted after the bibliography: ' + JSON.stringify(held))
  assert.equal(paragraphs[1].format.style, 'Bibliography')
  assert.equal(paragraphs[2].format.first, 0, 'and "Tail" is not formatted as a bibliography')
  assert.equal(doc2.tempFields(), 0)
})

test('WPS: Document Preferences switches between Nature and the GB/T 7714—2015 styles (installed under Styles); Refresh renumbers', { skip }, async () => {
  const { doc, wps, click } = await inWps()
  wps.selection.Start = 6
  await click('addEditCitation', () => ({ ids: ['olsen2023'], style: 'nature' }))
  wps.selection.Start = doc.pos(doc.text().length - 1)
  await click('addEditCitation', () => ({ ids: ['wang2024'] }))
  wps.selection.Start = doc.pos(doc.text().indexOf('\r') + 1)
  await click('addEditBibliography')
  assert.deepEqual(citations(doc).map((f) => f.text), ['1', '2'])
  await click('setDocPrefs', () => ({ style: 'gb-t-7714-2015-numeric-bilingual' }))
  await click('refresh')
  assert.match(data(doc), /zotero-chinese\.com\/styles\/GB-T-7714—2015（顺序编码，双语）"/)
  assert.match(data(doc), /<pref name="fieldType" value="Field"\/>/)
  assert.deepEqual(citations(doc).map((f) => f.text), ['[1]', '[2]'], 'numeric brackets')
  let bib = bibliography(doc)
  assert.match(bib.text, /^\[1\]/m)
  assert.match(bib.text, /王/)
  assert.equal(bib.text.split('\r').length, 2)
  const format = doc.main.paragraphs()[1].format
  assert.equal(format.line, 12, 'GB/T: single line spacing → 240 twips → 12 pt')
  await click('setDocPrefs', () => ({ style: 'gb-t-7714-2015-author-date-bilingual' }))
  await click('refresh')
  assert.match(citations(doc)[1].text, /王.*2024/, 'Chinese author-date citation: ' + citations(doc)[1].text)
  assert.match(citations(doc)[0].text, /Olsen.*2023/)
  bib = bibliography(doc)
  assert.equal(format.style, 'Bibliography')
  assert.ok(doc.main.paragraphs()[1].format.first < 0, 'hanging indent for the author-date style')
  await click('setDocPrefs', () => ({ style: 'nature' }))
  await click('refresh')
  assert.deepEqual(citations(doc).map((f) => f.text), ['1', '2'])
  assert.match(data(doc), /bibliographyStyleHasBeenSet="1"/)
  assert.match(data(doc), /^<data data-version="3" zotero-version="6\.0\.0">/)
  assert.equal(doc.tempFields(), 0)
})

test('WPS: cancelling the picker leaves no temporary field; Unlink Citations turns the fields into plain text', { skip }, async () => {
  const server = await start()
  const wps = createWps({ text: 'Intro \r\rAfter\r' })
  const { doc, selection } = wps
  let answer = false // what the add-in's question gets
  const addin = loadAddIn(wps, { port: server.http, confirm: () => answer })
  const click = async (command, choose) => {
    const picked = choose ? answerPicker(server, choose) : Promise.resolve(null)
    const ran = await addin.Zotlet.run(command)
    assert.equal(ran, true, `${command} did not run: ${[...addin.warnings, ...addin.alerts].slice(-3).join(' | ') || '(no message)'}`)
    return picked
  }
  selection.Start = 6
  await click('addEditCitation', () => null)
  assert.equal(doc.fieldList().length, 0, 'nothing is inserted')
  assert.equal(doc.tempFields(), 0, 'the temporary field is removed')
  assert.equal(doc.text(), 'Intro \r\rAfter\r')
  selection.Start = 6
  await click('addEditCitation', () => ({ ids: ['mcelreath2020'], style: 'cell' }))
  selection.Start = doc.pos(doc.text().length - 1)
  await click('addEditBibliography')
  const before = doc.text()
  assert.equal(doc.fieldList().length, 2)
  await click('removeCodes')
  assert.equal(addin.questions.length, 1, 'the question was asked')
  assert.match(addin.questions[0], /plain text\?/)
  assert.equal(doc.fieldList().length, 2, 'Cancel keeps every field')
  answer = true
  await click('removeCodes')
  assert.equal(doc.fieldList().length, 0, 'OK: unlinked')
  assert.equal(doc.main.fields().length, 0, 'no field marker remains')
  assert.equal(doc.text(), before, 'the text stays as it was')
  assert.equal(doc.tempFields(), 0)
  assert.deepEqual(addin.alerts, [])
})

test('WPS: a citation in a footnote is found, formatted and refreshed there', { skip }, async () => {
  const server = await start()
  const wps = createWps({ text: 'Intro \rAfter\r' })
  const { doc, selection } = wps
  doc.rebuild(['Intro ', '\u0002', ' text\r'], [], {})
  doc.footnotes.push({ reference: doc.main.chars.indexOf('\u0002'), start: 0, end: 1 })
  doc.notes.splice(0, 0, '\r')
  doc.notes.reparagraph()
  const addin = loadAddIn(wps, { port: server.http })
  const click = async (command, choose) => {
    const picked = choose ? answerPicker(server, choose) : Promise.resolve(null)
    const ran = await addin.Zotlet.run(command)
    assert.equal(ran, true, `${command} did not run: ${[...addin.warnings, ...addin.alerts].slice(-3).join(' | ') || '(no message)'}`)
    return picked
  }
  selection.StoryType = 2
  selection.Start = 0
  await click('addEditCitation', () => ({ ids: ['olsen2023'], style: 'science' }))
  assert.equal(doc.tempFields(), 0)
  assert.equal(doc.main.fields().length, 0, 'nothing in the text itself')
  let fields = doc.fieldList(doc.notes)
  assert.equal(fields.length, 1, 'the citation is in the footnote')
  assert.equal(JSON.parse(fields[0].code.slice(fields[0].code.indexOf('{'))).properties.noteIndex, 1)
  assert.match(fields[0].text, /^\(1\)$/)
  assert.deepEqual(plain(addin.Zotlet.requests['Document.getFields'](doc, 'Field')).map((f) => [f.id.startsWith('F2:1:'), f.noteIndex, f.code.slice(0, 4)]), [[true, 1, 'ITEM']])
  // The cursor in the footnote, right after the citation: editing it.
  const inNote = doc.notes.fields()[0].Result
  selection.Start = inNote.End + 1
  const spec = await click('addEditCitation', () => ({ ids: ['olsen2023', 'wang2024'] }))
  assert.equal(spec.selected[0], 'olsen2023')
  fields = doc.fieldList(doc.notes)
  assert.equal(fields.length, 1, 'still one citation, now with two references')
  assert.match(fields[0].text, /^\(1, 2\)$/)
  await click('refresh')
  assert.equal(doc.noteText(), fields[0].text + '\r', 'refreshed in place')
  assert.equal(doc.text(), 'Intro \u0002 text\r')
})

test('WPS: a document Zotero wrote with bookmarks (fieldType "Bookmark") is read and refreshed as such', { skip }, async () => {
  const server = await start()
  const wps = createWps({ text: 'Intro (1) rest\r' })
  const { doc } = wps
  const mark = doc.Range(6, 9)
  doc.Bookmarks.Add('ZOTERO_BREF_abc123def456', mark)
  const bookmarkCode = 'ZOTERO_ITEM CSL_CITATION {"citationID":"abcd1234","properties":{},"citationItems":[{"id":"olsen2023","uris":["http://zotero.org/users/local/zotlet/items/ABCDE"],"itemData":{"id":"olsen2023","type":"article-journal","title":"CRISPR screens in <i>Zea mays</i> reveal new regulators","author":[{"family":"Olsen","given":"Kai"}],"issued":{"date-parts":[[2023]]}}}]}'
  const chunks = createWps() && loadAddIn(createWps(), { port: 1 }).Zotlet.chunks(bookmarkCode)
  chunks.forEach((chunk, k) => doc.CustomDocumentProperties.Add(`ZOTERO_BREF_abc123def456_${k + 1}`, false, 4, chunk))
  doc.CustomDocumentProperties.Add('ZOTERO_PREF_1', false, 4, '<data data-version="3" zotero-version="7.0.11"><session id="Zs1"/><style id="http://www.zotero.org/styles/nature" hasBibliography="1" bibliographyStyleHasBeenSet="1"/><prefs><pref name="fieldType" value="Bookmark"/></prefs></data>')
  const addin = loadAddIn(wps, { port: server.http })
  assert.equal(await addin.Zotlet.run('refresh'), true)
  assert.deepEqual(doc.bookmarks().map((b) => [b.name, b.text]), [['ZOTERO_BREF_abc123def456', '1']], 'the bookmark survives the refresh with the new text')
  assert.equal(doc.main.fields().length, 0, 'no field was added')
  assert.match(doc.property('ZOTERO_BREF_abc123def456'), /^ZOTERO_ITEM CSL_CITATION \{"citationID":"abcd1234"/)
  assert.match(doc.property('ZOTERO_PREF'), /<pref name="fieldType" value="Bookmark"\/>/, 'the stored type is kept')
  assert.equal(addin.alerts.length, 0)
})

test('WPS → Word → WPS: fields, document data and numbering survive the round trip', { skip }, async () => {
  const { server, doc, wps, click } = await inWps()
  wps.selection.Start = 6
  await click('addEditCitation', () => ({ ids: ['olsen2023'], style: 'nature' }))
  wps.selection.Start = doc.pos(doc.text().indexOf('\r') + 1)
  await click('addEditBibliography')
  wps.selection.Start = doc.pos(doc.text().indexOf('After') + 5)
  await click('addEditCitation', () => ({ ids: ['mcelreath2020'] }))
  await click('refresh')
  const fromWps = { props: Object.fromEntries(doc.props), fields: doc.fieldList().map((f) => ({ code: f.code.replace(/^ADDIN ZOTERO_/, ''), text: f.text })) }
  assert.deepEqual(fromWps.fields.map((f) => f.code.slice(0, 4)), ['ITEM', 'BIBL', 'ITEM'])
  assert.deepEqual(fromWps.fields.map((f) => f.text.replace(/\t[\s\S]*$/, '')), ['1', '1.', '2'])
  assert.match(fromWps.fields[1].text, /^1\.\tOlsen, K\. & Ng, M\. CRISPR screens in Zea mays reveal new regulators\. /)
  assert.match(doc.property('ZOTERO_PREF'), /<pref name="fieldType" value="Field"\/>/)

  // The same document in Word (test/fake-word.mjs stands in for Word): refresh, then one more citation.
  const dir = path.join(tempDir(), '.zotlet')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(ITEMS))
  const docFile = path.join(path.dirname(dir), 'word-document.json')
  const toWord = ({ props, fields }) => fs.writeFileSync(docFile, JSON.stringify({ name: 'Paper.docx', props, cursor: null, alerts: [], answer: 1, bibliographyStyle: null, trackRevisions: true, completed: 0, inits: [],
    fields: fields.map((f, k) => ({ id: `F0:${k + 1}`, type: 'Field', code: f.code, text: f.text, rich: true })) }))
  toWord(fromWps)
  const FAKE = path.join(ROOT, 'test', 'fake-word.mjs')
  const word = await javaServer(dir, { env: { ZOTLET_WORD_MODE: 'mac', ZOTLET_WORD_HELPER: `${process.execPath} ${FAKE} ${docFile}` } })
  servers.push(word)
  const wordDoc = () => JSON.parse(fs.readFileSync(docFile, 'utf8'))
  const wordData = () => Object.keys(wordDoc().props).filter((k) => k.startsWith('ZOTERO_PREF_')).sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1])).map((k) => wordDoc().props[k]).join('')
  const completed = async (n) => { for (let k = 0; k < 1000 && (!fs.existsSync(docFile) || wordDoc().completed < n); k++) await new Promise((r) => setTimeout(r, 20)); assert.ok(wordDoc().completed >= n, `${n} Word commands`) }
  const press = async (command, choose) => {
    const res = await fetch(`http://127.0.0.1:${word.http}/integration/macWordCommand?agent=MacWord16&command=${command}&document=/Applications/Microsoft%20Word.app/&templateVersion=2`)
    assert.equal(res.status, 200)
    if (choose) await answerPicker(word, choose)
  }
  await press('refresh')
  await completed(1)
  let w = wordDoc()
  assert.match(wordData(), /^<data data-version="3"/)
  assert.match(wordData(), /<pref name="fieldType" value="Field"\/>/, 'Word keeps the type WPS wrote')
  assert.equal(w.fields.length, 3)
  await press('addEditCitation', () => ({ ids: ['wang2024'] }))
  await completed(2)
  w = wordDoc()
  assert.equal(w.fields.length, 4, 'a third citation, added in Word')
  assert.ok(w.fields.every((f) => f.type === 'Field'))
  assert.match(w.fields[3].code, /^ITEM CSL_CITATION \{"citationID":"[A-Za-z0-9]{8}"/)
  assert.deepEqual(JSON.parse(w.fields[3].code.slice(w.fields[3].code.indexOf('{'))).citationItems.map((c) => c.id), ['wang2024'])
  assert.match(wordData(), /<pref name="fieldType" value="Field"\/>/)

  // Back in WPS: Word's fields and data, refreshed once more.
  doc.rebuild(['Intro ', null, '\r', null, '\rAfter', null, ' and ', null, '\r'], w.fields.map((f) => ({ code: f.code, text: f.text })), w.props)
  await click('refresh')
  let fields = doc.fieldList()
  assert.equal(fields.length, 4)
  assert.ok(doc.main.fields().every((x) => x.Type === 81), 'ADDIN fields')
  assert.match(doc.property('ZOTERO_PREF'), /^<data data-version="3" zotero-version="6\.0\.0">/)
  assert.match(doc.property('ZOTERO_PREF'), /<pref name="fieldType" value="Field"\/>/)
  assert.deepEqual(citations(doc).map((f) => f.text), ['1', '2', '3'], 'numbered in order, as Word numbers them')
  const bib = bibliography(doc)
  assert.equal(bib.text.split('\r').length, 3)
  assert.match(bib.text.replace(/\t/g, '⇥'), /^1\.⇥Olsen[\s\S]*\r2\.⇥McElreath[\s\S]*\r3\.⇥王/)
  assert.ok(doc.main.paragraphs().some((p) => p.format.style === 'Bibliography' && p.format.first < 0), 'the bibliography paragraphs are formatted again')
  assert.deepEqual(doc.main.paragraphs().map((p) => p.text.replace(/\t/g, '⇥').slice(0, 8)), ['Intro 1', '1.⇥Olsen', '2.⇥McElr', '3.⇥王小明 &', 'After2 a'], 'the layout is the one Word worked on')
  // Word once more with what WPS wrote last: still Field, still version 3, every citation there.
  toWord({ props: Object.fromEntries(doc.props), fields: fields.map((f) => ({ code: f.code.replace(/^ADDIN ZOTERO_/, ''), text: f.text })) })
  await press('refresh')
  await completed(1)
  w = wordDoc()
  assert.match(wordData(), /<pref name="fieldType" value="Field"\/>/)
  assert.match(wordData(), /^<data data-version="3"/)
  assert.deepEqual(w.fields.filter((f) => /^ITEM/.test(f.code)).map((f) => JSON.parse(f.code.slice(f.code.indexOf('{'))).citationItems.map((c) => c.id)), [['olsen2023'], ['mcelreath2020'], ['wang2024']])
  assert.equal(server.alerts.length, 0)
})

test('WPS: a second click while one runs is ignored; a lost connection or a closed document is reported, never left half-done', { skip }, async () => {
  const { wps, alerts, server } = await inWps()
  const offline = loadAddIn(wps, { port: 1 })
  await offline.Zotlet.run('refresh')
  assert.equal(offline.alerts.length, 1)
  assert.match(offline.alerts[0], /无法连接 zotlet[\s\S]*Cannot reach zotlet/)
  assert.equal(wps.doc.tempFields(), 0)
  const online = loadAddIn(wps, { port: server.http })
  // Two clicks at once: the second is ignored while the first waits for the picker.
  wps.selection.Start = 6
  const first = online.Zotlet.run('addEditCitation')
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(await online.Zotlet.run('addEditCitation'), false, 'ignored')
  await answerPicker(server, () => ({ ids: ['olsen2023'], style: 'nature' }))
  assert.equal(await first, true)
  assert.equal(wps.doc.fieldList().length, 1, 'one citation')
  assert.equal(wps.doc.tempFields(), 0)
  assert.deepEqual(online.alerts, [])
  assert.equal(alerts.length, 0)
})
