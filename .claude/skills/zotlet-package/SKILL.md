---
name: zotlet-package
description: Set up the tools, sync ocrp, build, test, package and distribute zotlet — the universal Java 11+ zip (zotlet-X.Y.Z.zip) and the native Apple Silicon macOS app (Zotlet-X.Y.Z-macos-arm64.dmg) with Word/WPS citation integration and the in-app ocrp PDF reader — and publish a GitHub release. Use whenever the user asks to build, package, test, release, publish, ship or distribute zotlet, to update the macOS app, or to set up a machine or agent to do so — even without saying "package".
---

# Packaging and distributing zotlet

zotlet is a Java 11 app (`java/src/zotlet/`) with a static page (`public/`), Zotero's Word templates
(`java/word/`), zotlet's own WPS Office add-in (`java/wps/`) and the single-file **ocrp** PDF reader
(`java/ocrp/`, vendored from the sibling `../ocrp` repository). It is distributed two ways:

| What | File | Who uses it |
|---|---|---|
| Universal app | `dist/zotlet-X.Y.Z.zip` | anyone with Java 11+: double-click `start-java.command` (macOS) / `start-java.bat` (Windows) or run `start-java.sh` |
| Apple Silicon app | `dist/zotlet-X.Y.Z-macos-arm64.dmg` (`Zotlet.app`) | macOS 13+ on arm64, self-contained: bundles a `jlink` runtime (java.base + java.desktop), no Java install needed |
| Windows x64 | `dist/zotlet-X.Y.Z-windows-x64.zip` (`Zotlet.exe` + WebView2) | Windows 10+ x64, self-contained: bundles a cross-`jlink` Temurin runtime; needs the system WebView2 runtime (preinstalled on Windows 10/11) |
| Windows arm64 | `dist/zotlet-X.Y.Z-windows-arm64.zip` | the same on Windows on ARM |

The zip holds `public/`, `styles/`, `locales/`, `word/`, `wps/`, `ocrp/`, `pdfjs/` (pdf.js 3.11.174, so
reading works offline), `lib/zotlet.jar` + `lib/rhino-*.jar`, `citeproc/`, the three launchers,
`README.md`, `LICENSE`, `THIRD-PARTY.txt` and `VERSION`, under one folder `zotlet-X.Y.Z/`. It bundles **no**
Java runtime. The `.app` has the same payload under `Contents/Resources/app/`, its own runtime in
`Contents/Resources/jre/`, a native Swift shell (`macos/ZotletApp.swift`) as `Contents/MacOS/Zotlet`, and the
icon from `logo/zotlet.svg`. The Windows zips hold `Zotlet/` with `Zotlet.exe` (a single-file C++ WebView2
shell, `windows/ZotletApp.cpp`, cross-compiled with `zig c++` for x64 and arm64), the pinned
`WebView2Loader.dll`, the same payload in `app\` and a runtime in `jre\` sliced from pinned Temurin
21.0.12.1 Windows jmods (a host Temurin 21.0.12.1 jlink does the slicing). Node is only a test tool.

## Cross-repo ocrp rule

`java/ocrp/index.html` is a byte-for-byte copy of `../ocrp/index.html` (a single file, all-English, dense; all
code above `<script type="text/plain" id="mPlib">`). Edit the reader in `../ocrp/index.html`, then:

```bash
sh scripts/sync-ocrp.sh      # copies (OCRP_DIR overrides ../ocrp) and syntax-checks its inline scripts
cmp -s ../ocrp/index.html java/ocrp/index.html
```

`check-env.sh` reports the byte-identity status. Every zotlet hook inside ocrp is gated on
`<meta name="zotlet-token">` (injected only when zotlet serves `/ocrp/`), so GitHub Pages (`ocrp`) is unchanged.

## 1. Set up the machine (once per machine or agent)

```bash
sh .claude/skills/zotlet-package/scripts/check-env.sh
```

It lists what is missing and how to get it. Needed: a **JDK 11+** (`javac`, `jar`; for `Zotlet.app` also
`jlink`, an arm64 JDK 17+); `curl`, `zip`, `unzip`. For tests: **Node 18+**; Playwright/Chromium is optional
(browser tests skip without it). On macOS for the app: a **working `swiftc`** (tested with
`swiftc -version`; the `/usr/bin` stub can be broken), `codesign`, `iconutil`, `hdiutil`, `rsvg-convert`
(icon rendering). Prefer micromamba envs rather than system-wide installs, e.g.:

- `micromamba create -n openjdk -c conda-forge openjdk` (macOS JDK is in `envs/openjdk/lib/jvm/bin`, put it first on `PATH`)
- `micromamba create -n nodejs -c conda-forge nodejs`, `micromamba create -n playwright -c conda-forge playwright` + Chromium (`PLAYWRIGHT_BROWSERS_PATH`), `micromamba create -n tools -c conda-forge librsvg gh`, `micromamba create -n zig -c conda-forge zig` (cross-compiles Zotlet.exe)
- Playwright elsewhere: `NODE_PATH=~/.../envs/playwright/lib/node_modules npm test`

## 2. Build, test and sync

```bash
sh scripts/build-java.sh      # java/build/lib/zotlet.jar + rhino + citeproc + pdfjs (all SHA-256 pinned)
sh scripts/sync-ocrp.sh       # only when ../ocrp changed; verify with cmp -s
npm test                      # everything; about a minute
```

One-step runner for agents and humans:

```bash
sh .claude/skills/zotlet-package/scripts/build-all.sh [--sync-ocrp] [--skip-tests] [--no-jre]
```

It syncs ocrp when asked (and `../ocrp/index.html` exists), builds the jars/pins, runs `npm test`, packages
the universal zip, and on macOS arm64 with a working `swiftc` builds the `.dmg` (forwarding `--no-jre` for a
quick ~4 MB dev app without a runtime). Never commit `dist/` or `java/build/`.

`npm test` runs, against the real jar:

- `test/app.test.js` — API, exports, PDFs (incl. `/ocrp` serving, local pdf.js, `files/save-pdf`,
  `files/pending-notes`), styles, word-processor sessions over the HTTP citing protocol vs
  `test/fixtures/golden.json`.
- `test/word.test.js`, `test/wps.test.js`, `test/popup.test.js`, `test/applescript.test.js`,
  `test/chinese.test.js`, `test/topics.test.js`, `test/unit.test.js` — see CLAUDE.md › Testing notes.
- `test/ui.test.js` — Chromium: the page, the reader opening/reuse, and the full in-place PDF autosave
  round trip (worker save, no rewrite on open, delete stripping annotations, pending recovery, `⌘S`).

All tests must pass before packaging a release.

## 3. Package

```bash
sh scripts/package-java.sh                       # dist/zotlet-X.Y.Z.zip (ZOTLET_SKIP_BUILD=1 reuses the built jar)
sh scripts/package-mac-arm64.sh [--no-jre]        # dist/zotlet-X.Y.Z-macos-arm64.dmg
sh scripts/package-win.sh [--no-jre] [--arch all|x64|arm64]  # dist/zotlet-X.Y.Z-windows-{x64,arm64}.zip
```

The macOS script probes a working `swiftc`, checks the JDK is arm64 with `jlink`, renders the iconset from
`logo/zotlet.svg`, slices the runtime with `jlink --add-modules java.base,java.desktop` (choosing `--compress
zip-6` on JDK 21+ or `2` on JDK 17), builds the bundle, strips xattrs, ad-hoc signs and verifies with
`codesign --verify --deep --strict`, and builds the DMG with an `/Applications` symlink. The Windows script
downloads the pinned WebView2 NuGet and Temurin 21.0.12.1 (Windows x64/arm64 jmods plus a matching host JDK
for the cross `jlink`), compiles `windows/ZotletApp.cpp` with `zig c++` (`-static`: no libstdc++/libgcc/
libwinpthread DLLs), packs the icon with `scripts/make-ico.py`, and checks every PE with
`scripts/verify-pe.py` (exact machine 0x8664/0xAA64, GUI subsystem, `.rsrc`, no MinGW runtime imports).
Check the outputs:

```bash
unzip -Z1 dist/zotlet-X.Y.Z.zip | grep -E '^zotlet-[^/]+/(ocrp|pdfjs|word|wps|lib)/'
codesign --verify --deep --strict /Applications/Zotlet.app
python3 scripts/verify-pe.py x64 <(unzip -p dist/zotlet-X.Y.Z-windows-x64.zip Zotlet/Zotlet.exe)
```

## 4. Try it by hand (what tests cannot reach)

On a Mac / Windows machine with Word and/or WPS Office:

1. **Zotlet.app** (macOS): open the DMG, drag `Zotlet.app` to Applications, launch it. Library window
   (`1120×740`) and Reader window (`1280×860`) open; ⌘1 / ⌘2 switch; the `[z]` menu bar item reopens them
   after ⌘W (the app stays in the Dock/menu bar so Word/WPS citations on 127.0.0.1:23119 keep working).
   First Word citation: macOS prompts *allow zotlet to control Microsoft Word* — the prompt is bound to
   `Zotlet.app` (`NSAppleEventsUsageDescription` in `macos/Info.plist`); allow it. The log is `~/.zotlet/zotlet.log`.
2. **In-place PDF autosave**: attach/drop a PDF (stored copy), open it in the Reader, add a comment or
   translation, wait ~2 s, quit with ⌘Q and reopen: the PDF on disk must contain a standard Highlight and the
   `ocrp-notes.json` attachment (Preview/iPad/Zotero show the highlight); deleting the last note removes them;
   a linked PDF (`Link external PDF…`) stays untouched. `⌘S` flushes at once. A crash leaves
   `<pdf>.pending.json`, baked in at the next open.
3. **Word** (zip or app): zotlet installs Zotero's template at start (log `Word: installed the Zotero tab…`).
   Restart Word and use the Zotero tab. Problems: `~/.zotlet/word.log`.
4. **WPS**: the **zotlet** tab appears (add-in loaded from `http://127.0.0.1:23121/wps/`, zotlet must run);
   check citation, bibliography layout, and a Word ↔ WPS round trip.
5. **Exports/downloads**: zip export and Markdown notes use a Save panel inside `Zotlet.app` and a Save
   dialog inside `Zotlet.exe`; in the browser they download normally.
6. **Windows** (`Zotlet.exe`): unzip, run `Zotlet.exe`. Library (Ctrl+1) and Reader (Ctrl+2) windows, the
   `[z]` tray icon reopens them after closing (citing keeps working); a second launch focuses the running
   one. Ctrl+Q flushes the reader's unsaved notes before the JVM stops. On a machine without the WebView2
   runtime the app points at Microsoft's download page. The first Word citation asks for no extra
   permission beyond Word's own macro/trust settings (the template is installed as from the zip).

## 5. Release

Versions: **new features → minor** (`1.0.0` → `1.1.0`); **bug fixes and small UX tweaks → patch**
(`1.0.0` → `1.0.1`). The version is in `package.json` (+ `package-lock.json`). An already published release
is finished: never move its tag, replace its asset or add changes to it — cut the next version.

Write the `## X.Y.Z — YYYY-MM-DD` section of `CHANGELOG.md` (it becomes the release notes). Commit (no AI
attribution), push `main`, build everything on the local machine and publish from there — **the release
workflow never publishes** (the macOS runners queue for minutes; a release must not wait for them):

```bash
new=X.Y.Z
sh .claude/skills/zotlet-package/scripts/build-all.sh      # all four dist files, tests included
awk -v v="$new" '/^## /{on = ($2 == v); next} on' CHANGELOG.md > /tmp/notes.md
gh release create "v$new" "dist/zotlet-$new.zip" "dist/zotlet-$new-macos-arm64.dmg" \
  "dist/zotlet-$new-windows-x64.zip" "dist/zotlet-$new-windows-arm64.zip" \
  --target main --title "zotlet $new" --notes-file /tmp/notes.md
```

That is the whole release: about five minutes, nothing waits on GitHub. `.github/workflows/release.yml`
only **verifies** (triggered by the tag, or by hand): the AppleScript check and the DMG on `macos-15`,
the two Windows zips on `ubuntu-latest` (zig 0.17 + librsvg), and `npm test` with Java 17 — each uploads
its artifact and none publishes. If a runner queues, the release is already out; cancel the run.

## Word helpers

- `java/word/mac/Zotero.dotm`, `mac/Zotero.scpt`, `win/Zotero.dotm` are Zotero's templates, unchanged
  (GPL 3+, see `java/word/NOTICE.md`).
- `WordMac.java` + `word-mac.applescript` (plain osascript, no JXA) and `word-win.ps1` (Windows PowerShell
  5.1 + C# COM) are zotlet's. PowerShell 7 check:

```bash
pwsh -NoProfile -Command '$t=$null;$e=$null;$a=[System.Management.Automation.Language.Parser]::ParseFile("java/word/word-win.ps1",[ref]$t,[ref]$e);$e;
  Add-Type -TypeDefinition ($a.FindAll({$args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $args[0].StringConstantType -eq "SingleQuotedHereString"},$true)|Select-Object -First 1).Value; "ok"'
```

## Troubleshooting

- `javac not found`: a JRE is installed, not a JDK.
- `Checksum mismatch` in build-java.sh: a proxy changed the download; retry, or fetch by hand and compare
  with the SHA-256 in the script. Never change a checksum without checking the file.
- Browser tests skipped: `npm i -g playwright && npx playwright install chromium`, or set `NODE_PATH`.
- `swiftc` stub fails (`swiftc -version` exits non-zero): `xcode-select --install` or install Xcode; the
  macOS package script refuses to continue rather than produce a broken app.
- jlink refuses `--compress zip-6`: older JDK 17 uses `--compress=2` (the script falls back automatically).
- WPS tab missing: is zotlet running? Does WPS's `jsaddons/publish.xml` contain `name="zotlet"` (see
  CLAUDE.md › WPS Office)? Restart WPS after install.
- `verify-pe.py` fails with a MinGW runtime import: the link lost `-static` — check the `zig c++` line.
- Zotlet.exe shows the WebView2 download page: the Evergreen runtime is missing (very old Windows); the
  in-app dialog links https://go.microsoft.com/fwlink/p/?LinkId=2124703.
