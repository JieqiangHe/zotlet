// Unit checks of the Java code the end-to-end tests cannot reach (java/test/UnitTest.java), and a
// syntax check of zotlet's WPS add-in (test/wps.test.js runs it against an in-memory WPS).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { ROOT, buildOrSkip } from './zotlet.js'

const skip = buildOrSkip()

test('Java unit checks: picker request/answer, WPS add-in installer and document-data pieces, JSON numbers', { skip }, () => {
  const r = spawnSync('java', ['-cp', path.join(ROOT, 'java/build/lib/zotlet.jar'), path.join(ROOT, 'java/test/UnitTest.java')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /^ok$/m)
})

test('the WPS add-in and the Word helpers are valid', () => {
  for (const file of ['java/wps/wps.js', 'java/wps/main.js', 'test/fake-osascript.mjs']) {
    const r = spawnSync(process.execPath, ['--check', path.join(ROOT, file)], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${file}: ${r.stderr}`)
  }
})
