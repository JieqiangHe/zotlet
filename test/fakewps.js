// An in-memory WPS 文字 for test/wps.test.js: the object model zotlet's add-in uses (Application,
// Documents, Selection, Range, Fields, Footnotes, Bookmarks, CustomDocumentProperties, Font,
// ParagraphFormat, TabStops), with Word's text-stream semantics:
//   - a field is  \u0013 code \u0014 result \u0015  (all four parts take positions; Range.Text hides them and
//     shows the result), a paragraph ends with "\r", a footnote reference in the text is "\u0002";
//   - text takes the formatting of the place it is written; every paragraph carries its own
//     paragraph format; footnotes share one story (StoryType 2) like in Word.
import fs from 'node:fs'
import vm from 'node:vm'
import path from 'node:path'
import { ROOT } from './zotlet.js'

const BEGIN = '\u0013', SEP = '\u0014', END = '\u0015', NOTE_REF = '\u0002'
const FLAGS = ['i', 'b', 'sup', 'sub', 'u', 'sc']

class Story {
  constructor(id, type) { this.id = id; this.type = type; this.chars = []; this.fmt = []; this.para = []; this.tag = [] }
  get length() { return this.chars.length }
  /** What Range.Text shows: results, not field codes or markers. */
  visible(from, to) {
    let out = '', inCode = false
    for (let k = from; k < to && k < this.chars.length; k++) {
      const c = this.chars[k]
      if (c === BEGIN) { inCode = true; continue }
      if (c === SEP) { inCode = false; continue }
      if (c === END) continue
      if (inCode) continue
      out += c
    }
    return out
  }
  /** Insert text at `at`, replacing `removed` chars; returns the new length. */
  splice(at, removed, text) {
    const before = this.chars.slice(0, at), after = this.chars.slice(at + removed)
    const model = this.fmt[Math.min(at, this.fmt.length) - 1] || this.fmt[at] || newFlags()
    const added = [...text]
    this.chars = before.concat(added, after)
    this.fmt = this.fmt.slice(0, at).concat(added.map(() => (removed > 0 ? Object.assign({}, this.fmt[at]) : Object.assign({}, model))), this.fmt.slice(at + removed))
    this.para = this.para.slice(0, at).concat(added.map(() => null), this.para.slice(at + removed))
    this.tag = this.tag.slice(0, at).concat(added.map(() => null), this.tag.slice(at + removed))
    // Field markers keep their objects; a paragraph mark in the new text starts a new paragraph for what follows.
    if (text.includes('\r')) for (let k = at + added.length; k < this.chars.length && this.chars[k] !== '\r'; k++) if (this.tag[k] === null) this.para[k] = null
    this.retag()
    this.reparagraph()
    return added.length - removed
  }
  /** Text written between a field's begin and separate markers belongs to its code (hidden, like the markers). */
  retag() {
    let field = null, inCode = false
    for (let k = 0; k < this.chars.length; k++) {
      const t = this.tag[k]
      if (t && t.kind === 'begin') { field = t.field; inCode = true; continue }
      if (t && t.kind === 'sep') { inCode = false; continue }
      if (t && t.kind === 'end') { field = null; inCode = false; continue }
      if (inCode && field && t === null) this.tag[k] = { kind: 'code', field }
    }
  }
  reparagraph() {
    let current = null
    for (let k = 0; k < this.chars.length; k++) {
      if (this.para[k]) current = this.para[k]
      else if (!current) current = newParagraph()
      this.para[k] = current
      if (this.chars[k] === '\r') current = Object.assign(newParagraph(), current)
    }
  }
  paragraphs() {
    const out = []
    let start = 0
    for (let k = 0; k < this.chars.length; k++) {
      if (this.chars[k] === '\r') { out.push({ start, end: k + 1, text: this.visible(start, k), format: this.para[start] }); start = k + 1 }
    }
    if (start < this.chars.length) out.push({ start, end: this.chars.length, text: this.visible(start, this.chars.length), format: this.para[start] })
    return out
  }
  fields() {
    const out = []
    for (let k = 0; k < this.chars.length; k++) {
      const t = this.tag[k]
      if (t && t.kind === 'begin' && !out.includes(t.field)) out.push(t.field)
    }
    return out
  }
}

function newFlags() { return { i: false, b: false, sup: false, sub: false, u: false, sc: false } }
function newParagraph() { return { first: 0, left: 0, line: 12, rule: 0, after: 0, tabs: [], style: 'Normal' } }

let fieldSeq = 0

class Range {
  constructor(doc, story, start, end) { this.doc = doc; this.story = story; this._start = start; this._end = end }
  get Start() { return this._start }
  get End() { return this._end }
  set Start(v) { this._start = v }
  set End(v) { return void (this._end = v) }
  get StoryType() { return this.story.type }
  get Text() { return this.story.visible(this._start, this._end) }
  set Text(value) {
    const text = String(value == null ? '' : value)
    // A bookmark whose text is replaced is gone (Word does the same; the caller adds it again).
    for (const [name, b] of this.doc.bookmarkList) if (b.story === this.story && b.start >= this._start && b.end <= this._end) this.doc.bookmarkList.delete(name)
    const delta = this.story.splice(this._start, this._end - this._start, text)
    this.doc.shift(this.story, this._start, delta)
    this._end = this._start + text.length
  }
  get Font() { return new Font(this) }
  get ParagraphFormat() { return new ParagraphFormat(this) }
  get Fields() { return new Fields(this.doc, this.story, this._start, this._end) }
  get Style() { const p = this.story.para[this._start]; return p ? p.style : 'Normal' }
  set Style(value) {
    const name = this.doc.styleName(value)
    for (const p of this.touchedParagraphs()) p.style = name
  }
  touchedParagraphs() {
    const out = new Set()
    for (let k = this._start; k < this._end && k < this.story.length; k++) if (this.story.para[k] && this.story.tag[k] === null) out.add(this.story.para[k])
    if (out.size === 0 && this.story.para[this._start]) out.add(this.story.para[this._start])
    return [...out]
  }
  get Duplicate() { return new Range(this.doc, this.story, this._start, this._end) }
  SetRange(start, end) { this._start = start; this._end = end; return this }
  Collapse(direction) { if (direction === 1) this._end = this._start; else this._start = this._end; return this }
  MoveStart(count) { this._start = Math.max(0, this._start + count); return count }
  MoveEnd(count) { this._end = Math.max(this._start, Math.min(this.story.length, this._end + count)); return count }
  InsertAfter(text) { this.Text = this.Text + text; return this }
  InsertBefore(text) {
    const added = [...String(text)].length
    this.story.splice(this._start, 0, String(text))
    this.doc.shift(this.story, this._start, added)
    this._end += added
    return this
  }
  Delete() {
    const removed = this._end - this._start
    this.Text = ''
    this._end = this._start
    return removed
  }
  /** Characters with their formatting: [{ text, i, b, … }], equal neighbours joined. */
  runs() {
    const out = []
    let inCode = false
    for (let k = this._start; k < this._end && k < this.story.length; k++) {
      const c = this.story.chars[k]
      if (c === BEGIN) { inCode = true; continue }
      if (c === SEP) { inCode = false; continue }
      if (c === END || inCode) continue
      const f = this.story.fmt[k] || newFlags(), last = out[out.length - 1]
      if (last && FLAGS.every((key) => last[key] === !!f[key])) last.text += c
      else out.push(Object.assign({ text: c }, Object.fromEntries(FLAGS.map((key) => [key, !!f[key]]))))
    }
    return out
  }
}

class Font {
  constructor(range) { this.range = range }
  set(name, value) {
    for (let k = this.range._start; k < this.range._end && k < this.range.story.length; k++) {
      if (this.range.story.tag[k] !== null) continue
      const f = (this.range.story.fmt[k] = this.range.story.fmt[k] || newFlags())
      f[name] = !!value
    }
  }
  get(name) {
    const f = this.range.story.fmt[this.range._start]
    return f ? f[name] : undefined
  }
}
for (const [prop, key] of [['Italic', 'i'], ['Bold', 'b'], ['Superscript', 'sup'], ['Subscript', 'sub'], ['Underline', 'u'], ['SmallCaps', 'sc']]) {
  Object.defineProperty(Font.prototype, prop, { get() { return this.get(key) }, set(v) { this.set(key, v) } })
}

class ParagraphFormat {
  constructor(range) { this.range = range }
  set(name, value) { for (const p of this.range.touchedParagraphs()) p[name] = value }
  get(name) { const p = this.range.story.para[this.range._start]; return p ? p[name] : undefined }
  get TabStops() {
    const paragraphs = this.range.touchedParagraphs()
    return {
      ClearAll: () => paragraphs.forEach((p) => { p.tabs = [] }),
      Add: (position, alignment, leader) => paragraphs.forEach((p) => p.tabs.push({ position, alignment, leader })),
    }
  }
}
for (const [prop, name] of [['FirstLineIndent', 'first'], ['LeftIndent', 'left'], ['LineSpacing', 'line'], ['LineSpacingRule', 'rule'], ['SpaceAfter', 'after']]) {
  Object.defineProperty(ParagraphFormat.prototype, prop, { get() { return this.get(name) }, set(v) { this.set(name, v) } })
}

class Field {
  constructor(doc, story) { this.doc = doc; this.story = story; this.seq = ++fieldSeq; this.Type = 81 }
  index(kind) { return this.story.tag.findIndex((t) => t && t.field === this && t.kind === kind) }
  get Code() { return new Range(this.doc, this.story, this.index('begin') + 1, this.index('sep')) }
  get Result() { return new Range(this.doc, this.story, this.index('sep') + 1, this.index('end')) }
  Unlink() {
    // The field becomes plain text: its markers and code go, the result (with its formatting) stays.
    const end = this.index('end'), begin = this.index('begin'), sep = this.index('sep')
    this.story.splice(end, 1, '')
    this.doc.shift(this.story, end, -1)
    this.story.splice(begin, sep - begin + 1, '')
    this.doc.shift(this.story, begin, -(sep - begin + 1))
  }
  Delete() {
    const begin = this.index('begin'), removed = this.index('end') - begin + 1
    this.story.splice(begin, removed, '')
    this.doc.shift(this.story, begin, -removed)
  }
}

class Fields {
  constructor(doc, story, start, end) { this.doc = doc; this.story = story; this.start = start; this.end = end }
  get Count() { return this.story.fields().filter((f) => { const b = f.index('begin'); return b >= this.start && b < this.end }).length }
  Item(i) { return this.story.fields().filter((f) => { const b = f.index('begin'); return b >= this.start && b < this.end })[i - 1] || null }
  Add(range, type, text) {
    const field = new Field(this.doc, range.story)
    const code = type === 81 ? ` ADDIN ${text || ''} `.replace(/ +$/, ' ') : ` ${text || ''} `
    const at = range._start
    ;[...BEGIN + code + SEP + END].forEach((c, k) => {
      const tag = c === BEGIN ? { kind: 'begin', field } : c === SEP ? { kind: 'sep', field } : c === END ? { kind: 'end', field } : { kind: 'code', field }
      range.story.tag.splice(at + k, 0, tag)
    })
    range.story.chars.splice(at, 0, ...[...BEGIN + code + SEP + END])
    range.story.fmt.splice(at, 0, ...Array(code.length + 3).fill(null))
    range.story.para.splice(at, 0, ...Array(code.length + 3).fill(null))
    range.story.retag()
    range.story.reparagraph()
    this.doc.shift(range.story, at, code.length + 3)
    return field
  }
}

class Footnote {
  constructor(doc, index) { this.doc = doc; this.index = index }
  get entry() { return this.doc.footnotes[this.index - 1] }
  get Reference() { const e = this.entry; return new Range(this.doc, this.doc.main, e.reference, e.reference + 1) }
  get Range() { const e = this.entry; return new Range(this.doc, this.doc.notes, e.start, e.end) }
  Delete() {
    const e = this.entry
    this.doc.main.splice(e.reference, 1, '')
    this.doc.shift(this.doc.main, e.reference, -1)
    this.doc.notes.splice(e.start, e.end - e.start, '')
    this.doc.shift(this.doc.notes, e.start, -(e.end - e.start))
    this.doc.footnotes.splice(this.index - 1, 1)
  }
}

export function createWps({ text = 'Paper\r', name = 'Paper.docx', fullName = '/Users/me/Paper.docx' } = {}) {
  const doc = { Name: name, FullName: fullName, TrackRevisions: false, props: new Map(), bookmarkList: new Map(), footnotes: [] }
  doc.main = new Story('main', 1)
  doc.notes = new Story('notes', 2)
  doc.main.splice(0, 0, text)
  doc.main.reparagraph()
  doc.styles = new Set(['Normal', 'Bibliography'])
  doc.styleName = (value) => {
    const n = value === -266 || value === '-266' ? 'Bibliography' : String(value)
    if (!doc.styles.has(n)) throw new Error(`no style ${value}`)
    return n
  }
  /** Positions after `at` move by `delta`; bookmarks in this story follow. */
  /** Text inserted at `at` (removed when `delta` < 0) moves what follows; a range that contains `at` grows. */
  const move = (range, at, delta) => {
    if (at < range.start || (at === range.start && range.start === range.end)) { range.start += delta; range.end += delta }
    else if (at <= range.end) range.end = Math.max(range.start, range.end + delta)
  }
  const movePoint = (point, at, delta) => (at <= point ? point + delta : point)
  doc.shift = (story, at, delta) => {
    if (delta === 0) return
    if (story === doc.main) {
      for (const b of doc.bookmarkList.values()) if (b.story === story) move(b, at, delta)
      for (const e of doc.footnotes) e.reference = movePoint(e.reference, at, delta)
      moveSelection(story, at, delta)
    } else if (story === doc.notes) doc.shiftNotes(at, delta)
  }
  doc.shiftNotes = (at, delta) => { for (const e of doc.footnotes) move(e, at, delta); moveSelection(doc.notes, at, delta) }
  /** The cursor moves with the text around it, as in a word processor. */
  let selection
  function moveSelection(story, at, delta) {
    if (!selection) return
    if ((story === doc.main && selection.StoryType !== 2) || (story === doc.notes && selection.StoryType === 2)) {
      selection._start = movePoint(selection._start, at, delta)
      selection._end = Math.max(selection._start, movePoint(selection._end, at, delta))
    }
  }

  Object.defineProperty(doc, 'Content', { get: () => new Range(doc, doc.main, 0, doc.main.length) })
  doc.Range = (start, end) => new Range(doc, doc.main, start, end == null ? doc.main.length : end)
  Object.defineProperty(doc, 'Fields', { get: () => new Fields(doc, doc.main, 0, doc.main.length) })
  doc.Footnotes = {
    get Count() { return doc.footnotes.length },
    Item: (i) => (doc.footnotes[i - 1] ? new Footnote(doc, i) : null),
    Add: (range) => {
      const at = range._start
      doc.main.splice(at, 0, NOTE_REF)
      doc.shift(doc.main, at, 1)
      const start = doc.notes.length
      doc.notes.splice(start, 0, '\r')
      doc.notes.retag()
      doc.notes.reparagraph()
      doc.footnotes.push({ reference: at, start, end: start + 1 })
      return new Footnote(doc, doc.footnotes.length)
    },
  }
  doc.Bookmarks = {
    get Count() { return doc.bookmarkList.size },
    Item: (key) => {
      const names = [...doc.bookmarkList.keys()]
      const n = typeof key === 'number' ? names[key - 1] : key
      if (!doc.bookmarkList.has(n)) throw new Error(`no bookmark ${key}`)
      const b = doc.bookmarkList.get(n)
      return { Name: n, Range: new Range(doc, doc.main, b.start, b.end), Delete: () => doc.bookmarkList.delete(n) }
    },
    Add: (n, range) => {
      if (doc.bookmarkList.has(n)) throw new Error(`bookmark ${n} exists`)
      doc.bookmarkList.set(n, { story: range.story, start: range._start, end: range._end })
      return doc.Bookmarks.Item(n)
    },
  }
  doc.CustomDocumentProperties = {
    get Count() { return doc.props.size },
    Item: (key) => {
      const keys = [...doc.props.keys()]
      const n = typeof key === 'number' ? keys[key - 1] : key
      if (!doc.props.has(n)) throw new Error(`no property ${key}`)
      return { Name: n, get Value() { return doc.props.get(n) }, set Value(v) { doc.props.set(n, String(v)) }, Delete: () => doc.props.delete(n) }
    },
    Add: (n, linkToSource, type, value) => {
      if (doc.props.has(n)) throw new Error(`property ${n} exists`)
      if (type !== 4) throw new Error(`only string properties (type 4) are supported`)
      if (String(value).length > 255) throw new Error(`property ${n} is longer than 255 characters`)
      doc.props.set(n, String(value))
      return doc.CustomDocumentProperties.Item(n)
    },
  }
  Object.defineProperty(doc, 'Styles', { get: () => ({ Item: (v) => doc.styleName(v) }) })
  doc.Activate = () => { app.ActiveDocument = doc }

  selection = {
    StoryType: 1, Type: 1, _start: 0, _end: 0,
    get Start() { return this._start }, set Start(v) { this._start = v; this._end = v },
    get End() { return this._end }, set End(v) { this._end = v },
    get Range() { return new Range(doc, this.StoryType === 2 ? doc.notes : doc.main, this._start, this._end) },
    get Bookmarks() {
      const story = this.StoryType === 2 ? doc.notes : doc.main
      const names = [...doc.bookmarkList.entries()].filter(([, b]) => b.story === story && b.start < this._end && b.end > this._start).map(([n]) => n)
      return { get Count() { return names.length }, Item: (i) => doc.Bookmarks.Item(typeof i === 'number' ? names[i - 1] : i) }
    },
  }
  const app = {
    Documents: { get Count() { return app.docs.length }, Item: (i) => (typeof i === 'number' ? app.docs[i - 1] : app.docs.find((d) => d.Name === i || d.FullName === i)) || null },
    docs: [doc], ActiveDocument: doc, Selection: selection,
    ActiveWindow: { Selection: selection, View: { ShowFieldCodes: false } },
    Activate: () => {},
  }

  // What the tests look at.
  doc.text = () => doc.main.visible(0, doc.main.length)
  doc.noteText = () => doc.notes.visible(0, doc.notes.length)
  /** The story position of a character of the visible text (positions count the hidden field parts too). */
  doc.pos = (visibleIndex, story = doc.main) => {
    let seen = 0
    for (let k = 0; k < story.length; k++) {
      if (story.tag[k] === null) { if (seen === visibleIndex) return k; seen++ }
    }
    return story.length
  }
  /** A document with exactly these Zotero fields ({ code without "ADDIN ZOTERO_", text }) and properties; null = a field slot. */
  doc.rebuild = (skeleton, fields, props) => {
    doc.main = new Story('main', 1)
    doc.notes = new Story('notes', 2)
    doc.bookmarkList.clear()
    doc.footnotes = []
    doc.props = new Map(Object.entries(props || {}))
    let at = 0
    const rest = [...fields]
    for (const part of skeleton) {
      if (part === null) {
        const f = rest.shift()
        const field = doc.Fields.Add(doc.Range(at, at), 81, 'X')
        field.Code.Text = ' ADDIN ZOTERO_' + f.code + ' '
        field.Result.Text = String(f.text || '').replace(/<[^>]+>/g, '')
        at = field.index('end') + 1
      } else {
        doc.main.splice(at, 0, part)
        at += part.length
      }
    }
    doc.main.retag()
    doc.main.reparagraph()
  }
  doc.fieldList = (story = doc.main) => story.fields().map((f) => ({ code: f.Code.Text.trim(), text: f.Result.Text, runs: f.Result.runs(), type: f.Type }))
  doc.tempFields = () => [...doc.main.fields(), ...doc.notes.fields()].filter((f) => f.Code.Text.trim() === 'ADDIN ZOTERO_TEMP').length
  doc.property = (name) => { let out = ''; for (let i = 1; doc.props.has(`${name}_${i}`); i++) out += doc.props.get(`${name}_${i}`); return out }
  doc.bookmarks = () => [...doc.bookmarkList.keys()].map((n) => ({ name: n, text: doc.Bookmarks.Item(n).Range.Text }))
  return { app, doc, selection }
}

/** zotlet's add-in (java/wps/wps.js) loaded into a context with this WPS, a real fetch and the given port. */
export function loadAddIn(wps, { port, alert, confirm } = {}) {
  const source = fs.readFileSync(path.join(ROOT, 'java', 'wps', 'wps.js'), 'utf8')
  const alerts = [], questions = [], warnings = []  // warnings: what the add-in tells the user about a failure
  const context = vm.createContext({
    Application: wps.app, wps: null, ZotletConfig: { port }, console: { ...console, warn: (t) => warnings.push(String(t)) },
    fetch: (url, init) => fetch(url, init),
    alert: (t) => { alerts.push(String(t)); if (alert) alert(t) },
    confirm: (t) => { questions.push(String(t)); return confirm ? confirm(t) : true },
  })
  vm.runInContext(source, context, { filename: 'wps.js' })
  return { Zotlet: context.Zotlet, alerts, questions, warnings }
}
