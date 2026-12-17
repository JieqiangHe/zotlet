/*
 * zotlet for WPS Office (WPS 文字): the add-in's document side of Zotero's citation protocol.
 *
 * zotlet (the reference manager, running on this computer) speaks Zotero's "HTTP citing protocol"
 * on 127.0.0.1:23119: it sends a command's next document request with every answer. This file
 * carries those requests out in the WPS document exactly as Zotero's own Word plugin does, so that a
 * .docx written here is the same as one written in Word with Zotero or zotlet, and opens in both:
 *   - citations are ADDIN fields whose code is " ADDIN ZOTERO_ITEM CSL_CITATION {…} ", the
 *     bibliography an " ADDIN ZOTERO_BIBL {…} CSL_BIBLIOGRAPHY " field;
 *   - the document's citation data is in the custom document properties ZOTERO_PREF_1, _2, …
 *     (255 UTF-16 units at a time, never splitting a surrogate pair);
 *   - documents written by Zotero with "store citations as bookmarks" keep working (fieldType
 *     "Bookmark": a ZOTERO_BREF_* bookmark, its code in a property of the same name).
 *
 * No Zotero, no proxy, no third-party code: plain JavaScript and WPS's own object model
 * (window.Application, the same names as Word's). Loaded by index.html, also run in the tests
 * (test/wps.test.js) against an in-memory WPS.
 */
(function (root) {
  'use strict'

  // Word's constants; WPS exposes the same names under wps.Enum, the numbers are the fallback.
  const ENUM = (root.wps && root.wps.Enum) || {}
  const WD_FIELD_ADDIN = ENUM.wdFieldAddin || 81 // wdFieldAddin
  const WD_CHARACTER = ENUM.wdCharacter || 1 // wdCharacter
  const WD_COLLAPSE_START = ENUM.wdCollapseStart || 1
  const WD_COLLAPSE_END = ENUM.wdCollapseEnd || 0
  const WD_LINE_SPACE_EXACTLY = ENUM.wdLineSpaceExactly || 4
  const WD_STYLE_BIBLIOGRAPHY = ENUM.wdStyleBibliography || -266
  const MSO_PROPERTY_TYPE_STRING = (root.wps && root.wps.Enum && root.wps.Enum.msoPropertyTypeString) || 4
  const MAX_CHUNK = 255 // Word's limit for one custom document property
  const SENTINEL = '\uE000' // guards the field result while its text is written, deleted afterwards
  const TEMP_CODE = ' ADDIN ZOTERO_TEMP '
  const PLACEHOLDER = '{Updating}'
  const PREF = 'ZOTERO_PREF'
  const BOOKMARK_PREFIX = 'ZOTERO_'

  // ---------- configuration, connection ----------

  /** `ZotletConfig = { host, port }` in the page (tests), else Zotero's HTTP protocol port. */
  function base() {
    const config = root.ZotletConfig || {}
    const host = config.host || '127.0.0.1'
    const port = Number(config.port || 23119)
    return 'http://' + host + ':' + port + '/connector/'
  }

  const HEADERS = { 'Content-Type': 'application/json', 'X-Zotero-Connector-API-Version': '3', 'X-Zotlet-WPS': '1' }

  async function request(route, body) {
    let response
    try {
      response = await root.fetch(base() + route, { method: 'POST', headers: HEADERS, body: JSON.stringify(body) })
    } catch (e) {
      throw connectionFailure(e)
    }
    if (!response || !response.ok) throw connectionFailure(new Error('zotlet answered ' + (response ? response.status : 'nothing')))
    return response.json()
  }

  function connectionFailure(cause) {
    const error = new Error('Cannot reach zotlet (' + message(cause) + ')')
    error.connection = true
    return error
  }

  function message(e) {
    return e && e.message ? e.message : String(e)
  }

  function warn(text) { if (root.console) root.console.warn('zotlet: ' + text) }

  function say(text) { try { root.alert(text) } catch (e) { warn(text) } }
  function ask(text) { try { return !!root.confirm(text) } catch (e) { return false } }

  function tellConnectionFailure() {
    say('无法连接 zotlet。请先启动 zotlet（双击 start-java.command / start-java.bat，或运行 start-java.sh）并保持其运行，然后回到 WPS 再试一次。\n\n'
      + 'Cannot reach zotlet. Start zotlet (double-click start-java.command / start-java.bat, or run start-java.sh), '
      + 'keep it running, then try again in WPS.')
  }

  function tellFailure(error) {
    warn(message(error))
    say('zotlet 未能完成该操作 / could not do that:\n' + message(error)
      + '\n\n详情见 zotlet 的终端窗口与主文件夹 .zotlet 下的 word.log。\nDetails: the zotlet terminal window and word.log in the .zotlet folder of your home folder.')
  }

  // ---------- the WPS object model (names as in Word's) ----------

  function application() {
    const a = root.Application || (root.wps && root.wps.WpsApplication ? root.wps.WpsApplication() : null)
    if (!a) throw new Error('WPS 文字未就绪 / WPS Writer is not available')
    return a
  }

  function count(collection) {
    if (!collection) return 0
    const n = collection.Count
    return typeof n === 'number' ? n : collection.length || 0
  }

  function at(collection, index) { // Item(1) … Item(Count), like Word's collections
    if (!collection) return null
    try { return collection.Item(index) || null } catch (e) { return null }
  }

  function byKey(collection, key) { // Item(name) where supported, else by scanning
    try { const hit = collection.Item(key); if (hit) return hit } catch (e) { /* fall through */ }
    for (let i = 1; i <= count(collection); i++) { const hit = at(collection, i); if (hit && String(hit.Name) === String(key)) return hit }
    return null
  }

  function idOf(doc) { return String(doc.FullName || doc.Name || '') }

  /** The open document with this id (full path or name), or null when it was closed. */
  function findDocument(id) {
    const docs = application().Documents
    for (let i = 1; i <= count(docs); i++) {
      const d = at(docs, i)
      if (d && (idOf(d) === id || String(d.Name) === id)) return d
    }
    return null
  }

  function activeDocument() {
    const doc = application().ActiveDocument
    if (!doc) throw new Error('No document is open in WPS / WPS 中没有打开的文档')
    return doc
  }

  /** The document a request is about: the one this transaction started in (it may no longer be the active one). */
  function documentOf(id) {
    const doc = id ? findDocument(id) : activeDocument()
    if (!doc) throw new Error('The document was closed / 文档已关闭')
    return doc
  }

  function selection() {
    const a = application()
    const win = a.ActiveWindow
    const sel = (win && win.Selection) || a.Selection
    if (!sel) throw new Error('WPS 没有光标 / WPS has no selection')
    return sel
  }

  function safe(fn, fallback) { try { const v = fn(); return v == null ? fallback : v } catch (e) { return fallback } }

  /** A copy of a range (Range.Duplicate is a property in Word's object model; some hosts make it a method). */
  function copyOf(range) {
    return typeof range.Duplicate === 'function' ? range.Duplicate() : range.Duplicate
  }

  /** A range from `base` (the same story) between two absolute positions. */
  function rangeAt(base, start, end) {
    const r = copyOf(base)
    if (typeof r.SetRange === 'function') r.SetRange(start, end)
    else { r.Collapse(WD_COLLAPSE_START); r.MoveEnd(WD_CHARACTER, end - start) }
    return r
  }

  function positions(range) { return { start: Number(range.Start), end: Number(range.End) } }

  // ---------- fields ----------

  const ITEM = 'ADDIN ZOTERO_ITEM CSL_CITATION', BIBL = 'ADDIN ZOTERO_BIBL', STRIP = 'ADDIN ZOTERO_'

  /** The Zotero field code without "ADDIN ZOTERO_", or null when this is no Zotero field. */
  function zoteroCode(raw) {
    const text = String(raw || '').trim()
    if (text.indexOf(ITEM) === 0) return text.slice(STRIP.length)
    if (text.indexOf(BIBL) === 0) return text.slice(STRIP.length)
    return null
  }

  function isTemp(raw) { return String(raw || '').trim() === 'ADDIN ZOTERO_TEMP' }

  function hashCode(text) {
    let h = 0
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
    return (h >>> 0).toString(36)
  }

  /** A key that does not change while a field is edited (its citation id), so ids survive other fields being removed. */
  function fieldKey(code) {
    if (code.indexOf('ITEM CSL_CITATION') === 0) {
      const m = /"citationID"\s*:\s*"([^"]+)"/.exec(code)
      return 'I' + (m ? m[1] : hashCode(code))
    }
    if (code.indexOf('BIBL') === 0) return 'B'
    return 'X' + hashCode(code)
  }

  /** The field collections of a document: the text, then every footnote (fields in footnotes count too). */
  function containers(doc) {
    const out = [{ key: 'F0', fields: doc.Fields, note: 0, footnote: null }]
    const notes = safe(() => doc.Footnotes, null)
    for (let i = 1; i <= count(notes); i++) {
      const fn = at(notes, i)
      if (fn && fn.Range) out.push({ key: 'F2:' + i, fields: safe(() => fn.Range.Fields, null), note: i, footnote: fn })
    }
    return out
  }

  /**
   * Every Zotero field (and zotlet's own temporary ones) with a stable id, in reading order:
   * by position in the text, a footnote's fields where its reference mark stands.
   */
  function allFields(doc) {
    const seen = {}, out = []
    for (const c of containers(doc)) {
      for (let i = 1; i <= count(c.fields); i++) {
        const field = at(c.fields, i)
        if (!field) continue
        const raw = safe(() => field.Code.Text, null)
        if (raw == null) continue
        const code = zoteroCode(raw)
        const temp = code === null && isTemp(raw)
        if (code === null && !temp) continue
        const key = c.key + ':' + (temp ? 'TEMP' : fieldKey(code))
        seen[key] = (seen[key] || 0) + 1
        const where = positions(c.footnote ? safe(() => c.footnote.Reference, field.Code) : field.Code)
        out.push({ id: seen[key] === 1 ? key : key + '#' + seen[key], field, code: temp ? 'TEMP' : code, noteIndex: c.note, story: c.key, position: where.start })
      }
    }
    out.sort((a, b) => a.position - b.position)
    return out
  }

  function findField(doc, id) {
    const hit = allFields(doc).find((f) => f.id === id)
    if (!hit) throw new Error('The citation ' + id + ' is no longer in the document / 引用域已不在文档中')
    return hit
  }

  function removeTempFields(doc) {
    for (const f of allFields(doc)) if (f.code === 'TEMP') safe(() => f.field.Delete(), null)
  }

  /** The collection the selection is in: the text, or the footnote the cursor is in. */
  function containerOf(doc, sel) {
    const type = Number(safe(() => sel.StoryType, 1))
    if (type === 2) {
      const notes = safe(() => doc.Footnotes, null)
      for (let i = 1; i <= count(notes); i++) {
        const fn = at(notes, i)
        if (!fn || !fn.Range) continue
        const r = positions(fn.Range)
        if (Number(sel.Start) >= r.start && Number(sel.End) <= r.end) return { key: 'F2:' + i, fields: fn.Range.Fields, note: i, footnote: fn }
      }
    }
    return { key: 'F0', fields: doc.Fields, note: 0 }
  }

  // ---------- custom document properties (the document's Zotero data) ----------

  function properties(doc) { return doc.CustomDocumentProperties }

  function propertyValue(doc, key) {
    const p = safe(() => byKey(properties(doc), key), null)
    if (!p) return null
    const v = safe(() => p.Value, null)
    return v == null ? null : String(v)
  }

  /** NAME_1, NAME_2, … joined, in order. */
  function readProperty(doc, name) {
    let out = ''
    for (let i = 1; ; i++) {
      const v = propertyValue(doc, name + '_' + i)
      if (v == null || v === '') break
      out += v
    }
    return out
  }

  /** Removes NAME_* (last one first). */
  function deleteProperty(doc, name) {
    const props = properties(doc)
    for (let i = count(props); i >= 1; i--) {
      const p = at(props, i)
      if (p && String(safe(() => p.Name, '')).indexOf(name + '_') === 0) safe(() => p.Delete(), null)
    }
  }

  /** Pieces of at most 255 UTF-16 units; a piece never ends inside a surrogate pair. */
  function chunks(value) {
    const out = []
    for (let from = 0; from < value.length;) {
      let end = Math.min(value.length, from + MAX_CHUNK)
      const last = value.charCodeAt(end - 1)
      if (end < value.length && last >= 0xD800 && last <= 0xDBFF) end--
      out.push(value.slice(from, end))
      from = end
    }
    return out
  }

  function writeProperty(doc, name, value) {
    deleteProperty(doc, name)
    chunks(String(value == null ? '' : value)).forEach((chunk, k) => properties(doc).Add(name + '_' + (k + 1), false, MSO_PROPERTY_TYPE_STRING, chunk))
  }

  // ---------- bookmarks (documents Zotero wrote with "store citations as bookmarks") ----------

  function bookmarkCode(doc, name) {
    const raw = readProperty(doc, name)
    return raw.indexOf(BOOKMARK_PREFIX) === 0 ? raw.slice(BOOKMARK_PREFIX.length).replace(/ +$/, '') : null
  }

  function bookmarks(doc) {
    const out = []
    const marks = safe(() => doc.Bookmarks, null)
    for (let i = 1; i <= count(marks); i++) {
      const b = at(marks, i)
      if (!b || String(safe(() => b.Name, '')).indexOf(BOOKMARK_PREFIX) !== 0) continue
      const code = bookmarkCode(doc, String(b.Name))
      if (code !== null) out.push({ id: 'B:' + b.Name, code: code, noteIndex: 0, bookmark: b, position: positions(b.Range).start })
    }
    return out.sort((a, b) => a.position - b.position)
  }

  function newBookmarkName() {
    let s = ''
    for (let i = 0; i < 12; i++) s += Math.floor(Math.random() * 16).toString(16)
    return 'ZOTERO_BREF_' + s
  }

  // ---------- rich text ----------

  const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00a0', ndash: '\u2013', mdash: '\u2014', hellip: '\u2026',
    lsquo: '\u2018', rsquo: '\u2019', ldquo: '\u201C', rdquo: '\u201D', laquo: '\u00AB', raquo: '\u00BB', copy: '\u00A9', reg: '\u00AE',
    middot: '\u00B7', bull: '\u2022', times: '\u00D7', deg: '\u00B0', shy: '\u00AD', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009' }
  const ENTITY = /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g

  function decodeEntities(text) {
    if (text.indexOf('&') < 0) return text
    return text.replace(ENTITY, (whole, body) => {
      if (body.charAt(0) === '#') {
        const code = body.charAt(1).toLowerCase() === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
        if (isNaN(code) || code < 0 || code > 0x10FFFF) return whole
        return code > 0xFFFF ? String.fromCodePoint(code) : String.fromCharCode(code)
      }
      const named = NAMED[body.toLowerCase()]
      return named != null ? named : whole
    })
  }

  const FORMAT = { i: 'Italic', b: 'Bold', sup: 'Superscript', sub: 'Subscript', u: 'Underline', sc: 'SmallCaps' }
  const TAG = /^<(\/?)([a-z][a-z0-9]*)([\s\S]*?)>$/i
  const ATTR = /([a-z:_-]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi
  const VOID = { br: 1, hr: 1, img: 1 }

  function attrsOf(text) {
    const out = {}
    text.replace(ATTR, (whole, name, value) => {
      out[name.toLowerCase()] = value == null ? '' : value.replace(/^["']|["']$/g, '')
      return whole
    })
    return out
  }

  /**
   * citeproc's HTML as runs of text with their formatting: [{ text, i, b, sup, sub, u, sc }].
   * A bibliography's entries (<div class="csl-entry">) become paragraphs ("\r" between them); the
   * left margin of a numbered entry ("1. ") is followed by a tab, as in Word with Zotero.
   */
  function htmlToSegments(html) {
    const out = []
    const stack = [{ i: false, b: false, sup: false, sub: false, u: false, sc: false, left: false }]
    let entries = 0
    const text = String(html == null ? '' : html)
    let pos = 0
    const emit = (t, state) => { if (t) { const run = { text: t }; for (const k of Object.keys(FORMAT)) run[k] = state[k]; out.push(run) } }
    while (pos < text.length) {
      const lt = text.indexOf('<', pos)
      if (lt < 0) { emit(decodeEntities(text.slice(pos)), top(stack)); break }
      if (lt > pos) {
        const plain = text.slice(pos, lt)
        if (!/^\s*$/.test(plain) || plain.indexOf('\n') < 0) emit(decodeEntities(plain), top(stack))
      }
      const gt = text.indexOf('>', lt)
      if (gt < 0) break
      pos = gt + 1
      const token = text.slice(lt, gt + 1)
      if (/^<!--/.test(token)) continue
      const m = TAG.exec(token)
      if (!m) continue
      const name = m[2].toLowerCase(), closing = m[1] === '/', selfClosing = /\/>$/.test(token) || VOID[name]
      if (closing) {
        if (stack.length > 1) {
          const popped = stack.pop()
          if (popped.left) emit('\t', top(stack))
        }
        continue
      }
      const attrs = attrsOf(m[3]), cls = attrs.class || '', style = (attrs.style || '').replace(/\s/g, '').toLowerCase()
      if (name === 'div' && /\bcsl-entry\b/.test(cls)) { if (entries++ > 0) emit('\r', top(stack)); stack.push(top(stack)); continue }
      const state = Object.assign({}, top(stack))
      if (name === 'i' || name === 'em') state.i = true
      else if (name === 'b' || name === 'strong') state.b = true
      else if (name === 'sup') state.sup = true
      else if (name === 'sub') state.sub = true
      else if (name === 'u') state.u = true
      else if (name === 'br') emit('\r', state)
      if (style.indexOf('font-variant:small-caps') >= 0) state.sc = true
      if (/\bcsl-left-margin\b/.test(cls)) state.left = true
      if (selfClosing) { emit('', state); continue }
      stack.push(state)
    }
    return out
  }

  function top(stack) { return stack[stack.length - 1] }

  function formatted(state) { return Object.keys(FORMAT).some((k) => state[k]) }

  function resetFormatting(range) {
    const font = range.Font
    for (const k of Object.keys(FORMAT)) font[FORMAT[k]] = false
  }

  function applyFormatting(range, segments) {
    let offset = 1 // the sentinel comes first
    for (const s of segments) {
      const len = s.text.length
      if (len && formatted(s)) {
        const part = rangeAt(range, positions(range).start + offset, positions(range).start + offset + len)
        const font = part.Font
        for (const k of Object.keys(FORMAT)) if (s[k]) font[FORMAT[k]] = true
      }
      offset += len
    }
  }

  /**
   * The text of a field result (or a bookmark), with formatting; returns the range the text occupies.
   * The sentinel keeps the result range from collapsing while it is written (an empty result may lose
   * what is inserted into it); it is deleted once the formatting is in place.
   */
  function writeRich(range, html) {
    const segments = htmlToSegments(html)
    const text = segments.map((s) => s.text).join('')
    if (!text) { range.Text = ''; return rangeAt(range, positions(range).start, positions(range).start) }
    range.Text = SENTINEL + text
    const start = positions(range).start
    resetFormatting(range)
    applyFormatting(range, segments)
    rangeAt(range, start, start + 1).Delete()
    return rangeAt(range, start, start + text.length)
  }

  // ---------- bibliography paragraphs ----------

  let bibliographyStyle = null // what Document.setBibliographyStyle last asked for (twips)

  /** Twips → points for every paragraph of the bibliography field (the paragraph mark after the field included). */
  function formatBibliography(field, style) {
    const result = field.Result
    const r = positions(result)
    const parts = String(safe(() => result.Text, '')).split('\r')
    let offset = 0
    for (let k = 0; k < parts.length; k++) {
      const start = r.start + offset
      const end = k === parts.length - 1 ? r.end + 2 : start + parts[k].length + 1
      const paragraph = rangeAt(result, start, end)
      safe(() => { paragraph.Style = WD_STYLE_BIBLIOGRAPHY }, null)
      safe(() => { paragraph.Style = 'Bibliography' }, null)
      const pf = paragraph.ParagraphFormat
      safe(() => { pf.FirstLineIndent = style.first / 20 }, null)
      safe(() => { pf.LeftIndent = style.body / 20 }, null)
      safe(() => { pf.LineSpacingRule = WD_LINE_SPACE_EXACTLY }, null)
      safe(() => { pf.LineSpacing = style.lineSpacing / 20 }, null)
      safe(() => { pf.SpaceAfter = style.entrySpacing / 20 }, null)
      safe(() => { pf.TabStops.ClearAll() }, null)
      for (const t of style.tabs) safe(() => { pf.TabStops.Add(t / 20, 0, 0) }, null)
      offset += parts[k].length + 1
    }
  }

  /** The paragraph after the bibliography must be its own, or the body text following it gets the bibliography's indents. */
  function ensureParagraphAfter(field) {
    const end = positions(field.Result).end + 1
    const next = rangeAt(field.Result, end, end + 1)
    const text = safe(() => String(next.Text), '')
    if (text && text.charAt(0) !== '\r' && text.charAt(0) !== '\u0007') safe(() => next.InsertBefore('\r'), null)
  }

  function bibliographyFields(doc) { return allFields(doc).filter((f) => f.code.indexOf('BIBL') === 0) }

  // ---------- document requests (what zotlet asks for) ----------

  let tracked = null // Track Changes setting of the transaction's document, restored at the end
  let trackedDoc = null

  function startDocument(doc) {
    removeTempFields(doc)
    const view = safe(() => application().ActiveWindow.View, null)
    safe(() => { view.ShowFieldCodes = false }, null)
    tracked = safe(() => !!doc.TrackRevisions, false)
    trackedDoc = doc
    safe(() => { doc.TrackRevisions = false }, null)
  }

  function finishDocument(doc) {
    if (trackedDoc && doc && idOf(trackedDoc) === idOf(doc)) safe(() => { doc.TrackRevisions = tracked }, null)
    trackedDoc = null
    tracked = null
    bibliographyStyle = null
  }

  function publicField(f) { return { id: f.id, code: f.code, noteIndex: f.noteIndex } }

  const requests = {
    'Application.getActiveDocument': () => {
      const doc = activeDocument()
      return { documentID: idOf(doc), processorName: 'WPS', outputFormat: 'html', supportedNotes: ['footnotes'] }
    },
    'Document.getDocumentData': (doc) => readProperty(doc, PREF),
    'Document.setDocumentData': (doc, data) => { writeProperty(doc, PREF, data); return null },
    'Document.getFields': (doc, fieldType) => {
      const list = fieldType === 'Bookmark' ? bookmarks(doc) : allFields(doc).filter((f) => f.code !== 'TEMP')
      return list.map(publicField)
    },
    'Document.cursorInField': (doc, fieldType) => {
      const sel = selection()
      if (fieldType === 'Bookmark') {
        const marks = safe(() => sel.Bookmarks, null)
        for (let i = 1; i <= count(marks); i++) {
          const b = at(marks, i)
          const code = b ? bookmarkCode(doc, String(safe(() => b.Name, ''))) : null
          if (code !== null) return { id: 'B:' + b.Name, code: code, noteIndex: 0 }
        }
        return null
      }
      const here = containerOf(doc, sel)
      const s = Number(sel.Start), e = Number(sel.End)
      for (const f of allFields(doc)) {
        if (f.story !== here.key || f.code === 'TEMP') continue
        const code = positions(f.field.Code), result = positions(f.field.Result)
        if (s <= result.end + 1 && e >= code.start - 1) return publicField(f)
        if (code.start - 1 > e) break
      }
      return null
    },
    'Document.insertField': (doc, fieldType) => {
      const sel = selection()
      if (fieldType === 'Bookmark') {
        const where = sel.Range
        where.Text = PLACEHOLDER
        const name = newBookmarkName()
        doc.Bookmarks.Add(name, where)
        return { id: 'B:' + name, code: '', noteIndex: 0 }
      }
      const here = containerOf(doc, sel)
      const spot = copyOf(sel.Range) // a copy: collapsing it must not move the user's selection
      if (Number(sel.End) > Number(sel.Start)) spot.Collapse(WD_COLLAPSE_END) // a selection stays, the field goes after it
      const field = here.fields.Add(spot, WD_FIELD_ADDIN, 'ZOTERO_TEMP', false)
      field.Code.Text = TEMP_CODE
      field.Result.Text = PLACEHOLDER
      return { id: here.key + ':TEMP', code: 'TEMP', noteIndex: here.note }
    },
    'Field.setText': (doc, id, text, rich) => {
      if (id.indexOf('B:') === 0) {
        const name = id.slice(2), mark = byKey(doc.Bookmarks, name)
        if (!mark) throw new Error('The citation ' + id + ' is no longer in the document / 引用书签已不在文档中')
        const range = mark.Range
        const written = rich ? writeRich(range, text) : (range.Text = String(text || ''), rangeAt(range, positions(range).start, positions(range).start + String(text || '').length))
        safe(() => doc.Bookmarks.Add(name, written), null)
        return null
      }
      const f = findField(doc, id)
      if (rich) writeRich(f.field.Result, text)
      else f.field.Result.Text = String(text || '')
      if (f.code.indexOf('BIBL') === 0) {
        ensureParagraphAfter(f.field)
        if (bibliographyStyle) formatBibliography(f.field, bibliographyStyle)
      }
      return null
    },
    'Field.setCode': (doc, id, code) => {
      if (id.indexOf('B:') === 0) { writeProperty(doc, id.slice(2), BOOKMARK_PREFIX + code); return null }
      findField(doc, id).field.Code.Text = ' ' + STRIP + code + ' '
      return null
    },
    'Field.removeCode': (doc, id) => {
      if (id.indexOf('B:') === 0) {
        const name = id.slice(2)
        safe(() => byKey(doc.Bookmarks, name).Delete(), null)
        deleteProperty(doc, name)
        return null
      }
      findField(doc, id).field.Unlink()
      return null
    },
    'Document.setBibliographyStyle': (doc, first, body, lineSpacing, entrySpacing, tabs) => {
      bibliographyStyle = { first: Number(first), body: Number(body), lineSpacing: Number(lineSpacing), entrySpacing: Number(entrySpacing), tabs: Array.isArray(tabs) ? tabs.map(Number) : [] }
      for (const f of bibliographyFields(doc)) {
        // The text after the field gets its paragraph first, so it does not take the bibliography's format.
        ensureParagraphAfter(f.field)
        formatBibliography(f.field, bibliographyStyle)
      }
      return null
    },
    'Document.displayAlert': (doc, text, icon, buttons) => {
      if (Number(buttons) === 1) return ask(String(text)) ? 1 : 0
      say(String(text))
      return 0
    },
    'Document.activate': () => { safe(() => application().Activate(), null); return null },
    'Document.complete': (doc) => { finishDocument(doc); return null },
    'Document.convert': (doc, ids, noteIndices, toNoteType) => { convert(doc, ids, toNoteType); return null },
  }

  /**
   * Move citations between the text and footnotes (Zotero's Document.convert). A new field is
   * created where the citation goes and the old one removed; zotlet refreshes the text afterwards.
   */
  function convert(doc, ids, toNoteType) {
    const toFootnote = Number(toNoteType) === 0
    for (const id of Array.isArray(ids) ? ids : []) {
      if (id.indexOf('B:') === 0) continue
      const f = findField(doc, id)
      const code = f.code, plain = safe(() => String(f.field.Result.Text), '')
      const story = f.story
      if (toFootnote && story === 'F0') {
        const spot = copyOf(f.field.Result)
        spot.Collapse(WD_COLLAPSE_START)
        f.field.Delete()
        const footnote = doc.Footnotes.Add(spot)
        const field = footnote.Range.Fields.Add(footnote.Range, WD_FIELD_ADDIN, 'ZOTERO_TEMP', false)
        field.Code.Text = ' ' + STRIP + code + ' '
        field.Result.Text = plain
      } else if (!toFootnote && story.indexOf('F2:') === 0) {
        const footnote = containers(doc).find((c) => c.key === story).footnote
        const reference = footnote.Reference
        const field = doc.Fields.Add(reference, WD_FIELD_ADDIN, 'ZOTERO_TEMP', false)
        field.Code.Text = ' ' + STRIP + code + ' '
        field.Result.Text = plain
        reference.Delete()
      }
    }
  }

  function dispatch(method, args) {
    const fn = requests[method]
    if (!fn) throw new Error('WPS add-in cannot do "' + method + '"')
    const rest = args ? args.slice(1) : []
    return fn(documentOf(args && args[0]), ...rest)
  }

  // ---------- one command ----------

  let busy = false // one command at a time (a second click while one runs is ignored)

  /** Runs one command; true when it ran to Document.complete, false when it was ignored (busy) or failed
   *  (the document is left as it was, the user is told why). Callers must not take true for granted. */
  async function run(command) {
    if (busy) return false
    busy = true
    let docId = null
    let done = false
    try {
      const doc = activeDocument()
      docId = idOf(doc)
      startDocument(doc)
      await execCommand(command)
      done = true
    } catch (e) {
      if (e && e.connection) tellConnectionFailure()
      else tellFailure(e)
    } finally {
      try {
        const doc = docId ? findDocument(docId) : null
        if (doc) { removeTempFields(doc); finishDocument(doc) }
      } catch (e) { warn(message(e)) }
      busy = false
    }
    return done
  }

  /** The execCommand / respond loop: every answer carries the next document request. */
  async function execCommand(command) {
    let step = await request('document/execCommand', { command: command, processorName: 'WPS', outputFormat: 'html', supportedNotes: ['footnotes'] })
    for (let guard = 0; guard < 100000 && step && step.command !== 'Document.complete'; guard++) {
      let value
      try { value = dispatch(step.command, step.arguments || []) }
      catch (e) { value = { error: 'Alert', message: message(e) } }
      step = await request('document/respond', value)
    }
    if (step && step.command === 'Document.complete') safe(() => dispatch(step.command, step.arguments || []), null)
  }

  root.Zotlet = {
    run: run,
    // for tests and for the curious
    htmlToSegments: htmlToSegments,
    chunks: chunks,
    zoteroCode: zoteroCode,
    requests: requests,
  }
})(typeof window !== 'undefined' ? window : globalThis)
