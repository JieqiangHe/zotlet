// Topics (子仓库): a nestable tree in place of the flat project list.
// Headless: the API and the files, with no desktop. The browser checks live in ui.test.js.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tempDir } from './helpers.js'
import { buildOrSkip, javaServer } from './zotlet.js'

const skip = buildOrSkip()

async function call(server, route, body) {
  const res = await fetch(new URL(`api/${route}`, server.url), body === undefined
    ? { headers: { 'X-Zotlet-Token': server.token } }
    : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zotlet-Token': server.token }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() }
}

const byName = (projects, name) => projects.find((p) => p.name === name)

/** What opening a topic shows: its own references and those of every topic under it. */
function rollup(projects, id) {
  const nodes = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const p of projects) if (p.parent && nodes.has(p.parent) && !nodes.has(p.id)) { nodes.add(p.id); grew = true }
  }
  const ids = new Set()
  for (const p of projects) if (nodes.has(p.id)) for (const itemId of p.itemIds) ids.add(itemId)
  return ids
}

test('old projects become top-level topics and keep their references', { skip }, async () => {
  const dir = path.join(tempDir(), '.zotlet')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify([
    { id: 'keep-me', type: 'book', title: 'Old', note_from_zotero: 'x' },
    { id: 'other', type: 'article-journal', title: 'Other paper' },
  ]))
  fs.writeFileSync(path.join(dir, 'web-state.json'), JSON.stringify({
    version: 1, roots: ['/old'], activeProject: 'p1',
    projects: [
      { id: 'p1', name: 'Old project', itemIds: ['keep-me', 'keep-me', 'gone'], color: 'red' },
      { id: 'p2', name: 'Second', itemIds: ['other'], parent: 'missing' },
      { id: 'loop-a', name: 'Loop A', itemIds: [], parent: 'loop-b' },
      { id: 'loop-b', name: 'Loop B', itemIds: ['keep-me'], parent: 'loop-a' },
    ],
  }))
  const s = await javaServer(dir)
  try {
    const state = (await call(s, 'state')).body
    const p1 = state.projects.find((p) => p.id === 'p1')
    assert.equal(p1.parent, undefined, 'a project with no parent stays a top-level topic')
    assert.deepEqual(p1.itemIds, ['keep-me'])
    assert.equal(state.projects.find((p) => p.id === 'p2').parent, undefined, 'a parent that does not exist is dropped')
    const loopA = state.projects.find((p) => p.id === 'loop-a')
    const loopB = state.projects.find((p) => p.id === 'loop-b')
    assert.ok(loopA.parent !== 'loop-b' || loopB.parent !== 'loop-a', 'a cycle is broken')
    assert.ok(state.projects.some((p) => p.id === 'loop-a') && state.projects.some((p) => p.id === 'loop-b'))
    // Nothing about topics is written into the CSL item.
    assert.equal(state.items.find((i) => i.id === 'keep-me').note_from_zotero, 'x')
    assert.equal(state.items.find((i) => i.id === 'keep-me').projects, undefined)

    assert.equal((await call(s, 'projects/rename', { id: 'p1', name: 'Renamed' })).status, 200)
    const disk = JSON.parse(fs.readFileSync(path.join(dir, 'web-state.json'), 'utf8'))
    assert.deepEqual(disk.roots, ['/old'])
    assert.equal(disk.activeProject, 'p1')
    const saved = disk.projects.find((p) => p.id === 'p1')
    assert.equal(saved.name, 'Renamed')
    assert.equal(saved.color, 'red', 'unknown topic fields survive')
    assert.equal(saved.parent, undefined)
    assert.deepEqual(saved.itemIds, ['keep-me', 'gone'])
    const lib = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'))
    assert.equal(lib[0].id, 'keep-me')
    assert.equal(lib[0].note_from_zotero, 'x')
    assert.equal(fs.existsSync(path.join(dir, 'attachments.json')), false, 'topics do not create attachment metadata')
  } finally { s.close() }
})

test('nesting, filing, import, delete and reparent', { skip }, async () => {
  const dir = path.join(tempDir(), '.zotlet')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify([
    { id: 'alpha', type: 'article-journal', title: 'Alpha paper' },
    { id: 'beta', type: 'article-journal', title: 'Beta paper' },
  ]))
  fs.writeFileSync(path.join(dir, 'web-state.json'), JSON.stringify({ version: 1, projects: [] }))
  const s = await javaServer(dir)
  try {
    const chapter = (await call(s, 'projects/create', { name: 'Chapter' })).body
    assert.equal(chapter.parent, undefined)
    const experiment = (await call(s, 'projects/create', { name: 'Experiment', parentId: chapter.id })).body
    assert.equal(experiment.parent, chapter.id)
    const published = (await call(s, 'projects/create', { name: 'Published' })).body

    assert.equal((await call(s, 'projects/add', { id: experiment.id, itemIds: ['alpha', 'missing'] })).body.added, 1)
    assert.equal((await call(s, 'projects/add', { id: published.id, itemIds: ['alpha', 'beta'] })).body.added, 2)
    let state = (await call(s, 'state')).body
    assert.deepEqual([...rollup(state.projects, chapter.id)].sort(), ['alpha'], 'a topic includes its sub-topics')
    assert.equal(rollup(state.projects, experiment.id).size, 1)
    assert.deepEqual([...rollup(state.projects, published.id)].sort(), ['alpha', 'beta'])

    // Importing while a topic is open files the new reference in that topic only.
    const created = await call(s, 'items/create', { fields: { title: 'Filed here', type: 'article-journal' }, projectId: experiment.id })
    assert.equal(created.status, 200, JSON.stringify(created.body))
    const filed = created.body.id
    state = (await call(s, 'state')).body
    assert.ok(state.items.some((i) => i.id === filed))
    assert.ok(byName(state.projects, 'Experiment').itemIds.includes(filed))
    assert.ok(!byName(state.projects, 'Chapter').itemIds.includes(filed), 'filing does not copy the membership onto the parent')
    assert.deepEqual([...rollup(state.projects, chapter.id)].sort(), ['alpha', filed].sort())

    // Removing one membership leaves the reference in the library and in the other topic.
    assert.equal((await call(s, 'projects/remove', { id: experiment.id, itemIds: ['alpha'] })).body.removed, 1)
    state = (await call(s, 'state')).body
    assert.ok(state.items.some((i) => i.id === 'alpha'))
    assert.ok(!byName(state.projects, 'Experiment').itemIds.includes('alpha'))
    assert.ok(byName(state.projects, 'Published').itemIds.includes('alpha'))

    // Rename, then move Experiment under Published, then back to the top, at the front.
    assert.equal((await call(s, 'projects/rename', { id: published.id, name: 'Published work' })).status, 200)
    assert.equal((await call(s, 'projects/move', { id: experiment.id, parentId: published.id, index: 0 })).status, 200)
    state = (await call(s, 'state')).body
    assert.equal(byName(state.projects, 'Experiment').parent, published.id)
    assert.equal((await call(s, 'projects/move', { id: experiment.id, parentId: null, index: 0 })).status, 200)
    state = (await call(s, 'state')).body
    assert.equal(byName(state.projects, 'Experiment').parent, undefined)
    assert.equal(state.projects[0].name, 'Experiment', 'index 0 places it first among the top-level topics')
    const intoItself = await call(s, 'projects/move', { id: chapter.id, parentId: chapter.id })
    assert.equal(intoItself.status, 400)
    assert.match(intoItself.body.error, /itself/)

    // The citation picker is told which topic is open.
    assert.equal((await call(s, 'projects/select', { id: chapter.id })).body.id, chapter.id)
    state = (await call(s, 'state')).body
    assert.equal(state.activeTopic, chapter.id)
    assert.equal((await call(s, 'projects/select', { id: '' })).body.id, null)
    assert.equal((await call(s, 'state')).body.activeTopic, undefined)

    // Deleting a topic asks the caller. Declining to delete items removes only the grouping.
    const before = (await call(s, 'state')).body.items.length
    const kept = await call(s, 'projects/delete', { id: chapter.id })
    assert.equal(kept.status, 200)
    assert.deepEqual(kept.body, { ok: true })
    state = (await call(s, 'state')).body
    assert.equal(byName(state.projects, 'Chapter'), undefined)
    assert.equal(state.items.length, before)

    // Items that also sit in another topic are not deleted with this one. The one that would be left nowhere is.
    await call(s, 'projects/remove', { id: experiment.id, itemIds: [filed] })
    const solo = (await call(s, 'projects/create', { name: 'Solo' })).body
    await call(s, 'projects/add', { id: solo.id, itemIds: ['beta', filed] })
    const removed = await call(s, 'projects/delete', { id: solo.id, deleteItems: true, deleteCopies: false })
    assert.equal(removed.status, 200, JSON.stringify(removed.body))
    state = (await call(s, 'state')).body
    assert.equal(byName(state.projects, 'Solo'), undefined)
    assert.ok(state.items.some((i) => i.id === 'beta'), 'beta also belongs to Published work')
    assert.ok(!state.items.some((i) => i.id === filed), 'filed here belonged only to Solo')
    assert.equal(removed.body.copiesDeleted, 0)
    assert.equal(fs.existsSync(path.join(dir, 'attachments.json')), false)
  } finally { s.close() }
})
