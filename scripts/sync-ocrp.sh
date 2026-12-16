#!/bin/sh
# Vendor ocrp (the single-file PDF reader) into zotlet: java/ocrp/index.html, and verify its inline scripts.
# The two copies must stay byte-for-byte identical; run this again after editing ../ocrp/index.html.
set -eu
cd "$(dirname "$0")/.."
SRC="${OCRP_DIR:-../ocrp}/index.html"
[ -f "$SRC" ] || { echo "ocrp not found at $SRC (set OCRP_DIR to the ocrp repository)" >&2; exit 1; }
NODE="${NODE:-node}"
mkdir -p java/ocrp
cp "$SRC" java/ocrp/index.html
"$NODE" - java/ocrp/index.html <<'JS'
const fs = require('fs')
const path = process.argv[2], html = fs.readFileSync(path, 'utf8')
let blocks = 0
for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
  if (/type="text\/plain"/.test(m[1]) || /\bsrc=/.test(m[1])) continue
  blocks++
  try { new Function(m[2]) } catch (e) { console.error(path + ': inline script ' + blocks + ': ' + e.message); process.exit(1) }
}
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])
const dup = [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))]
if (dup.length) { console.error(path + ': duplicate ids: ' + dup.join(', ')); process.exit(1) }
const missing = [...new Set([...html.matchAll(/\$\(['"]([A-Za-z0-9_]+)['"]\)/g)].map((m) => m[1]))].filter((id) => !ids.includes(id))
if (missing.length) { console.error(path + ': $() without an element: ' + missing.join(', ')); process.exit(1) }
console.log('synced ' + path + ' (' + blocks + ' inline scripts checked)')
JS
