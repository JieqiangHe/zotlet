// Starting the real zotlet (java/build/lib/zotlet.jar) for the tests, a fake internet for its
// lookups, and an in-memory word processor document that answers Zotero's document requests over
// the HTTP citing protocol (23119), the way zotlet's WPS add-in does.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const JAR = path.join(ROOT, 'java', 'build', 'lib', 'zotlet.jar')

/** Build zotlet once per test file; a reason to skip the tests when that is not possible. */
export function buildOrSkip() {
  const hasJava = spawnSync('javac', ['-version']).status === 0 && spawnSync('java', ['-version']).status === 0
  if (!hasJava) return 'no JDK installed'
  // npm test builds once before the test files run (they run one after another).
  if (process.env.ZOTLET_SKIP_BUILD && fs.existsSync(JAR)) return false
  const built = spawnSync('sh', [path.join(ROOT, 'scripts', 'build-java.sh')], { cwd: ROOT, encoding: 'utf8' })
  return built.status === 0 ? false : `the Java build failed: ${built.stderr || built.stdout}`
}

/** A local HTTP server answering https://host/path requests (sent as /host/path) with `internet(url)`. */
export async function startInternet(internet) {
  const server = http.createServer(async (req, res) => {
    try {
      const r = await internet(`https://${req.url.slice(1)}`, { headers: req.headers })
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'text/plain' })
      res.end(Buffer.from(await r.arrayBuffer()))
    } catch { req.socket.destroy() }
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  server.base = `http://127.0.0.1:${server.address().port}`
  return server
}

/** zotlet, started like the launcher does (ZOTLET_HOME is the folder holding .zotlet). */
export function javaServer(dir, { fetchBase, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('java', ['-jar', JAR, 'web', '--port', '0', '--http-port', '0'], {
      env: { ...process.env, ZOTLET_HOME: path.dirname(dir), ZOTLET_FETCH_BASE: fetchBase || '',
        ZOTLET_PICKER: 'web', ZOTLET_OPEN_LOG: 'stdout', NO_COLOR: '1', ZOTLET_WORD_MODE: '', ZOTLET_WORD_INSTALL: '0', ZOTLET_WPS_INSTALL: '0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const opened = [], alerts = [], pdfOpens = [], info = {}
    let out = '', err = ''
    child.stderr.on('data', (d) => { err += d })
    child.stdout.on('data', (d) => {
      out += d
      for (;;) {
        const nl = out.indexOf('\n')
        if (nl < 0) break
        const line = out.slice(0, nl).trim()
        out = out.slice(nl + 1)
        if (line.startsWith('open-pdf: ')) pdfOpens.push(line.slice('open-pdf: '.length).trim())
        else if (line.startsWith('open: ')) opened.push(line.slice(6))
        if (line.startsWith('alert: ')) alerts.push(line.slice(7))
        let m
        if ((m = /zotlet .+?(http:\/\/127\.0\.0\.1:\d+\/)/.exec(line))) info.url = m[1]
        if ((m = /citations: on \(port (\d+)\)/.exec(line))) {
          info.http = Number(m[1])
          clearTimeout(startTimer)
          fetch(info.url).then((r) => r.text()).then((html) => {
            resolve({ name: 'java', ...info, opened, alerts, pdfOpens, token: /name="zotlet-token" content="([0-9a-f]+)"/.exec(html)[1], close: () => child.kill(),
              // (for failure messages: did the process stop, and what did it print?)
              state: () => `pid ${child.pid}, exit ${child.exitCode ?? '-'} ${child.signalCode ?? ''}; stderr: ${err.slice(-2000)}` })
          }, reject)
        }
      }
    })
    child.on('exit', (code) => reject(new Error(`java exited (${code}): ${err}`)))
    // Only while starting: a started server must live until the test closes it.
    const startTimer = setTimeout(() => { if (!info.http) { child.kill(); reject(new Error(`zotlet did not start within 60 s: ${err}`)) } }, 60000)
    startTimer.unref()
  })
}

/** In-memory word processor document answering the document RPCs (as in integration.test.js). */
export function fakeDocument({ outputFormat = 'rtf', data = '', processorName = 'Test' } = {}) {
  const doc = { data, fields: [], cursor: null, alerts: [], completed: 0, bibliographyStyle: null, answer: 1, outputFormat, processorName }
  let next = 1
  const field = (id) => doc.fields.find((f) => f.id === id)
  doc.handle = (method, args) => {
    switch (method.replace('_', '.')) {
      case 'Application.getActiveDocument': return [3, 'doc-1', { outputFormat }]
      case 'Document.getDocumentData': return doc.data
      case 'Document.setDocumentData': doc.data = args[1]; return null
      case 'Document.cursorInField': { const f = doc.cursor && field(doc.cursor); return f ? [f.id, f.code, 0] : null }
      case 'Document.insertField': { const f = { id: `f${next++}`, code: '', text: '' }; doc.fields.push(f); return [f.id, f.code, 0] }
      case 'Document.getFields': return [doc.fields.map((f) => f.id), doc.fields.map((f) => f.code), doc.fields.map(() => 0)]
      case 'Field.setCode': field(args[1]).code = args[2]; return null
      case 'Field.setText': field(args[1]).text = args[2]; return null
      case 'Field.removeCode': field(args[1]).code = ''; return null
      case 'Document.setBibliographyStyle': doc.bibliographyStyle = args.slice(1); return null
      case 'Document.displayAlert': doc.alerts.push(args[1]); return doc.answer
      case 'Document.complete': doc.completed++; return null
      default: throw new Error(`unexpected RPC ${method}`)
    }
  }
  return doc
}

/**
 * One command over the HTTP citing protocol (23119), as zotlet's WPS add-in sends it: each response
 * carries the next document request. `doc.handle(method, args)` answers them; `extraDocInfo` is what
 * the client says about itself (processorName "WPS" gives Word-compatible fields and document data).
 * Resolves with the picker spec (if any).
 */
export async function httpCommand(server, doc, command, choose, extraDocInfo = {}) {
  const base = `http://127.0.0.1:${server.http}/connector/`
  const post = async (route, body, headers = {}) => {
    const res = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zotero-Connector-API-Version': '3', ...headers }, body: JSON.stringify(body) })
    assert.equal(res.status, 200, `${server.name} ${route}`)
    return res.json()
  }
  let spec = null
  const picked = choose ? answerPicker(server, choose).then((s) => { spec = s }) : Promise.resolve()
  let step = await post('document/execCommand', { command, docId: 'doc-1', ...extraDocInfo })
  while (step.command !== 'Document.complete') {
    let value = doc.handle(step.command, step.arguments)
    if (step.command === 'Application.getActiveDocument') value = { documentID: 'doc-1', outputFormat: doc.outputFormat, processorName: doc.processorName, ...extraDocInfo }
    else if (step.command === 'Document.insertField' || step.command === 'Document.cursorInField') value = value && { id: value[0], code: value[1], noteIndex: 0 }
    else if (step.command === 'Document.getFields') value = value[0].map((id, k) => ({ id, code: value[1][k], noteIndex: 0 }))
    step = await post('document/respond', value)
  }
  doc.completed++
  await picked
  return spec
}

/** Answer the next picker the server opens: pick/get, then pick/done with `choose(spec)`. */
export async function answerPicker(server, choose) {
  for (let k = 0; !server.opened.length; k++) {
    if (k > 3000) throw new Error(`${server.name}: picker was never opened`)
    await new Promise((r) => setTimeout(r, 10))
  }
  const url = new URL(server.opened.shift())
  const headers = { 'Content-Type': 'application/json', 'X-Zotlet-Token': server.token }
  const id = url.searchParams.get('id')
  const spec = await (await fetch(new URL('/api/pick/get', url), { method: 'POST', headers, body: JSON.stringify({ id }) })).json()
  const answer = choose(spec)
  await fetch(new URL('/api/pick/done', url), { method: 'POST', headers, body: JSON.stringify({ id, ...(answer || { cancel: true }) }) })
  return spec
}

export function unzipRaw(buffer) {
  const files = {}
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  let p = buffer.readUInt32LE(end + 16)
  for (let k = buffer.readUInt16LE(end + 10); k > 0; k--) {
    const size = buffer.readUInt32LE(p + 20), nameLength = buffer.readUInt16LE(p + 28), extra = buffer.readUInt16LE(p + 30), comment = buffer.readUInt16LE(p + 32)
    const offset = buffer.readUInt32LE(p + 42), name = buffer.toString('utf8', p + 46, p + 46 + nameLength)
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28)
    files[name] = zlib.inflateRawSync(buffer.subarray(start, start + size))
    p += 46 + nameLength + extra + comment
  }
  return files
}

export function unzip(buffer) {
  return Object.fromEntries(Object.entries(unzipRaw(buffer)).map(([name, data]) => [name, data.toString('utf8')]))
}
