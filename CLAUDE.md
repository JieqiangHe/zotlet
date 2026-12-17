# CLAUDE.md

Guidance for Claude (and other agents) working on zotlet. First the product requirements, then
how the code meets them, the conventions to keep, and what was done in the 2026-11 rebuild.

## Requirements

A minimal, personal reference manager inspired by Zotero.
Focus: compact UI, project-centric organization, reliable DOI import, and clean citation export.

### Core Features

- **Projects**: Treat each paper / task as a separate project.
  References can belong to zero or more projects.
  Left pane shows the project list (keep it simple).

- **Library**: Central list of references.
  Support search, and filter by active project.

- **DOI / PMID import**:
  Paste one or more DOIs or PMIDs and import.
  Must correctly normalize author objects (drop `sequence`, `affiliation`, `role`, etc.) so validation never fails on extra fields.

- **Chinese literature** (13 Nov 2026, the user: what Zotero needs the Jasminum / 茉莉花 plugin for should
  be built in, "nobody needs a plugin"): import what CNKI (知网), Wanfang and VIP export, Chinese names,
  the language field, GB/T 7714 with 等 / et al. See "Chinese literature" below.

- **Citations**:
  Generate in-text citations and bibliographies using citeproc-js.
  Built in: Nature, Science, Cell and PNAS (official CSL styles). Every other style is downloaded under
  Styles. The two bilingual GB/T 7714—2015 styles were built in from 13 Nov 2026 (for Chinese literature)
  until 1.0.0, when the user asked to remove them (they can still be installed under Styles / from a .csl
  file, and zotlet still renders Chinese items with 等 in them).

- **Word processor citations** (focused in 2026-12, the user's request):
  Insert and refresh live citations and bibliographies in **Microsoft Word** (macOS, Windows, through
  Zotero's Word template) and in **WPS Office 文字** (macOS, Windows, Linux, through zotlet's own
  add-in), without Zotero installed. LibreOffice and GenOffice are no longer supported. Documents use
  Zotero's field codes, embedded item data and document properties, so they stay usable with Zotero
  itself in Word, and a `.docx` goes Word → WPS → Word unchanged (field type `Field` kept).

- **Export**:
  One click downloads the current selection (or project / whole library) as a zip with
  CSL JSON, BibTeX and RIS (importable into Zotero). CSL JSON from Zotero can be imported back.

### UI

- Two-pane layout only:
  - Left: Projects (compact)
  - Center: Reference list
  - No right-hand detail pane.

- Visual style:
  Restrained and compact (thin borders, small radius, 12 px font, short toolbar), with colors
  inspired by Claude's interface: warm neutral canvas and a blue accent (svguest's main colour: #1a73e8 light /
  #4c8df6 dark, with the darker/lighter ink #1453b0 / #8bb8ff for text on tints), in light and dark.
  The zotlet logo lockup (`logo/zotlet-lockup.svg`, the user's own: [z] mark + word; inlined in the
  page with `currentColor`, 22px high) sits at the left of the top bar (1.1.3, the user: "我的logo呢").
  The About button and GitHub mark link (1.1.0, the user: "主题的边上应该加上About以及github的logo",
  like svguest) sit at the right end of the top bar.

- Density:
  Compact enough for personal daily use, but not so small that text becomes hard to read.
  Medium-compact sizing is preferred.

- Dark mode: light / dark switch in the top bar, persisted in localStorage.

- Top bar: one compact 32px menu bar in the style of svguest (`#mMenuBar`) — logo, Add references,
  Styles, Export, About | GitHub, light/dark button, then the search field alone at the far right.
  Keep the UI minimal: writing happens in the word processor, zotlet only collects, cites and
  exports.

- List columns (Title, Authors, Year, Journal, Added) sort by clicking the header; Added = import time.

- Project actions:
  Direct buttons at the bottom of the left pane (`+ New`, `Rename`, `Delete`).
  Do not hide them behind a menu that can be clipped.

- Empty states and list rows should align cleanly with the window.

### Technical Constraints

- **Runtime** (changed 2026-11, the user's request): a Java 11+ server + static frontend. No Node.
  Do **not** bundle a Java runtime: the user's own `java` runs it. zotlet is not a TBtools plugin any
  more (removed in 1.0.0).

- **Packaging**:
  Two artifacts. The universal zip `zotlet-<version>.zip` holds the application + launcher scripts
  (`start-java.command` / `start-java.sh` / `start-java.bat`); it bundles no Java runtime and its launcher
  calls the system `java`. The macOS Apple Silicon app `zotlet-<version>-macos-arm64.dmg` (`Zotlet.app`,
  built by `scripts/package-mac-arm64.sh`) is self-contained and bundles a minimal `jlink` runtime
  (java.base + java.desktop). 1.3.0 decided this (the user: zip stays unbundled, `.app` bundles).

- **Platform**: macOS ARM is the primary target: the zip is architecture-agnostic (no prebuilt runtime),
  the `.app` is arm64 only (macOS 13+).

- **Launcher behavior**:
  Do not force-close the Terminal window.
  Let the user see the server output.

- **Data**: Persist library and projects locally (file-based or equivalent).
  Preserve item IDs and unknown fields on write.

### Non-Goals

- No silent / background-only launcher.
- No bundled Java runtime in the universal zip (the macOS app bundles its own minimal one); never bundle Node.
- No three-pane Zotero clone.
- No attempt to re-implement the full Zotero connector (web page saving, translators).

### Acceptance Checks

- DOI `10.1016/j.plaphy.2026.111729` (and similar Elsevier DOIs) imports without author-validation errors.
- Creating, renaming, and deleting a project works from the left-pane buttons.
- Citing from Word and from WPS Office, and the zip export, work for both the whole library and a single project.
- A document written in WPS opens in Word with zotlet (and with Zotero) and the other way round: the same
  fields, the same `ZOTERO_PREF_n` data, `fieldType` stays `Field`.
- Dark mode toggle persists across reloads.
- Double-clicking the launcher on a machine that already has a JDK starts the server and opens the browser
  (`start-java.command` on macOS, `start-java.bat` on Windows).
- `java -jar lib/zotlet.jar wps-install` puts the zotlet tab into WPS without touching other add-ins.
- `Zotlet.app` opens the Library and the Reader, reopens them from the Dock/`[z]` menu bar item after ⌘W,
  flushes unsaved notes and stops the child JVM on ⌘Q, and reads a PDF offline (bundled pdf.js).

## What zotlet is

A minimal, personal reference manager: topics on the left, one reference list in the center
(no right-hand detail pane), DOI/PMID import, citeproc-js citations, CSL JSON / BibTeX / RIS export,
and live citations in Microsoft Word and WPS Office (documents stay usable in Zotero + Word).
It is a Java 11 app (`java/src/zotlet/`) + a static frontend (`public/`) + a WPS add-in (`java/wps/`) +
the single-file ocrp reader (`java/ocrp/`). citeproc-js runs inside it on Rhino; pdf.js 3.11.174 is
bundled for ocrp. Dependencies (Rhino, citeproc-js, pdf.js) are downloaded and SHA-256 pinned by
`scripts/build-java.sh`. No framework; the zip has no bundled runtime, `Zotlet.app` has a jlink one.

Until 0.2.0 zotlet was a Node app (`zotlet.js`, `src/*.js`); it was ported to Java and then removed at the
user's request ("delete what is not needed"). Its behaviour is preserved in `test/fixtures/golden.json`
(see Testing notes); the code is in git history before that removal.

## Commands

```bash
./start-java.sh                  # build (first time / after changes) and start: java -jar java/build/lib/zotlet.jar web --open
sh scripts/build-java.sh         # java/build/lib/zotlet.jar (+ Rhino, citeproc-js)
sh scripts/package-java.sh       # dist/zotlet-<version>.zip (page, styles, Word files, WPS add-in, ocrp, pdfjs, jar, launchers)
sh scripts/package-mac-arm64.sh  # dist/zotlet-<version>-macos-arm64.dmg (Zotlet.app with a jlink runtime; --no-jre for dev)
sh scripts/sync-ocrp.sh          # vendor ../ocrp/index.html into java/ocrp/index.html and syntax-check it
sh .claude/skills/zotlet-package/scripts/check-env.sh   # what the tools need; byte-identity of the ocrp copy
sh .claude/skills/zotlet-package/scripts/build-all.sh [--sync-ocrp] [--skip-tests] [--no-jre]  # every artifact
java -jar java/build/lib/zotlet.jar wps-install    # put the zotlet tab into WPS (office-install: Word + WPS)
npm test                         # node:test (Node is a test tool only): end-to-end, unit and (if Playwright exists) browser tests
# release: add a "## <version>" section to CHANGELOG.md (= the release notes), bump package.json, push main, then
#   sh .claude/skills/zotlet-package/scripts/build-all.sh && gh release create v<version> dist/zotlet-<version>.* (the
#   workflow only verifies builds; it never publishes)
# versioning: new features -> minor (1.0.0 to 1.1.0); bug fixes and UX tweaks -> patch (1.0.0 to 1.0.1).
# Never move a published tag or replace its asset: cut the next version (user, 2026-12-16).
ZOTLET_SCREENSHOTS=/some/dir node --test test/ui.test.js   # save UI screenshots for review
```

Use a throwaway data folder when running the app by hand:
`ZOTLET_HOME=/tmp/x java -jar java/build/lib/zotlet.jar web`. Never point experiments at the real `~/.zotlet`.

## Layout

```text
java/src/zotlet/   the app (Java 11, java.base + java.desktop only):
  Main.java          CLI: web | add | ls | word-install | wps-install | office-install | help; `web` detects an already-running zotlet.
  Server.java        http server on 127.0.0.1 (own HTTP parsing, HttpLite.java): public/ + JSON API under /api/.
  Store.java         library.json + web-state.json persistence (atomic, serialized, re-read per write).
  Metadata.java      identifier parsing, doi.org / Crossref / PubMed lookup (Net.java), CSL normalization, citation keys.
  Citations.java     style discovery (styles/ + ~/.zotlet/styles) and citeproc formatting (Js.java + engine.js on Rhino).
  Export.java        CSL JSON, BibTeX, RIS writers and the zip.
  Integration.java   Zotero's document session (runSession); HTTP 23119 (/connector/document/*): the WPS add-in, and Word for Mac's template call.
  StyleRepo.java     "Get more styles": Zotero's style index, download/install, add .csl file, remove.
  Refs.java          reference files and text → CSL records: EndNote, RefWorks, NoteExpress (CNKI exports), RIS, BibTeX, GB/T 7714 text.
  Pdf.java           extractDOI(): the article DOI from PDF bytes (for PDFs dropped on the list).
  Attachments.java   attachments.json + files/<item-id>/: copy or link PDFs. Not part of the CSL item.
  NativeDialog.java  system file chooser and Desktop.open. Headless sessions get an error, not a hang.
  Picker.java        which picker (Java's window, else the browser picker), the picker request/answer, frontApp/activateApp.
  QuickPick.java     the citation / style pop-up drawn by Java (Swing) on every system.
  Wps.java           installs the WPS add-in into WPS's jsaddons folder (publish.xml kept intact).
  Json.java, Text.java  JSON and string handling with JavaScript semantics; Home.java finds the app's files.
java/word/         Microsoft Word: Zotero's templates (mac/, win/), word-mac.applescript and word-win.ps1, NOTICE.md;
                   Word.java routes the sessions; WordMac.java runs the Mac AppleScript.
java/wps/          zotlet's WPS Office add-in (MIT): ribbon.xml (the zotlet tab: five small text buttons),
                   index.html, main.js (the buttons), wps.js (the document side of Zotero's HTTP citing protocol).
java/ocrp/         ocrp, the in-app PDF reader (GPL-3.0-or-later, one file), kept byte-for-byte identical to
                   ../ocrp/index.html by scripts/sync-ocrp.sh; served at /ocrp/ with the page token injected.
macos/             ZotletApp.swift (the native Cocoa/WKWebView shell: Library + Reader windows, menu bar item,
                   quit flush) and Info.plist; built by scripts/package-mac-arm64.sh with swiftc.
windows/           ZotletApp.cpp (the native Win32/WebView2 shell: the same windows, tray icon and quit
                   flush), Zotlet.rc + Zotlet.manifest and the EventToken.h shim; built by
                   scripts/package-win.sh with zig c++ (x64 + arm64), plus verify-pe.py / make-ico.py.
java/build/pdfjs/  pdf.js 3.11.174 (pdf.min.js, pdf.worker.min.js; Apache 2.0), pinned and downloaded by
                   build-java.sh; packaged as pdfjs/ and served at /ocrp/ so reading works offline.
java/test/         UnitTest.java unit checks, WordMacTest.java, PickWindowTest.java; java/build/ is generated.
.claude/skills/zotlet-package/  how to set up a machine, build, test, package and release (SKILL.md, check-env.sh).
public/            index.html, app.js (single ES module), style.css, theme.js (pre-paint theme),
                   pick.html + pick.js (citation/style picker opened by the word processor integration).
styles/            the built-in styles: nature, science, cell and pnas (official CSL repo; pnas added 1.0.0),
                   all CC BY-SA 3.0. The GB/T 7714 styles moved to test/fixtures/styles/ (no longer bundled).
locales/           locales-en-US.xml (every style is rendered with en-US) and locales-zh-CN.xml (for styles with
                   default-locale="zh-CN").
test/              app.test.js (end to end against golden.json), ui.test.js (Playwright), unit.test.js,
                   word.test.js + fake-word.mjs, wps.test.js + fakewps.js (an in-memory WPS), popup.test.js,
                   chinese.test.js, topics.test.js, applescript.test.js, zotlet.js (starts the jar, fake internet,
                   fake word processor document), helpers.js, fixtures/.
scripts/           build-java.sh, package-java.sh, package-mac-arm64.sh, sync-ocrp.sh.
start-java.sh      the launcher; start-java.command just execs it (macOS double-click); start-java.bat is the Windows one.
package.json       version (read by the scripts and the release workflow) and the test script only.
CHANGELOG.md       release notes, one "## <version>" section per release.
LICENSE            MIT (styles/ and locales/ keep their CSL license, CC BY-SA 3.0).
```

## Invariants — do not break these

1. **Item IDs are never changed** after creation, and **unknown item fields are preserved** on every
   write. `store.updateItem` merges a patch; the edit form only sends fields the user changed, so
   data the form cannot represent (name particles, extra CSL fields, Zotero leftovers) survives.
2. **Unknown keys in web-state.json are preserved** (older versions stored `roots`, `files`, `links`,
   `activeProject`, …). Projects are `{ id, name, itemIds, created }` plus whatever else was there.
3. **All incoming metadata goes through `normalizeItem`** (`Metadata.java`), manual entry included
   (`Server.validateFields` reuses it). Names keep only `family`, `given`, `literal`,
   `suffix`, `dropping-particle`, `non-dropping-particle` as strings. This is what makes Elsevier
   DOIs (authors with `sequence`, `affiliation`, `ORCID`, `authenticated-orcid`, `role`) import cleanly.
   Existing library items are never re-normalized.
4. **Writes are atomic and serialized**: `mutate()` re-reads both files, applies the change, writes
   temp + rename only for files that changed. A corrupt JSON file raises an error; it is never overwritten.
5. **Security**: bind to 127.0.0.1, reject foreign `Host` headers (DNS rebinding), and require the
   per-process token from `<meta name="zotlet-token">` in the `X-Zotlet-Token` header on every
   `/api/*` call except `/api/ping`. Strict CSP: no inline scripts (that is why theme.js is a file).
6. **Launcher**: uses the system `java` (JAVA_HOME, `/usr/libexec/java_home`, PATH, then Homebrew /
   SDKMAN / micromamba paths, since double-clicked `.command` files don't always load the shell
   profile), builds the jar in a copy of the repository when needed, never closes the Terminal
   window, and waits for Enter after the server stops.
7. **Two panes only.** Do not add a right-hand detail pane; editing happens in a dialog.

## Word processor integration

`zotlet web` starts `Integration.java` next to the web app (`--no-office` or `ZOTLET_NO_OFFICE=1` turns it
off; the older `--no-word` / `ZOTLET_NO_WORD` still work; `--http-port` changes the port, tests pass 0).
It runs Zotero's document session (`runSession`) for two clients:

- **HTTP 23119** (`/connector/document/execCommand` + `respond`, Zotero's "HTTP citing protocol"):
  zotlet's WPS add-in (`java/wps/`, see "WPS Office") drives it; each response carries the next RPC.
  The add-in runs in WPS's local WebView (`Origin` null, `file://` or `http://127.0.0.1:*`), so the
  integration answers its preflight and its requests with `Access-Control-Allow-*` headers for exactly
  those origins when one of `X-Zotlet-WPS`, `X-Zotero-Connector-API-Version`, `Zotero-Allowed-Request`
  is present (`Integration.wpsCors`; also `Access-Control-Allow-Private-Network: true` for Chromium's
  private-network check); any other origin gets no CORS headers. Zotero's own rule stays: a request
  with an `Origin` must carry a connector header. A client that says `processorName: "WPS"` (in the
  execCommand body or in its `Application.getActiveDocument` answer) gets Word's session
  (`Integration.wpsSessionOptions`): `fieldType: Field`, `nativeFieldTypes: [Field, Bookmark]`,
  `outputFormat: html`, `modernData: false` (XML `data-version="3"` with
  `<pref name="fieldType" value="Field"/>`; never JSON v4 or `Http`), `setBibliographyStyle` +
  `alwaysSetBibliographyStyle` (the bibliography paragraph settings go with every refresh, so a
  document first written in Word shows its indents in WPS from the first refresh),
  `trackBibliographyStyle`, `finalCommit`, footnotes. Any other HTTP client keeps Zotero's `Http`
  field type and JSON data, as before.
- **Microsoft Word**: macOS through `/integration/macWordCommand` on the same port, Windows through the
  helper's `ZoteroMessageWindow` (see "Microsoft Word").
- Commands: `addEditCitation`, `addEditBibliography`, `refresh`, `setDocPrefs`, `removeCodes`.
  Field codes are Zotero's (`ITEM CSL_CITATION {…}`, `BIBL … CSL_BIBLIOGRAPHY`) with full `itemData`,
  so Zotero refreshes zotlet documents from the embedded data. `itemURI()` must not change.
- Zotero round trip (checked against zotero/xpcom/integration.js): Zotero rejects a document whose
  stored `fieldType` is not the app's primary/secondary type (Word and WPS: Field/Bookmark). So zotlet
  **never rewrites the stored fieldType** (and keeps other prefs). New documents default to `Field`;
  a document Zotero wrote with bookmarks keeps `Bookmark` (it is in `nativeFieldTypes`). Document
  Preferences no longer offers the bookmarks choice (`Word.sessionOptions` has no `bookmarks`); in a
  session that still has that option, unchecking it falls back to the session's main type
  (`defaultFieldType`, `Field`) — never to LibreOffice's ReferenceMark, which no word processor here has.
  Citation items not in the library by id are matched by DOI; their existing URIs (Zotero's) stay
  first and the zotlet URI is appended, so both Zotero and zotlet find the item.
- The picker shows the style menu only for the first citation of a new document (like Zotero);
  later the style is changed through Document Preferences.
- Picking: the user wants a **native pop-up like Zotero's quick format bar, not the browser**.
  `ZOTLET_PICKER` is `auto` (the default) or `web`; the osascript/Cocoa picker of earlier versions
  (`java/quickformat.jxa.js`) was removed in 1.0.0.
  **Java's pop-up** (13 Nov 2026, the user: "a real pop-up, not back to
  the browser", in Word and WPS): `QuickPick.java`, a Swing window in zotlet's own JVM
  (undecorated, always on top, same request / answer / keys; `Picker.windowPick`). Its look (the user:
  "prettier, like Raycast"): a rounded card, a large search line without a box, chips for the chosen
  references (click removes), rows with a rounded highlight (mark, title, journal, authors + year), a bottom
  bar with the keys as clickable hints; light or dark like the system (`systemDark()`: defaults / reg /
  gsettings; `ZOTLET_PICKER_THEME`), fonts with Chinese glyphs (PingFang SC, Microsoft YaHei UI, else Sans
  Serif; `fit()` falls back per string). The user (13 Nov 2026, macOS, screenshot): no see-through frame around
  the card (the painted 22px shadow showed as one), more compact, several references must be choosable. So:
  the window is exactly the card (transparent corners with translucency, macOS' own `Window.shadow`; else
  `setShape`), 600×380, 32px rows, 16px search line; **a click puts a reference into the citation or takes it
  out** (`Model.toggle`), a double click inserts, Enter as before. No bottom bar in citation mode (the user: "still ugly, the bottom").
  **0.13.0 layout (the user, screenshot of 0.12.0: "太丑…像把功能硬塞上去的")**: under the search line comes the
  chips row (chosen references; tags, not buttons — only Insert is accent-filled). **1.0.0**: the accent
  **Insert** pill sits at the right end of that same chips row (the separate details row is gone; `chipsRow`
  BorderLayout: chips in the middle, Insert in a pill box at the east); with nothing chosen the Chips
  component draws a muted "Choose references below" on the row instead, so the header is two clean lines.
  (When the details row went, Insert got squashed flat — the BoxLayout had no taller sibling left to size
  the row — so `render()` now revalidates the content pane and the pill has a fixed 24px height.)
  **1.0.0 (the user: "这个功能其实我感觉也不需要，不然删除了吧")**:
  the quiet underline fields **Page / Prefix / Suffix** are gone from both pickers (Java's and the browser's),
  together with the chip "active" state they edited. A citation being edited that already carries a
  `locator` / `prefix` / `suffix` (from Zotero, Word or an older zotlet) keeps them: the picker hands those
  values back unchanged (`QuickPick.Model.keepExisting` / `state.kept` in pick.js) and zotlet still formats
  them; no new ones can be set from zotlet. The style picker keeps a bottom bar with plain Cancel / Use style buttons + the checkbox. `QuickPick.warm()` (server start) reads the
  system colours and the font list once, so the first pop-up opens at once (`dark()` re-reads in the background).
  `QuickPick.Model` holds the behaviour without AWT (UnitTest.java); `test/popup.test.js` opens the real
  window on Xvfb (`java/test/PickWindowTest.java`, screenshots with `ZOTLET_SCREENSHOTS`) and answers a
  WPS (HTTP) citation through it (`ZOTLET_PICK_KEYS="type:…;enter;enter"` presses keys in the window). It has only run on
  Linux/Xvfb: keyboard focus on Windows (a background program may be refused it; a WScript `AppActivate`
  is tried once) and on macOS (`Desktop.requestForeground`; `apple.awt.UIElement` keeps the stand-alone
  JVM out of the Dock) was confirmed by the user's screenshot (the pop-up had the keyboard).
  Only when no window can be shown (headless) or it throws, zotlet falls back to the browser picker
  (`/pick.html?id=…`, answered by `POST /api/pick/done`, closing it cancels, 30 min timeout), which
  `Picker.openPicker` shows as a Chromium `--app` window when possible, else a tab.
  `ZOTLET_PICKER=web` forces the browser picker. Before picking, `frontApp()` records the app in front
  (`lsappinfo`, no permission prompt); `activateApp()` brings it back (`open -b`) afterwards.
- A document whose style is not installed (e.g. APA or a GB/T 7714 style, after the built-in set changed) is never
  silently switched: `ctx.installStyle(uri)` downloads it from the style repository; if that fails
  the user gets an alert and the document is left unchanged (Document Preferences still works).
- A busy port (Zotero running) only prints a warning; the web app still starts.

## Microsoft Word

The user wanted Word to work on computers without Zotero (macOS 15, Word 16.9x first; Windows too).
How Zotero's Word plugins reach Zotero, read from zotero-word-for-mac-integration and
…-for-windows-integration (their templates are in `java/word/`, unchanged, GPL; `java/word/NOTICE.md`):

- **macOS**: `Zotero.dotm` (in Word's startup folder
  `~/Library/Group Containers/UBF8T346G9.Office/User Content.localized/Startup.localized/Word`) runs, per
  button, `curl http://127.0.0.1:23119/integration/macWordCommand?agent=MacWord16&command=…&document=<Word.app>`
  (through `~/Library/Application Scripts/com.microsoft.Word/Zotero.scpt` when needed) and expects 200
  within 2 s. Zotero then drives Word with Apple Events (its ObjC dylib). zotlet answers that URL on its
  HTTP integration port (`Integration.HttpIntegration`). Since 0.5.0, `WordMac.java` handles the
  document RPCs in Java and runs `java/word/word-mac.applescript` handlers with ordinary
  `osascript -l AppleScript -s s` (source on stdin). The JXA helper was removed after the user's Mac
  reported exit 139 before it wrote anything. No Foundation/AppKit bridge is used in the Word path.
  AppleScript variables start with `z`
  so they never clash with Word's terms. The operations follow Zotero's `build/src/*.m`: fields are
  PRINTDATE fields re-found by position, codes ` ADDIN ZOTERO_<code> `, rich text pasted from the
  clipboard (Word is sandboxed), clipboard restored, document data in custom properties `ZOTERO_PREF_n`
  (255-unit chunks, never split a surrogate pair), unlink = raw event `«event sWRD2489»`, Track Changes off
  during a command. `zInit` captures the document name/full path, view settings and selection before the
  picker; every handler checks that same document (no active-document fallback), and insertion uses the
  original story/start/end. Closed/renamed/ambiguous documents fail safely. Java parses osascript's
  source-form strings/lists as data, never evaluates them. Rich paste saves the clipboard as an AppleScript
  record and restores it plus smart-paste settings within the same invocation, including on Word errors.
  Completion/close restores Track Changes and view settings, even when initialization partially fails.
  After unlink/delete, session handles account for shifted field indices. `WordMacTest.java` tests the
  adapter at its script boundary; `test/fake-osascript.mjs` tests the production process path with the
  HTTP toolbar flow. These tests do not execute Word's dictionary or the native clipboard: Mac validation
  is still required. `ZOTLET_WORD_OSASCRIPT` is an executable-path override for process-boundary tests.
  **0.6.0:** handlers must have names distinct from every variable and parameter. In 0.5.0,
  `zRange` named both a handler and the variable holding its result; the second lookup in `zSetText`
  failed with -1700 (reported source span 13903:13941). Lookup handlers are now `zGetRange`,
  `zGetField`, `zGetStory`; `test/applescript.test.js` guards against binding collisions and runs a
  native AppleScript range-binding probe on macOS without Word. The release workflow requires it
  before publishing. This language test still does not validate actual Word Apple events/clipboard.
  Native stderr is kept in `word.log`; the alert extracts the actual execution/syntax error and maps
  its source offset to a line, keeping unrelated JP2 clipboard warnings out of the alert.
- **Windows**: `Zotero.dotm` (in `%APPDATA%\Microsoft\Word\STARTUP`) looks for a window of class
  `ZoteroMessageWindow` and sends `zotero.exe … -ZoteroIntegrationCommand X -ZoteroIntegrationDocument "path"`
  as WM_COPYDATA (UTF-8, dwData 1). `java/word/word-win.ps1` (Windows PowerShell 5.1, always present;
  C# via Add-Type for the hidden window and message boxes) opens that window, reports commands as
  `{"event":"command"}` lines, and does the document RPCs through COM, ported from Zotero's
  `document.cpp` / `field.cpp`: QUOTE fields (type 35) whose code is then replaced, rich text by
  `Range.InsertFile` of a temporary RTF, bookmarks re-added after text changes.
- `Word.java`: the helper process (one JSON line per request/answer, `{ id, method, args }` →
  `{ id, result | error }`), the session (`Integration.runSession` with Word's options: Field/Bookmark,
  RTF, `trackBibliographyStyle` so the Bibliography paragraph style is set once, as Zotero does),
  button presses run one at a time, and `install()`: copy the template (and the Mac script) unless a
  `Zotero.dotm` is already there; on macOS 15 the copy into Office's container may be refused, then
  (once, marker `~/.zotlet/.word-install-asked`) Finder shows the file and the folder to drag.
  `zotlet word-install` runs it by hand; the server runs it at start (`ZOTLET_WORD_INSTALL=0` turns it off);
  `zotlet office-install` does Word and WPS together (exit 1 only when both fail).
- Unsupported buttons (Add Note, annotations, citation explorer) get an alert.
- **A Mac Word session that fails** shows `Picker.alert` (osascript's own `display alert`, no permission
  needed) with `Word.failure(...)`: when macOS refused Automation (-1743, "not authorized") it says
  what to allow; otherwise the error text and where `word.log` is. The error also goes to
  `~/.zotlet/word.log`. (Until 0.13.0 this alert had a branch for zotlet running inside TBtools, whose
  Info.plist lacks `NSAppleEventsUsageDescription`; the plugin is gone.)
- Tests: `test/word.test.js` drives the whole path with `test/fake-word.mjs` standing in for the helper
  (`ZOTLET_WORD_HELPER`, `ZOTLET_WORD_MODE=mac|windows`). The AppleScript and COM parts are checked
  only on real machines: PowerShell 7 parses the script and compiles its C#, and its JSON shapes were
  checked with fake COM objects; nothing here has run against Word yet. `~/.zotlet/word.log`
  (`ZOTLET_WORD_LOG`) records the Mac helper's AppleScript errors with the failing snippet.

## WPS Office

zotlet's own add-in (`java/wps/`, MIT, no third-party code) adds a **zotlet** tab to WPS 文字 with five
text buttons (`ribbon.xml`, `size="normal"`: Add/Edit Citation, Add/Edit Bibliography, Refresh,
Document Preferences, Unlink Citations; English labels, bilingual screentips and tips). `index.html` loads `wps.js` (the document
side of Zotero's HTTP citing protocol) and `main.js` (the ribbon callbacks → `Zotlet.run(command)`).
It uses WPS's object model with the same names as Word's (`Application`, `Documents`, `Fields.Add`,
`Range.Duplicate`, `CustomDocumentProperties`, `Font`, `ParagraphFormat`); nothing here has run in a
real WPS yet (see the end of this section).

- **Connection**: `fetch` to `http://127.0.0.1:23119/connector/document/execCommand`, then
  `/respond` per RPC, with `Content-Type: application/json`, `X-Zotero-Connector-API-Version: 3`,
  `X-Zotlet-WPS: 1` and `processorName: "WPS"` (`ZotletConfig.port` overrides the port, for tests).
  One command at a time (a second click while one runs is ignored); every request resolves the
  document again through `Application.Documents` (by full path or name) and nothing of the object
  model is kept across the `await`; a closed document, a lost connection or an error ends cleanly,
  and a bilingual alert says to start zotlet and keep it running when zotlet does not answer.
- **Fields, as Zotero's Word plugin writes them**: `wdFieldAddin` (81) fields whose code is
  ` ADDIN ZOTERO_ITEM CSL_CITATION {…} ` / ` ADDIN ZOTERO_BIBL {…} CSL_BIBLIOGRAPHY ` (one space at
  each end). A new field starts as ` ADDIN ZOTERO_TEMP ` showing `{Updating}` (so it cannot vanish
  while the picker is open) and is removed when the picker is cancelled or anything fails
  (`finally`, and stale ones at the start of the next command). Fields are read from the text and
  from every footnote (`Footnote.Range.Fields`) and sorted by position (a footnote's where its
  reference mark stands); ids come from the citation id in the code (`F0:I<citationID>`, `F2:<n>:I…`
  in a footnote, `F0:B` for the bibliography), so they survive other fields being unlinked.
  `Document.cursorInField` matches a selection that overlaps the field or sits right after it.
  `Document.convert` moves a citation between the text and a footnote (zotlet does not call it yet).
- **Document data**: `CustomDocumentProperties` `ZOTERO_PREF_1`, `_2`, … — old pieces removed
  last-first, new ones of at most 255 UTF-16 units, never splitting a surrogate pair
  (`chunks()` in wps.js; `Wps.propertyChunks` in Java is the reference, `UnitTest.java` checks it).
  Documents Zotero wrote with "store citations as bookmarks" keep working: a `ZOTERO_BREF_*`
  bookmark whose code is in a property of the same name, read, refreshed and unlinked as such
  (the same convention as the Word backends).
- **Rich text**: citeproc's HTML is parsed in the add-in (`htmlToSegments`: i/em, b/strong, sup, sub,
  u, `font-variant:small-caps`; `csl-entry` divs become paragraphs, a `csl-left-margin` is followed by
  a tab) and applied with `Font` properties. The result is written behind a leading sentinel
  (`\uE000`) so the range cannot collapse, all six flags are reset on it (a citation takes
  citeproc's formatting, never the cursor's), the runs are formatted, then the sentinel is deleted.
- **Bibliography layout**: `Document.setBibliographyStyle` (twips) is stored and applied to every
  paragraph of the bibliography field on each refresh (`alwaysSetBibliographyStyle`): first-line and
  left indent, line spacing (exactly), space after, tab stops — twips / 20 = points; the paragraph
  style `Bibliography` when WPS has it. The paragraph after the field is made its own first (a
  paragraph mark is inserted when text follows the field directly), so the body text never takes the
  bibliography's indents.
- **Installing** (`Wps.java`): copies `java/wps/` to `<jsaddons>/zotlet_<version>/` (older `zotlet_*`
  folders go) and registers `<jsplugin name="zotlet" type="wps" url="http://127.0.0.1:<port>/wps/"
  version="<version>" enable="enable_dev" install="null"/>` in `publish.xml` (and in `jsplugins.xml`
  when that file exists). An existing file keeps every other add-in byte for byte — only zotlet's own
  entry (self-closing or with a closing tag) is replaced — and a file that is not a WPS add-in list is
  left alone (the install fails with a message). Nothing is written when the same version is already
  in place. The jsaddons folder: macOS
  `~/Library/Containers/com.kingsoft.wpsoffice.mac/Data/.kingsoft/wps/jsaddons` or `~/.kingsoft/wps/jsaddons`,
  Windows `%APPDATA%\kingsoft\wps\jsaddons`, Linux `~/.local/share/Kingsoft/wps/jsaddons`
  (`ZOTLET_WPS_ADDONS_DIR` overrides it, for tests); on macOS the quarantine attribute is removed
  from the copy. The server runs it at start with its real port (`ZOTLET_WPS_INSTALL=0` turns it
  off); by hand: `zotlet wps-install`, or `zotlet office-install` for Word and WPS together. The
  add-in is served by the web app under `/wps/` (read-only, nothing outside `java/wps/`); only that
  path gets the CSP that allows inline script and `connect-src` to 127.0.0.1:*, for WPS's WebView —
  the app's own page keeps its strict CSP.
- Tests: `test/wps.test.js` with `test/fakewps.js`, an in-memory WPS with Word's text-stream semantics
  (field markers take positions and are hidden in `Range.Text`, per-character font flags,
  per-paragraph formats, one shared footnote story, bookmarks, document properties, a cursor that
  moves with the text), runs the real `wps.js` against the real jar: the CORS rules, `/wps/`, the
  installer, a first citation (style choice, locator / prefix / suffix, one superscript run), editing
  inside and right after a citation, the bibliography layout in points and the paragraph after it,
  Nature ↔ GB/T 7714—2015 (fixture styles in the test's styles folder), a citation in a footnote, a bookmark document, cancel and unlink, and
  **WPS → Word → WPS**: the fields and properties written in WPS go through a Word session
  (`test/fake-word.mjs`), back into WPS, and to Word again, with `fieldType` `Field` and XML
  `data-version="3"` throughout and the same numbering. **What real WPS showed** (the user, macOS, the sandboxed WPS, 15 Dec 2026): with that
  `publish.xml` entry the zotlet tab appears and every button works — citations, bibliography,
  refresh, Document Preferences, unlink — without a proxy. The ribbon shows **no images from the
  add-in at all** (neither `image="…svg"` nor `…png"`: the buttons came up with their labels only),
  and a `size="large"` button keeps an empty icon area above its label. So, by the user's choice,
  the five buttons are `size="normal"` text buttons (no icon area, the text is the button; WPS
  stacks them three to a column). Where WPS's object model differs from Word's, the add-in's
  `safe()` wrappers keep one failed call from breaking a command, and the terminal and
  `~/.zotlet/word.log` say what happened.

## Chinese literature

What Jasminum does for Zotero, as far as citing needs it; no CNKI scraping (no public interface, captchas;
the sandbox could not test it either), so references come in through what CNKI / Wanfang / VIP export.

- `Refs.java`: `detect()` + `parse()` for EndNote tagged (`%0`), RefWorks (`RT`; CNKI writes some tags in
  lower case), NoteExpress (`{Reference Type}:`), RIS, BibTeX and GB/T 7714 reference lines
  (`[1]张三,李四.题名[J].刊名,2020,47(3):12-18.`; J, D, M, N and the other type letters). Every record then
  goes through `normalizeItem`. Details: several authors in one field split at `;`, issue "03" → "3", the
  database's own page (cnki.net, wanfangdata, cqvip) is not kept as URL (GB/T would print `[J/OL]` + link),
  thesis degree → `genre` (博士学位论文). The samples in `test/fixtures/cnki/` were written from the formats
  as remembered, not downloaded from CNKI: check against a real export when the user reports one.
- `POST /api/import-refs` `{ text, name?, projectId? }` → `{ format, added, duplicates, skipped, ids, results }`;
  `POST /api/import` (the paste box) hands text that `Refs.detect` recognises to the same code. A record
  without DOI/PMID is a duplicate of a library item with the same title + year (only on this path; DOI/PMID
  matching in `Store.findDuplicate` is unchanged). The page reads dropped `.txt/.enw/.net/.ris/.bib` files as
  UTF-8, else GB18030 (`readText` in app.js).
- Names: `Metadata.hanName` splits 张三 / 欧阳修 / 王小明 (2–4 Han characters, compound surnames) into family +
  given; longer Han strings stay literal (organisations). Only `Refs` uses it; `cleanName` is unchanged.
  The list, the pickers (app.js, pick.js, `Picker.java`) show 张三、李四 / 张三 等.
- `normalizeItem` sets `language` to `zh-CN` (kana: `ja`) when the title has Han characters and none is
  given. At render time `engine.js` gives items without a language one (Han title → zh-CN, else en-US) on
  the copy it renders, never in the library or in a document's embedded data.
- Citation keys / ids: `Metadata.surnamePinyin` (a table of common surnames) → `zhang2020`; unknown → `ref2020`.
- Styles: a style with `default-locale="zh-CN"` is built with `locales-zh-CN.xml` (`zlNew` in engine.js);
  every other style still gets en-US whatever its default-locale (the recorded answers depend on that).
  The GB/T 7714 styles (no longer bundled since 1.0.0; test fixtures in test/fixtures/styles/, installed
  under Styles by the tests) are CSL-M (`<layout locale="en">` next to the default layout), which
  citeproc-js handles: English items get et al., Chinese ones 等. Their ids in documents are their
  zotero-chinese.com URIs, so Zotero with the same style installed opens the document.

## PDFs

- Dropping a PDF on the list still imports by DOI (`POST /api/pdf/import`, raw `application/pdf`,
  300 MB). Since 1.3.0 the dropped bytes are stored as a copy directly (`POST /api/files/attach?mode=copy`)
  without asking; a drop on a row does the same. **Add PDF…** (selection bar / row menu) opens the page's
  hidden `<input type="file" accept=".pdf,application/pdf" multiple>` and uploads copies (no second-process
  AWT dialog, which stole focus in `Zotlet.app`). **Link external PDF…** is inside the row menu's `PDFs`
  submenu (and the top level when the row has no PDF yet), using the system chooser
  (`POST /api/files/choose`) + `POST /api/files/attach` `mode: link`; linked originals are never copied,
  modified or deleted.
- Metadata is `~/.zotlet/attachments.json` (`itemId`, `mode` `copy|link`, absolute `path`, `filename`,
  `primary`, `added`). Copies are `~/.zotlet/files/<item-id>/<safe name>`. Nothing is written into
  the CSL item. The first file is primary; `POST /api/files/primary` changes it. The main list shows
  a small icon when a row has at least one PDF. The citation picker does not.
- **Reading in zotlet**: double-click (main list), row-menu `Open PDF` and clicking a primary file in
  the `PDFs (N)` submenu open the PDF in ocrp (`/ocrp/`; the vendored single file `java/ocrp/index.html`),
  not the system reader. `public/app.js` asks `POST /api/files/check` (`ok` / `missing`; it never runs
  any dialog), then sends `{ type: 'open', id, filename, mode, token }` over
  `BroadcastChannel('zotlet-ocrp')`. An open reader answers `{ type: 'ack', id }` within 80 ms and is
  reused (tabs inside ocrp hold the attachment id); only when nobody answers does it open
  `/ocrp/#zotlet=<att-id>&mode=<copy|link>` in a named window (the hash stays, so reloading reopens the
  same PDF). ocrp checks `meta[name="zotlet-token"]` — standalone/GitHub Pages loads are untouched —
  streams bytes with `GET /api/files/raw?id=…` (managed-copy check, 300 MB cap, 404 when missing).
  `/ocrp` and `/ocrp/` get `CSP_OCRP` (inline script/style, blob workers); when the local pdf.js files
  exist (always in a release/full build) the page's cdnjs URLs are rewritten to `/ocrp/pdf.min.js` and
  `/ocrp/pdf.worker.min.js`, served by `Server.ocrpFile`, and the CSP drops the CDN; without them it falls
  back to `CSP_OCRP_CDN`. pdf.js is version 3.11.174 (Apache 2.0).
  `POST /api/files/open` / `Desktop.open` is kept for the `PDFs (N)` submenu's
  `Open in system reader` item (so `#row-menu` does not grow). With no PDF, double-click still edits;
  Enter and the Edit button / row-menu Edit always edit. A missing file returns `{ missing: true }` and
  the UI lets the user pick a replacement (`POST /api/files/replace`) without changing copy vs link.
  Deleting an item asks, when stored copies exist, whether to delete them (`deleteCopies`); linked
  paths are never deleted.
- **In-place PDF autosave** (1.3.0): a stored copy (`mode: copy`) is its own source of truth. ocrp keeps
  a clean `Uint8Array` copy (`zBase`) of the bytes before pdf.js may transfer the buffer (no 40 MB cap),
  snapshots `zBase`/`zDirty` per tab, and saves through one shared `Blob` Web Worker built from the
  inlined pdf-lib (`#mPlib`): it strips old `ocrp`/`readaside`/`miniread` annotations (or all markup
  annotations when `annOff`), clears `/Names/EmbeddedFiles` and the catalog/pages `/AF` arrays, adds
  `Highlight` annotations (`QuadPoints` computed on the main thread via `page.getViewport({scale:1})`)
  and attaches `ocrp-notes.json` (`ATT`, the plain note objects without `anns`). An empty note list still
  saves (stripped) so deleting the last note or Clear cleans the file. Saves are serialized per attachment
  (one active, one trailing), debounced 1500 ms after real mutations only (typing, picture paste/remove,
  finished translation/chat, delete, Clear, Undo); opening/restoring notes never marks dirty, and an
  untouched open does not rewrite the file. `⌘S` flushes immediately; `P` uses the same worker path for a
  copy and `keep()` for link/standalone. `POST /api/files/save-pdf?id=…` (raw PDF, 300 MB) calls
  `Attachments.overwriteCopy`: atomic `Store.writeAtomic(path, bytes, false)`, copies only (links 400),
  managed-path check, missing file 404, and deletes `<file>.pending.json`. Crash safety:
  `window.__zotletFlush()` (used by `Zotlet.app` on quit) saves the active dirty copy tab and POSTs the
  notes of dirty background copy tabs to `POST /api/files/pending-notes?id=…` (10 MB JSON, atomically
  `<file>.pending.json`, copies only); `GET` returns the stored JSON or `{"notes":null}`; `pagehide` and
  `tabClose` leave pending notes the same way. `openPdf` load precedence for a copy: pending notes
  (baked in and the pending file removed), else the embedded `ATT` (clean), else the legacy
  `~/.zotlet/ocrp-notes/<fp>.json` or localStorage mirror (migrated into the PDF, legacy file deleted).
  Link tabs keep the old notes-file route (`POST /api/ocrp/notes?fp=…`) and never write the PDF.
- `extractDOI`: XMP / document-info metadata first, else the most frequent DOI in the inflated page
  text (headers/footers repeat the article's own DOI; reference-list DOIs appear once), earliest first
  on ties. Checked on real BMC/Hindawi PDFs; tests use synthetic PDFs (`makePdf` in helpers).
- No DOI found, or the lookup failed → the result row lets the user type the DOI. If that import
  succeeds, the PDF is attached to that item. While the row is open, “Attach to selected reference”
  can attach it to the one selected item instead.
- Headless (no display, or `zotlet.headless=1`): the chooser and open fail with a clear error.
  Tests point `ZOTLET_CHOOSE_FILE` at a text file whose first line is a path, `cancel`, or `error`,
  and `ZOTLET_OPEN_LOG=stdout` prints `open-pdf:` instead of launching a reader.

## Citation styles

- `Citations.listStyles()` returns bundled styles, then `~/.zotlet/styles`. A dependent (journal) style is listed
  with `file` = its parent's file (what to render with), `path` = its own file and `parent` = parent id;
  one whose parent is missing is left out. Always render from `style.file`.
- The style menu ends with "Get more styles…", which opens the styles dialog (search, Installed tab,
  Add .csl file). The index comes from `https://www.zotero.org/styles-files/styles.json`, cached in
  memory and in `~/.zotlet/style-index.json` (used when offline). Downloads try zotero.org first,
  then raw.githubusercontent.com (`<name>.csl`, `dependent/<name>.csl`). Installing a journal style
  installs its parent if needed; a parent still used by a journal style cannot be removed; bundled
  styles cannot be removed or replaced. Styles are checked with citeproc before they are saved.
- No app name or brand wordmark in the UI (no favicon, no name in the top bar). The GitHub mark link
  (`.i.fill` icon, opens the repository in a new tab) and the About button are the exception by the
  user's request (1.1.0); About opens `#about-dialog`, redone in 1.1.6 as svguest's compact `#mAbout`
  card: 276px, radius 11, centered, × close at the top right, logo lockup + a clickable version chip
  (copies `zotlet <version>`, flashes `Copied`), one-line description, links GitHub · Releases ·
  License, then tiny meta lines (Thanks to Zotero · CSL; citeproc-js/Rhino/CSL/Word templates/ocrp/pdf.js
  licenses; © 2026 Jieqiang He · MIT).

## UI conventions

- Library rows are one compact line (`--row` 28px): the PDF mark and the topic chips sit on the title's line, the chips
  right after the title (`1.0.0`, the user: "文献和logo等其他信息都在一行，compact一些"; before, chips were a second
  line under the title and a row with topics was 48px). `.cell.title` is a flex row; the title gives way first
  (`flex: 0 100000 auto`, min-width 0); the topic chips can also shrink (`flex: 0 1 auto`, min-width 2.6em,
  `+N` stays) with an ellipsis when the column is truly too narrow (`1.1.7`, the user: "这个部分的各个tag
  也要可以伸缩").
- Look: warm neutral canvas (`--bg`), warm off-white panels, blue accent (`--accent`, #1a73e8 light /
  #4c8df6 dark, matching svguest; `--accent-hover` #1765cc / #619bf7, `--accent-ink` #1453b0 / #8bb8ff for accent text
  on soft tints, `--accent-soft` #e8f0fe / #2a3a52, chips in the same blue), 1px borders, 4px radius (6px panels/menus), 12px base font, 28px controls, 30px rows,
  48px top bar, 30px rows. Text colors keep ≥ 4.5:1 contrast (muted ≈ 4.5). Every color is a CSS variable in
  `:root` and overridden in `:root[data-theme="dark"]` (toast and on-danger colors included) —
  never hard-code colors in rules.
- Top bar (compact layout, the user's spec: "Web UI 顶部区域重构为与 svguest 菜单栏（#mMenuBar）完全一致的
  紧凑布局"): a single flex row 32px high (`gap: 3px; padding: 0 6px`), not a grid. Left to right:
  `.brand` (logo lockup, 16px high, padding 0 6px), a short `.topbar-sep`, `#btn-new` (+ Add
  references, accent-ink, hover accent-soft), `#btn-styles`, `#btn-export`, `#btn-about`, then the
  `<label class="search">` pushed right with `margin-left: auto` (height 24px, `flex: 0 1 230px`,
  input 24px, 1px border radius 6, `--panel-2`, 13px icon at left 8px, `kbd` 15px high, clear 18×18),
  then the second `.topbar-sep`, `#btn-github` and `#btn-theme` at the far right (the user: "github和主题
  放在search的right side"). `#btn-theme` is one 24×24 button toggling light ↔ dark: `.only-light`
  shows the moon in light theme, `.only-dark` the sun in dark; `dataset.themeState`, `aria-label` and
  `title` updated by `applyTheme()` in app.js; `theme.js` still sets the theme before paint. Buttons
  are `.tbtn` (24px high, flat, radius 5px, 12px; `.tbtn-icon` 24×24; hover `var(--hover)`).
  `test/ui.test.js` asserts the order (`btn-new`, `btn-styles`, `btn-export`, `btn-about`, `search`,
  `btn-github`, `btn-theme`), 32px bar, 24px buttons, 16px logo, GitHub and theme to the right of the
  search field with the theme button at the right edge (`topbar.right - theme.right <= 8`), and the
  panel seamless against sidebar and window bottom. `body.pick .topbar` keeps the picker's own 38px
  bar and `body.pick .search { margin-left: 0; flex: 1 1 360px }`.
- Seamless panes: `.main { padding: 0 }`, `.panel { border: 0; border-radius: 0 }`, `.layout` sidebar
  column `var(--sb-w, var(--sb-default, 196px))` (default 168px ≤ 860px); listbar 28px,
  `#view-title` 12px/600, `.btn.sm` 22px, `.row.head` 26px, `--row` 28px, `.nav` padding 6px,
  `.nav-item` 26px, `.sidebar-actions` 36px (buttons 24px).
- The sidebar is resizable (`1.1.7`, the user: "这个侧边栏最好可以和svguest的右侧栏一样伸缩"):
  `#sidebar-resizer` sits over the sidebar's right edge (`left: var(--sb-w, var(--sb-default))`, 9px
  hit area, 3px accent line on hover / drag / focus, `cursor: col-resize` like svguest's `.bksp`).
  Dragging sets `--sb-w` on `.layout` (140–360px, at most 45vw) and stores `zotlet-sidebar-w`;
  double-click or Home resets (removes the variable and the key), ArrowLeft/Right move it by 10px;
  the list panel follows. `body.resizing` disables text selection while dragging.
- The five data columns of the main list are resizable too (`1.1.8`, the user's spec: free drag on
  the header dividers, same look as `#sidebar-resizer`). The fixed checkbox column stays 36px
  (32px ≤ 640px); the others read `.table` variables `--col-title/-author/-year/-journal/-added`
  (unset → the old `minmax(0, 1fr) / 190px / 56px / 200px / 150px` defaults per breakpoint). While
  dragging, the five columns become `minmax(0, <share>fr)` shares written to `.table` and stored as
  `localStorage['zotlet-cols']` (JSON; read at start only when all 5 are finite positive numbers).
  `#col-resizers` (in `.table` right after `.row.head`, not inside it, so the header's children and
  sort clicks are untouched; hidden with `.row.head` in the empty state) holds one `.col-resizer` per
  boundary between visible header columns: 9px hit area over the 26px header only, a quiet 1px
  `::before` divider, and a 2px accent `::after` line on hover / focus and over the whole table
  height while `.dragging` (`--table-h` = table height). The drag cascades: dragging right grows the
  left column 1:1 and takes the difference from the columns to the right in order (Year 44px, Journal
  72px, …), dragging left the other way; minimums title 140, author 72, year 44, journal 72, added 80
  (fallback weights 480/190/56/200/150 for columns not displayed yet). Pointer drags use
  `setPointerCapture` + `body.resizing`; double-click or Home resets (removes the variables and the
  key), ArrowLeft/Right move by 12px; each handle has `role="separator"`, `aria-orientation`,
  `tabindex="0"` and `aria-label="Resize <Column> column"`. `ResizeObserver` on `.table` and `#rows`
  plus a call in `renderRows()` keeps the handles placed as rows, breakpoints or the sidebar width
  change; `--rows-sb` (rows scrollbar width) pads `.row.head` so header and row columns line up.
  The picker page restores its own `.main` padding 12px and `.panel` border/radius. At 860px and
  below `.topbar .tbtn` padding 0 5px, `.topbar-sep` margin 0 1px, logo 15px, `.search` `flex: 0 1
  170px; min-width: 90px` — the 700px view has no horizontal overflow.
  Removed on purpose (2026-11): the style menu and Bibliography dialog (citing happens in the word
  processor), the status bar, the export format menu, and Clear selection (Esc clears).
  **1.1.0**: the bottom version bar (`.app-foot` / `#app-version`, "zotlet 1.0.0") and the blank strip
  under the list panel are gone (the user: "最下面显示版本好的状态栏和留白…都不需要了"); `body` has two grid
  rows, `.main` no longer pads the bottom, and the About dialog shows the version instead.
  `serverLooksDifferent()` compares `state.version` with `/api/ping`, no longer DOM text.
  Edit and Add PDF are in the selection bar: double-click opens the primary PDF when one is
  attached, and still edits when there is none. Enter still edits.
- Search box: compact 24px field at the right end of the top bar (`--panel-2`, 1px border), accent
  border and ring and accent icon on focus, `/` hint, a clear (×) button while it has text
  (`clearSearch()` is shared with Esc and the no-match empty state). Its placeholder names the scope:
  `Search in “<project>”…` or `Search all references…`.
- Sorting: header buttons Title / Authors / Year / Journal / Added; first click A→Z (Year and Added:
  newest first), second reverses, third returns to the default (newest import first). Saved in
  `localStorage['zotlet-sort']`. Added sorts by library order (= import order, so it works for old
  references too); the time shown (local, to the second: `YYYY-MM-DD HH:MM:SS`) comes from `web-state.json` `added: { itemId: ISO time }`, recorded
  by `store.addItems` (older references show no date). Only main-list rows (`.table .row`) have the
  sixth column; picker rows keep five.
- Project actions are three direct buttons at the bottom of the sidebar; Rename/Delete are disabled
  when no project is selected. No overflow menus for them (they can get clipped).
- Buttons are uniform: every sidebar / dialog button is a full 28px control (`.btn`; `.btn.sm` 22px
  inside the list's selection bar and dialogs); the top bar uses the flat 24px `.tbtn` buttons above.
  The project buttons are text-only, equal width, in a 36px bar at the sidebar's bottom.
- Export scope: the selection if any, else everything currently visible (library, project, or
  search results); shown in the Export button's tooltip and the toast. Export is one zip
  (`Export.toZip`: RIS + CSL JSON + BibTeX + README). Dropping a CSL JSON file imports it
  (`POST /api/import-csl`, every item through `normalizeItem`).
- Empty states (empty library, empty project, no search matches) are centered in the list panel,
  hide the column header, and offer one action.
- Rich text in titles: only `<i> <b> <sub> <sup>` are rendered (`richTitle()` in app.js builds DOM
  nodes — never assign item data to `innerHTML`). citeproc output is the only HTML set via innerHTML.
- Dialog structure is always head → (tabs) → `.dialog-body` (the only scrolling part) → `.dialog-foot`.
  A form that spans body + foot is a flex column (`.dialog-panel` or `.dialog > form`). Flex items
  in dialogs use `flex: 1 1 auto`, never `flex: 1`: a 0% basis collapsed the body to 0px in Safari
  (the user saw only the tabs and a clipped footer). Do not reintroduce sticky footers with negative
  margins. `test/ui.test.js` checks every dialog's body height and that its controls stay inside the box.
- The toast is a `popover="manual"` so it shows above modal dialogs (top layer).
- Theme: `theme.js` sets `data-theme` before first paint from `localStorage['zotlet-theme']`,
  falling back to `prefers-color-scheme`. The selected project and style are also in localStorage.

## Testing notes

- Node (and Playwright) are test tools only. `npm test` builds the jar and runs:
  - `test/app.test.js`: API requests, every export format, PDFs, style installs and word-processor sessions
    over the HTTP citing protocol (a WPS session on a document Zotero wrote for Word, a document whose
    style is missing, and the plain HTTP protocol) against a real zotlet process; every answer and
    document, after normalizing random ids, times and paths, must equal `test/fixtures/golden.json`.
    That file was recorded from the Node implementation the user had used with GenOffice, before it was
    removed (1.0.0 re-recorded the five WPS-session entries and dropped the TCP ones). When behaviour changes on
    purpose, update the golden entries by hand (or record them again from the jar: `ZOTLET_RECORD=1 node --test
    test/app.test.js`, then read `git diff test/fixtures/golden.json`) and say so in the commit.
    It also checks data-file invariants, the PubMed fallback, `/ocrp` (token + CSP, local pdf.js),
    its PDF endpoints (`files/check`, `files/raw`, `files/save-pdf`, `files/pending-notes`) and the notes
    store directly.
  - `test/ui.test.js`: the page in Chromium against the jar (pickers are opened through an HTTP command,
    as the WPS add-in does; Playwright is found through `NODE_PATH` when it is installed elsewhere).
    Also covers opening a PDF in ocrp, reusing the open reader for a second reference via BroadcastChannel,
    the system-reader fallback item and the row menu staying scroll-free; dropping/Add PDF storing copies
    and `Link external PDF…`; and the in-place autosave round trip through the real pdf-lib worker (worker
    save, no rewrite on open, deleting the last note stripping annotations/attachments, pending recovery
    from a background tab and the quit flush, `⌘S`).
  - `test/unit.test.js`: `java/test/UnitTest.java` (picker request/answer, the WPS installer and the
    document-data pieces, JSON numbers) and syntax checks of the add-in.
  - `test/word.test.js`: Microsoft Word (see that section).
  - `test/wps.test.js`: WPS Office (see that section).
  - `test/popup.test.js`: Java's own citation pop-up on a virtual screen (skipped without Xvfb).
  - `test/chinese.test.js`: CNKI-style files and GB/T 7714 text in, names / language / ids, the GB/T 7714
    styles out (copied from test/fixtures/styles/ into the test's ~/.zotlet/styles; built-in list asserted as
    nature, science, cell, pnas).
- Packaging and releasing, step by step for people and agents: `.claude/skills/zotlet-package/SKILL.md`.
- The sandbox has no route to doi.org / Crossref / NCBI / zotero.org: zotlet reads `ZOTLET_FETCH_BASE`
  (https://host/path → <base>/host/path) and the tests serve a fake internet there (`startInternet` +
  `fakeFetch` + fixtures). `test/fixtures/elsevier-crossref.json` mirrors what doi.org returns for the
  acceptance-check DOI `10.1016/j.plaphy.2026.111729`.
- DOI lookup order (`Metadata.lookupDOI`): doi.org; if that fails, Crossref's API and PubMed in parallel
  (Crossref wins). PubMed = NCBI E-utilities `esearch` (`<doi>[doi]`, then `[aid]`) → PMID → the ctxp CSL
  record, accepted only if its DOI matches.
- `fetch()` cannot override `Host`; the Host-header test uses `http.get`.
- After any UI change, run the browser tests with `ZOTLET_SCREENSHOTS` and look at the PNGs (light, dark,
  dialogs, 700px-wide window). The narrow test asserts there is no horizontal overflow.

## Java version (2026-11)

The user asked for zotlet without Node. `java/src/zotlet/` was ported line by line from the Node app to
Java 11 (`--release 11`, java.base + java.desktop only: no `java.net.http`, no `jdk.httpserver`, so it
runs on any Java 11+ runtime), checked against it request by request, and then the Node app was removed
(its answers live on in `test/fixtures/golden.json`). Until 0.13.0 zotlet could also run as a TBtools-II
plugin; that was removed in 1.0.0 together with the LibreOffice/GenOffice support — zotlet is a Java
app that starts with the user's own Java, and cites in Word and WPS.

- `Json.java` writes exactly like `JSON.stringify` (key order, number format, 2-space pretty print);
  `Text.java` has JavaScript's `\s`, `trim`, `encodeURIComponent` / `decodeURIComponent` (Java's differ).
- **citeproc-js runs in Rhino 1.7.15.1** (pure Java, MPL 2.0; `lib/rhino-*.jar`), loaded from
  `citeproc/citeproc_commonjs.js` with `java/src/zotlet/engine.js` as glue (JSON strings in and out).
  Rhino is ~20x slower than V8 at building an engine (APA: ~5 s), so engines are cached per style file
  (+ mtime/size) and reused; `engine.js` also short-cuts citeproc's macro lookup (a full-tree walk per
  macro). Two citeproc instances (`Citations.js` and `plainJs`) render the formatted and the plain-text
  pass of a refresh at the same time. `Citations.warm()` prepares Nature and the two newest user styles at start.
- Test hooks (env): `ZOTLET_FETCH_BASE` (https://host/path → <base>/host/path, a local mock),
  `ZOTLET_OPEN_LOG=stdout` (print picker URLs and alerts), `ZOTLET_WPS_ADDONS_DIR` (where the WPS
  installer puts the add-in), `ZOTLET_WORD_HELPER` / `ZOTLET_WORD_MODE` (a stand-in for Word),
  `--http-port` (0 = any port).
- Build: `scripts/build-java.sh` (javac, Rhino from Maven Central, citeproc from the npm registry and
  pdf.js from cdnjs, all SHA-256 pinned) → `java/build/lib/` + `java/build/pdfjs/`.
  `scripts/package-java.sh` → `dist/zotlet-<v>.zip` (`public/`, `styles/`, `locales/`, `word/`, `wps/`,
  `ocrp/`, `pdfjs/`, `lib/`, `citeproc/`, `start-java.command` / `start-java.sh` / `start-java.bat`,
  README, LICENSE, THIRD-PARTY.txt, VERSION; the launchers find a JDK incl. Homebrew, SDKMAN and
  micromamba envs, on Windows also Adoptium, Java, Microsoft and Scoop).
- `scripts/package-win.sh` → `dist/zotlet-<v>-windows-{x64,arm64}.zip`: pinned WebView2 NuGet
  (1.0.4402.50, loader DLL shipped next to the exe and LoadLibrary'd — no MSVC .lib linking) and pinned
  Temurin 21.0.12.1+1 (Windows x64/arm64 jmods, plus a host Temurin 21.0.12.1 jlink for the cross slice;
  jlink refuses a host/runtime version mismatch). `windows/ZotletApp.cpp` compiles with
  `zig c++ -std=c++17 -O2 -DUNICODE -target x86_64-windows-gnu|aarch64-windows-gnu -municode -static
  -Wl,--subsystem,windows` (mingw has no `<wrl.h>` and no `EventRegistrationToken`, so the file carries a
  small COM callback template and `windows/include/EventToken.h`); the ICO is packed by
  `scripts/make-ico.py` (PNG entries, stdlib only), resources by `zig rc` (icon, version block, the
  PerMonitorV2 manifest); every PE is checked by `scripts/verify-pe.py` (exact machine 0x8664/0xAA64, GUI
  subsystem for Zotlet.exe, `.rsrc`, and zero libstdc++/libgcc/libwinpthread imports). The child JVM runs
  under a Job object (KILL_ON_JOB_CLOSE), stdout is piped into `~/.zotlet/zotlet.log`, the port comes from
  the printed `zotlet · http://127.0.0.1:<port>` line, window bounds persist in `HKCU\Software\zotlet`,
  and the WebView2 user-data folder is `%LOCALAPPDATA%\zotlet\WebView2`. Each window's WebView2
  controller is created once (`creating` guard; the completion handler navigates to the queued URL), the
  tray uses `NOTIFYICON_VERSION_4` (event in `LOWORD(lParam)`), accelerators are routed through
  `GetAncestor(msg.hwnd, GA_ROOT)` because WebView2's HWNDs are grandchildren, `WM_ENDSESSION` flushes
  synchronously, and the COM callbacks answer `IAgileObject`. The JVM's stdin is a real `NUL` handle
  (`STARTF_USESTDHANDLES` with a null stdin is what made `[Console]::InputEncoding` throw in the Word
  helper), the server start polls on a 30 s budget, and a destroyed window's handles are cleared. The zips
  unpack to a top-level `Zotlet\`; `verify-pe.py` also reads `Zotlet.exe`'s version resource and compares
  it with `package.json` (`--version=`). The Linux host JDK digest is pinned, so CI cross-jlinks without
  a preinstalled Temurin 21.0.12.1. Not yet run on real Windows (cross-compiled and PE-checked only —
  like the Word COM path).
- `scripts/package-mac-arm64.sh` → `dist/zotlet-<v>-macos-arm64.dmg`: probes a working `swiftc`, verifies
  an arm64 JDK, renders the iconset from `logo/zotlet.svg` with `rsvg-convert`, compiles
  `macos/ZotletApp.swift` (`swiftc -target arm64-apple-macos13.0 -O -framework Cocoa -framework WebKit`),
  slices `Contents/Resources/jre` with `jlink --add-modules java.base,java.desktop` (`--compress zip-6` on
  JDK 21+, `2` on JDK 17; `--no-jre` skips it for dev), copies the zip payload into
  `Contents/Resources/app/`, strips xattrs, ad-hoc signs (`codesign --force --deep --sign -`), verifies
  (`codesign --verify --deep --strict`) and writes the DMG with an `/Applications` symlink.
- `Zotlet.app` (`macos/ZotletApp.swift`): talks to `http://127.0.0.1:23121/api/ping`; reuses a running
  zotlet (`ownsServer = false`, `⌘Q` leaves it alive), otherwise starts
  `Contents/Resources/jre/bin/java -Dzotlet.home=…/app -jar …/lib/zotlet.jar web --port 23121` (or `0`
  when another program holds the port; reads the printed URL; falls back to `java` on PATH if no `jre/`
  was bundled), logging to `~/.zotlet/zotlet.log`. Two WKWebViews sharing `WKWebsiteDataStore.default()`:
  Library (1120×740, autosave `ZotletLibrary`) and Reader (1280×860, autosave `ZotletReader`, title
  tracked from `webView.title`); `window.open` for `/ocrp` loads/focuses the single Reader window (so
  BroadcastChannel reuses its tabs), other http(s) URLs open in the browser. Menu: About, Hide, Quit; File
  (Library ⌘1, Reader ⌘2, Close ⌘W); Edit responder actions; View (Reload ⌘R, Full Screen ⌃⌘F) — no ⌘S /
  ⌘O / ⌘F so the pages handle them. `WKUIDelegate` file/alert/confirm, `WKDownloadDelegate` → `NSSavePanel`.
  `applicationShouldTerminateAfterLastWindowClosed` is false so Word/WPS citations stay up; Dock reopen
  and the `[z]` `NSStatusItem` menu (Open Library, Open Reader, Show ~/.zotlet, View Log, Quit) bring
  windows back. `applicationShouldTerminate` returns `.terminateLater`, evaluates
  `window.__zotletFlush()` in both web views with a 2.5 s guard, then replies and sends SIGTERM to its
  child JVM (only when `ownsServer`). `Info.plist` has `com.jieqianghe.zotlet`, `LSArchitecturePriority`
  arm64 and `NSAppleEventsUsageDescription` for Word automation.
- The release workflow (`.github/workflows/release.yml`) **only verifies, never publishes** (the user,
  2026-12-17: releases are cut locally in five minutes; the macOS runners queue far longer): three
  independent jobs — `macos-arm64` on `macos-15` (Apple Silicon; `macos-14` was retired 2026-11-02):
  AppleScript test + DMG artifact; `windows` on `ubuntu-latest`: both zips artifact; `test` on
  `ubuntu-latest`: `npm test` with Java 17. Publishing is `build-all.sh` + `gh release create` from the
  local machine (SKILL.md › Release).
- Packaging runbook for people and agents: `.claude/skills/zotlet-package/SKILL.md`; `check-env.sh` checks
  the JDK/jlink arch, working `swiftc`, `codesign`/`iconutil`/`hdiutil`/`rsvg-convert`, and the ocrp
  sibling + byte identity; `build-all.sh` syncs, builds, tests and packages both artifacts.

## History: the 2026-11 rebuild

The previous tree (`web/`, `session.js`, `tcp.js`, `http.js`, …) mixed this app with unrelated
subsystems and was unreliable. What was found and what was done:

- **Removed** (dead code or non-goals): the Zotero Connector endpoints for saving web pages, the `docx` command, a `picker.jxa` integration whose script did
  not exist in the repo, PDF folder scanning/linking, a style editor/repository browser, and worker
  files. The Word/LibreOffice/GenOffice bridge was removed too, which broke citing for the user; it was
  restored right after as `src/integration.js` (see above). `package.json` referenced 16 test files that did not exist; `web/server.js` imported
  modules that were never served; the error text referred to a `zotlet-macos-arm64` folder.
- **Problems fixed along the way**: abstracts were stored with raw JATS markup; the launcher opened
  the browser after a fixed 1.5s sleep and gave no guidance when `node` was missing or not on the
  double-click PATH; a second launch failed with "port in use" instead of opening the running
  instance; project rename/delete used native `prompt()`/`confirm()`; export ignored the selection;
  the bibliography had no in-text citation and no rich-text copy; the theme was applied after load
  (light flash in dark mode); duplicate detection only looked at DOIs.
- **Rebuilt** as `src/` + `public/` with the invariants above, 13 bundled styles (latest versions
  from the CSL repo), server-side BibTeX/RIS export (escaping, `--` page ranges, unique keys,
  `\textit{}` for italics, CRLF RIS), and tests (unit, API, browser).
- Existing user data is read as-is: same paths (`~/.zotlet/library.json`, `web-state.json`), same
  env vars (`ZOTLET_HOME`, `ZOTLET_LIB`), and same project shape.
- **2026-12 (1.0.0), the user's decision**: zotlet focuses on Microsoft Word and WPS Office. The
  TBtools-II plugin (`java/plugin/`, `zotlet.plugin`, `test/plugin.test.js`), the LibreOffice /
  GenOffice TCP transport (port 23116, `ReferenceMark` fields, RTF output) and the osascript/Cocoa
  picker were removed; zotlet's own WPS add-in (`java/wps/`, `Wps.java`), the CORS rules for it on
  23119, `start-java.bat` and `zotlet wps-install` / `office-install` were added. `public/` was not
  touched except one toast string.

## Working style for future changes

- Keep it small: no frameworks, no bundler, no new runtime dependencies without a strong reason.
- Put behavior in `java/src/zotlet/` where it is testable; keep `public/app.js` to UI wiring.
- Add or update a test with every fix; run `npm test` before committing.
- Don't commit `dist/`, `java/build/`, `node_modules/` or anything from a real `~/.zotlet`.
- Commits carry no AI attribution (no `Co-Authored-By` trailers).
- When a change is done and `npm test` passes, push it straight to `main` (the user's standing
  request); a working branch, if any, is kept in sync with `main`.
