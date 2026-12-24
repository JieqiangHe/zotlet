# Changelog

The release workflow publishes the section of the released version as its GitHub release notes.

## 1.5.1 — 2026-12-25

- **PDF reader** — Each tab saves its own document and notes, even if you switch tabs during a save.
  The Mac app waits for pending saves on quit. Cleared notes stay deleted when you reopen the PDF.
  You can retry failed saves and use `⌘S` or `Ctrl+S` inside note fields.
  Exporting a linked PDF keeps the original intact and uses the correct filename after a tab switch.
- **Library** — **Add PDF…** attaches files to the selected reference on every use. Removing references
  from a parent topic leaves child-only entries alone. CSL JSON imports now match records without a DOI
  or PMID by title and year, including duplicates in the same file.
- **Citations** — Citations now use the correct footnote numbers in Word and WPS and the correct
  endnote numbers in Word. Selecting a reference again restores its locator, label, prefix and suffix.
  The desktop picker now searches all editors as well as authors.
- **Word on Windows** — Fixed unlinking multiple fields, inserting fields in notes, deleting bookmarks
  and saving long document properties containing emoji. The Word helper reports errors and tries to
  restart once if it exits unexpectedly.
- **macOS** — Fixed the file chooser, downloads and bringing the reader back to the front. A download
  replaces an existing file only after it finishes. The bundled Java runtime now includes the
  elliptic-curve provider needed for HTTPS connections.
- **Exports and storage** — ZIP exports process PDFs one at a time to reduce memory use. If an archive
  is too large, zotlet suggests exporting by topic or leaving out PDFs. Removing or replacing a
  stored PDF also clears its pending notes.
- **WPS installation** — `wps-install` and `office-install` now honor `--port` and `ZOTLET_PORT`.

## 1.5.0 — 2026-12-17

- The native Windows apps (`Zotlet-<version>-windows-{x64,arm64}.zip`, `Zotlet.exe` with WebView2) are
  gone: they never worked on a real machine and are not worth maintaining. On Windows, use the universal
  `zotlet-<version>.zip` with `start-java.bat` as before — the Word (Zotero tab) and WPS (zotlet tab)
  citing, the reader and everything else are unchanged. The release is now two files again: the zip and
  `zotlet-<version>-macos-arm64.dmg`.

## 1.4.4 — 2026-12-17

- WPS add-in: a command that fails (zotlet not reachable, a document that closed, a session error)
  reports `false` to the ribbon instead of `true`, and the tests stop at the failing command with the
  add-in's own message — this is what made the release workflow's WPS test fail twice on a slow runner
  without a word of explanation.
- Download names are all lowercase now: `zotlet-<version>-macos-arm64.dmg` and
  `zotlet-<version>-windows-{x64,arm64}.zip`, like `zotlet-<version>.zip`. Inside, the apps keep their
  names (`Zotlet.app`, `Zotlet.exe`, the `Zotlet\` folder).

## 1.4.3 — 2026-12-17

- Windows: `Zotlet.exe` now initializes OLE/COM as a single-threaded apartment before touching WebView2
  (the missing piece that made every start fail with the "needs WebView2" box, even with the runtime
  installed). Environment errors are told apart: only `0x80070002` (no runtime) opens Microsoft's
  download page; any other failure shows its real `0x%08lX` code and points at `zotlet.log`, and the
  synchronous return of `CreateCoreWebView2EnvironmentWithOptions` is checked before waiting for the
  callback. A fixed-version runtime in `<Zotlet>\webview2\` is used when present.

## 1.4.2 — 2026-12-17

- Windows shell, second review: the JVM gets a real `NUL` stdin handle (the root cause of the Word
  helper's invalid-console-handle error), the server start polls on a 30 s budget, a destroyed window's
  handle is never read again, and `GetMessageW` errors end the loop cleanly.
- The Windows zips unpack to a top-level `Zotlet\` folder; `Zotlet.exe` carries the real version in its
  version resource and manifest (checked by `scripts/verify-pe.py` against `package.json`).
- `scripts/package-win.sh` pins Adoptium's digest for the Linux host JDK too, so CI on `ubuntu-latest`
  cross-`jlink`s without a preinstalled Temurin 21.0.12.1; `--arch x64|arm64` and `--no-jre` compose.

## 1.4.1 — 2026-12-17

- Windows shell fixes before its first real use: the Library and Reader windows now actually load their
  pages (the WebView2 controllers were created without a navigation), the Reader's `/ocrp/` opens on
  demand, a second launch and `Ctrl+1`/`Ctrl+2` work from inside the WebView, the tray icon reacts to
  left click and context menu with `NOTIFYICON_VERSION_4`, and the child JVM is created suspended and put
  into its kill-on-close job object before it can spawn anything. `WM_ENDSESSION` runs the notes flush
  synchronously within its budget, and the WebView2 handler objects answer `IAgileObject`.

## 1.4.0 — 2026-12-17

- New self-contained **Windows** apps for x64 and arm64: `Zotlet-<version>-windows-<arch>.zip` holds
  `Zotlet.exe` (a native WebView2 shell, cross-compiled with zig, no MinGW runtime DLLs), the pinned
  `WebView2Loader.dll`, the same `app\` payload as the macOS app and a `jlink` runtime sliced from pinned
  Temurin 21.0.12.1 — Windows 10+, no Java or Node install needed. The universal zip stays Java-free.
- The Windows shell mirrors Zotlet.app: Library (Ctrl+1) and Reader (Ctrl+2) windows, a `[z]` tray icon
  (Open Library / Open Reader / Show ~/.zotlet / View Log / Quit), closing a window keeps citing alive,
  downloads ask where to save, and quitting runs `window.__zotletFlush()` first (2.5 s guard) before the
  child JVM is stopped. A second launch brings the running window back.
- `word-win.ps1` no longer fails when Java runs without a console (`CREATE_NO_WINDOW`).
- The release workflow builds the Windows zips on `ubuntu-latest` (zig + pinned Temurin) and publishes all
  four artifacts together.

## 1.3.0 — 2026-12-16

- Notes, translations, Q&A and screenshots are saved directly into the stored PDF
  (`~/.zotlet/files/<item-id>/<file>.pdf`) in the background, as standard PDF Highlights plus the
  embedded `ocrp-notes.json` attachment Preview, iPad and Zotero can read. Opening a PDF writes
  nothing; deleting the last note removes its annotations; `⌘S` saves at once; unsaved notes left by
  a crash live beside it in `.pending.json` and are baked in at the next open. Linked PDFs stay
  read-only.
- Dropping a PDF or **Add PDF…** stores a copy under `~/.zotlet/files/` without asking; **Add PDF…**
  uses the page's own file input. **Link external PDF…** stays under the row menu's **PDFs** submenu.
- pdf.js is bundled and served by zotlet (`/ocrp/`): reading works offline.
- New **Zotlet.app** (macOS Apple Silicon) and `Zotlet-1.3.0-macos-arm64.dmg`: a native shell with
  Library and Reader windows, the `[z]` menu bar item, downloads through a Save panel and a safe
  flush on quit. The universal zip stays Java-free; the app bundles its own minimal runtime.
- The packaging skill covers both artifacts, the cross-repo ocrp sync and the environment checks.

## 1.2.1 — 2026-12-16

- The About dialog description and credits now include the built-in ocrp PDF reader (GPL 3+), and the
  README mentions reading attached PDFs in ocrp, its notes folder and in-place saving of stored copies.
- GitHub repository description and topics align with Word/WPS citations and the PDF reader.

## 1.2.0 — 2026-12-16

- Attached PDFs open in zotlet's own reader, ocrp (served at `/ocrp/`), instead of the system viewer:
  double-click a reference, use **Open PDF**, or click the primary file under **PDFs (N)**. A reader
  window already open is reused for another reference; the token is injected only in zotlet's copy of
  the page. The **PDFs (N)** submenu still offers **Open in system reader**.
- Notes written in ocrp are kept with the library (`~/.zotlet/ocrp-notes/`), so they follow the
  reference rather than only one browser, and existing browser notes migrate on first open.
- Pressing `P` in ocrp saves the commented PDF in place for stored copies; linked files are never
  modified (it falls back to saving a copy).
- A missing PDF still offers to choose the file again before opening.

## 1.1.8 — 2026-12-16

- The five data columns of the library list can be resized by dragging the dividers between the
  header titles (same quiet divider / accent line as the sidebar handle; the guide runs down the whole
  table while dragging). Dragging cascades into the neighbouring columns in order down to their
  minimum widths; the widths are kept as shares so they scale with the window and are remembered
  (`zotlet-cols`); double-click or Home resets them; Arrow keys nudge by 12px. Header and rows share
  the same tracks and line up, including with a vertical scrollbar.

## 1.1.7 — 2026-12-16

- The sidebar can be resized by dragging its right edge, like svguest's column splitters: a 9px
  handle with an accent line on hover/drag, a remembered width (double-click resets to 196px;
  Arrow keys nudge it). The list follows the edge.
- Topic chips in a row can shrink too: the title gives way first, then the chips shorten with an
  ellipsis (keeping at least a couple of letters; `+N` stays).

## 1.1.6 — 2026-12-16

- The **About** dialog is svguest's compact card now: 276px, centered, logo and a copyable version
  chip, a one-line description, GitHub · Releases · License links and small thanks/license lines.
- The GitHub mark and the light/dark button moved to the right of the search field, at the far right
  of the top bar.

## 1.1.5 — 2026-12-16

- The top bar lines up with the panes below again: the logo sits in a 220px sidebar column (its left
  edge with the sidebar items, its border continuing the sidebar's), Add references starts at the list
  panel's left edge, and About ends at its right edge.

## 1.1.4 — 2026-12-16

- The top bar is a calm, flat menu bar like svguest's: the logo, Add references, the search field and
  the right-hand Styles · Export · GitHub · light/dark switch · About are flat buttons (hover shows a
  tint) instead of one outlined box per button; only the search field and the switch have a track.

## 1.1.3 — 2026-12-16

- The zotlet logo (the [z] mark and word, `logo/zotlet-lockup.svg`) is in the top bar again, at the
  left before Add references, following the current theme colour.

## 1.1.2 — 2026-12-16

- The top bar's order follows svguest now: Styles · Export · GitHub · light/dark switch · About —
  About is the last button at the right end.

## 1.1.1 — 2026-12-16

- The top bar is one toolbar in the style of svgcase: each control is a recessed 30px track holding a
  raised 24px button — Add references, the search field, Styles · Export · About · GitHub, and a
  light/dark switch (two icons with a sliding thumb) — on a 48px bar. The big blue Add references
  button and the two-column top bar are gone; the sidebar's bottom bar matches the 48px height.

## 1.1.0 — 2026-12-16

- The bottom version bar (and the blank strip under the list) is gone; the list panel now reaches the
  bottom of the window. Next to the theme toggle there are an **About** button (dialog with the version,
  GitHub link, license and credits) and a **GitHub** mark linking to the repository, like svguest.
- The top bar's right side is ordered: Styles · Export · About (same width) | GitHub · theme.
- README rewritten shorter, in the style of svguest and svgcase.
- Fixed the Windows/Linux test of `wps-install` (an explicit install creates the jsaddons folder there) so
  CI on Ubuntu passes.

## 1.0.0 — 2026-12-16

zotlet 1.0.0: a small Java reference manager for writing with **Microsoft Word** and **WPS Office**.

- **Built-in styles are Nature, Science, Cell and PNAS now.** The two bilingual GB/T 7714—2015 styles
  (顺序编码 / 著者-出版年) were removed from the built-in set at the user's request; they can still be
  installed under **Styles** (or from a `.csl` file) and zotlet renders Chinese references with 等 in them
  as before. Documents that already use them keep their citations; if the style is missing zotlet says so
  and asks for it under Styles (or Document Preferences).
- **Page / Prefix / Suffix are gone from the citation picker** (Java's pop-up and the browser picker):
  a citation is just the references you chose. Citations that already carry a page locator, prefix or
  suffix (from Zotero, Word or an earlier zotlet) keep them when edited, and refresh renders them as
  before.
- In Java's pop-up **Insert** sits on the same row as the chosen references now (no separate line
  under them), and it is no longer squashed flat.
- Library rows are one compact line again: the topic chips sit on the title's line right after the
  title (with the PDF mark) instead of on a second line under it, so a reference with topics is
  30px high like every other row.
- The accent colour is svguest's blue now, in light (`#1a73e8`, hover `#1765cc`, ink `#1453b0`) and dark
  (`#4c8df6`, hover `#619bf7`, ink `#8bb8ff`), with the soft tints and chips in the same blue; the
  citation pop-up (Java) uses the same palette. The canvas and panels keep their warm neutrals.
- zotlet now focuses on two word processors: **Microsoft Word** (macOS, Windows, through Zotero's
  own Word template) and **WPS Office 文字** (macOS, Windows, Linux, through zotlet's own add-in).
  The documents are the same in both — Zotero's `ADDIN ZOTERO_ITEM` / `ADDIN ZOTERO_BIBL` fields and
  `ZOTERO_PREF_n` document data — so a `.docx` goes Word → WPS → Word unchanged, and Zotero itself
  opens and refreshes it in Word. LibreOffice and GenOffice support, and the TBtools-II plugin, are
  gone (`zotlet.plugin` is no longer built).
- **WPS Office**: a new zotlet tab with five buttons (Add/Edit Citation, Add/Edit Bibliography,
  Refresh, Document Preferences, Unlink Citations; bilingual tips). It is zotlet's own MIT code,
  needs no Zotero and no proxy: it talks to zotlet on 127.0.0.1:23119 directly (Zotero's HTTP citing
  protocol, allowed for a local WebView). The buttons are text only (this WPS shows no add-in
  images in the ribbon). Citations are written with italic, bold, super/subscript,
  underline and small caps; the bibliography gets the style's tab stop, hanging indent, line and
  entry spacing (twips → points); citations in footnotes work; documents Zotero wrote with
  "store citations as bookmarks" keep working. zotlet installs the add-in at start
  (`zotlet wps-install` by hand) into WPS's `jsaddons` folder and serves it from its own port.
- **Windows launcher**: `start-java.bat` finds a JDK (JAVA_HOME, PATH, Adoptium, Java, Microsoft,
  Scoop, micromamba), checks that it runs zotlet, starts the server and keeps the window open.
  `start-java.sh` / `.command` also find a micromamba OpenJDK (`lib/jvm/bin/java`).
- `zotlet office-install` puts the Zotero tab into Word and the zotlet tab into WPS in one go.
  `--no-office` (or `ZOTLET_NO_OFFICE`) starts without the citation service; `--no-word` still works.
- **Document Preferences** no longer offers the bookmarks option: new documents always use fields.
  A document that stores `fieldType="Bookmark"` keeps it (as Zotero does), and unchecking a stored
  bookmark choice now falls back to fields instead of LibreOffice's ReferenceMark.
- A bibliography refreshed from WPS gets its paragraph settings on every refresh, so a document
  first written in Word shows the right indents in WPS from the first refresh.
- The package is one zip, `zotlet-<version>.zip` (`public/`, `styles/`, `locales/`, `word/`, `wps/`,
  `lib/`, `citeproc/`, the three launchers, README, LICENSE, THIRD-PARTY.txt, VERSION).

## 0.13.0 — 2026-11-18

- The citation pop-up’s header is arranged in two clear lines now: the references you chose (chips) on
  the first, and a details line with **Page / Prefix / Suffix** plus the **Insert** button on the second.
  The fields are quiet underlines whose placeholders name them (the underline turns accent while you
  type), instead of a strip of filled boxes that looked bolted on. Before you choose a reference the
  details line shows “Choose references below” and the fields stay out of the way.
- A chip is drawn as a tag, not a second button: the active reference is a soft accent chip. **Insert**
  is the only accent-filled control, so the eye goes to the action.
- With several references chosen they all stay visible (the chips keep the full width); the details
  line and Insert sit underneath.
- The browser picker (used when no pop-up window can be shown) gets the same underline fields.

## 0.12.0 — 2026-11-18

- The citation picker’s locator line (Page / Prefix / Suffix, the page number and the words around
  a citation) is quiet now: one line of soft-filled fields whose placeholder names them, with the
  accent colour only while you type — the same style as the search box, in the Java pop-up and the
  browser picker, in light and dark. The old row of three bordered boxes with labels is gone.
- The line appears only after you choose a reference, and disappears again when the last one is
  removed, so a fresh picker stays clean. Page is narrow; Prefix and Suffix are wider. What the
  fields do is unchanged: Page gives `(Lovelace, 2020, p. 12)`, Prefix `see `, Suffix `, fig. 2`.

## 0.11.1 — 2026-11-17

- Dragging a topic onto **All references**, or onto another topic, shows “Moved … to top level” or
  “Moved … under …” once the move is saved. In Chrome a real mouse drag highlighted All references
  but never delivered the drop, so the topic stayed put and the notice never appeared.
- A page left open from an older zotlet (or from before this one was restarted) shows a banner:
  the server was restarted or updated, and the page needs to reload. Reload is one click, and it
  happens on its own when you are not in the middle of editing. Requests from the old page are
  still rejected.

## 0.11.0 — 2026-11-17

- **Add to topic** opens next to its button, under the column header, and stays inside the window.
  The row menu does the same. A long menu no longer covers the titles.
- The row menu keeps Open PDF, Add PDF, Edit and Delete in view. Per-PDF actions (open, make
  primary, remove) and the topic list each sit in their own submenu, so several PDFs no longer
  force a scrollbar over the common actions.
- Topic names on a library row are chips on their own line under the title, in a darker readable
  colour. Two names show; further names collapse to +N, and hovering shows the full list.
- Deleting a topic uses a wider dialog. **Keep references** is the ordinary button; only
  **Delete references too** is red. What each choice does is unchanged.
- Dragging a topic under another, or back to the top level, shows a short notice:
  “Moved … under …” or “Moved … to top level”.
- Export asks whether to include PDFs. Leave it off for the bibliography only (CSL JSON, BibTeX
  and RIS). Turn it on to add stored copies from zotlet’s files folder, and linked originals when
  the file can still be read. README.txt in the zip lists each PDF that was included or missing.
- The file chooser is raised in front of the browser. The notice that tells you to use that window
  is still shown.

## 0.10.0 — 2026-11-16

- **Topics are a tree.** The flat project list is now a nestable research-topic tree (子仓库). An existing
  library is upgraded in place: each project becomes a top-level topic and keeps its references.
  A topic can contain sub-topics. A reference can belong to several topics at once; membership stays in
  `web-state.json`, not in the CSL item and not in `attachments.json`.
- Opening a topic lists that topic and every topic under it. The count on the left includes those
  references. Search and Export follow the same scope: the references on screen, which are the open
  topic and its sub-topics (or the selection, if there is one).
- New references imported while a topic is open are filed in that topic as well as the library.
  Existing references can be filed by dragging them onto a topic, or from **Add to topic** in the
  selection bar and the row menu. Removing a reference from a topic drops only that membership.
- Deleting a topic always asks first. References that would then belong to no topic can be deleted
  with it, including references that were only in a sub-topic. References that also belong to another
  topic are kept. Choosing to keep them removes only the grouping. Stored PDF copies are still asked
  about when references are actually deleted.
- Topics can be renamed. Drag a topic onto another to nest it, or to the top or bottom edge of a row
  to place it before or after that topic. Drop it on All references to make it top-level again.
- Each library row shows the topic names the reference belongs to.
- The citation pop-up in Word, GenOffice and LibreOffice opens on the topic that is open in the
  library, including its sub-topics. The list can be switched back to all references. It still does
  not open PDFs, and a double-click still inserts the citation.

## 0.9.0 — 2026-11-16

- **PDFs can be stored or linked.** Dropping a PDF still imports its DOI. zotlet then asks, every
  time, whether to store a copy under `~/.zotlet/files/<item-id>/` or only link to the original
  path. There is no remembered default. Link mode uses a native file chooser (the browser does not
  expose the absolute path). A linked file is never copied or deleted. Attachment metadata is in
  `~/.zotlet/attachments.json`, not in the CSL library. A reference may have several PDFs; the
  first is primary and can be changed. Double-click opens the primary PDF in the system reader
  when one is attached, and still edits the reference when there is none. **Edit** and **Add PDF**
  are in the selection bar and the row menu. A missing file can be picked again. Deleting a
  reference that has stored copies asks whether to delete those copies. The word-processor citation
  pop-up does not show or open PDFs. The file chooser and opening a PDF need a desktop.

## 0.8.0 — 2026-11-16

- **Page locators now appear in in-text citations** for all five bundled styles. Official CSL versions of
  Nature, Science, Cell and GB/T 7714 also omit the in-text locator, so zotlet adds it as follows
  (the locator label `"page"` is passed through to citeproc when a page is set in the picker):
  - GB/T 7714 author-year (著者-出版年): the page follows the closing parenthesis, as in the standard —
    `（Watson and Crick，1953）737` (this bilingual style uses short, not all-caps, names in the text; the bibliography still uppercases surnames). To put the page outside the parentheses, each cited item is wrapped
    in its own `（…）`. Several items in one citation therefore appear as `（A，2020）；（B，2021）`
    rather than the official `（A，2020；B，2021）`.
  - GB/T 7714 numeric (顺序编码): a superscript page follows the bracket, `[1]737`. Brackets are per
    number so the page is not trapped inside them (`[1, 737]`). Adjacent numbers still collapse where
    citeproc can (`[1-3]`); a locator on one item in a multi-cite sits after that item’s bracket.
  - Nature, Science and Cell: official styles have no in-text locator, so zotlet appends a short
    English page label, `, p. 737` (or `, pp.` / another short locator term when the label is not
    “page”). Nature and Cell keep this in the superscript; Science keeps it in italic inside the
    parentheses, `(1, p. 737)`.
- **Refresh with no citations clears the bibliography.** Deleting every citation and clicking Refresh
  still updates existing bibliography fields and leaves them empty, like Zotero. The notice is
  “No citations found in this document. The bibliography has been cleared.” /
  “本文没有找到引用，已清空参考文献。” When the document has no bibliography field, the original
  shorter notice is unchanged.
- **Prefix and suffix stay with the rest of a superscript citation.** Nature (and other
  `vertical-align="sup"` styles) with a prefix such as “see” and a suffix such as “for details” could
  show “see 1 for” in superscript and “details” at baseline after a document reload and Refresh.
  citeproc emits `\super …\nosupersub{}`; LibreOffice’s official Zotero Integration then resets the
  paragraph style and re-applies character formatting on the field, which can split at spaces. zotlet
  now rewrites that RTF as a single `{\super …}` group and turns ordinary spaces inside it into RTF
  non-breaking spaces, so the whole citation stays one typographic run.
- **TBtools Others → Plugin menu.** `getPluginName()` already returns `zotlet 0.8.0`, and TBtools uses
  that after Install Plugin in a running session and in Manage Plugins. At startup, however, TBtools
  `implementPlugin` labels the menu with `pluginDir.getName()` — the install folder `zotlet` — not the
  plugin’s display name. Renaming the packaged folder would change the install path
  (`~/.TBtools/.Plugin/zotlet/`) and could leave a stale copy, so the cold-start menu still shows
  `zotlet`. This is a TBtools limitation, not something the plugin metadata can override.

## 0.7.0 — 2026-11-16

- GB/T 7714—2015 author-year (著者-出版年) in-text citations now list both authors of a two-author work
  (for example WATSON and CRICK), instead of collapsing them to “et al.” The bundled bilingual style
  had `et-al-min="2"` on the citation element, which treated a second author as “et al.” That did not
  match GB/T 7714—2015 §10.2.2 (one author: that name; two authors: both, joined with “和” or “and”;
  three or more: first author plus “等” or “et al.”). Bibliography settings are unchanged
  (`et-al-min="4"`). The numeric / 顺序编码 style is unaffected: in-text citations are numbers.
- Add Note and Add Annotation in the word processor no longer show an error dialog
  (`zotlet does not support "addNote" yet`). zotlet still does not insert notes or annotations;
  the document gets a short bilingual notice instead, and citations keep working.
- Citation / style pop-up (QuickPick): a single click selects a style or a reference (the first
  mouse click is no longer swallowed). Enter always inserts the chosen references, or the
  highlighted row if none are chosen yet. The first keystroke in the search field is no longer
  dropped. Choosing a reference no longer shifts the result list (space for the chip row is
  reserved). Each chosen item can have a page locator, prefix and suffix, which are passed to
  citeproc. The style menu stays on the first citation only; later style changes use Document
  Preferences, like Zotero.
- Refreshing a document that has no citations shows a bilingual notice
  (“No citations found in this document” / “本文没有找到引用”) instead of failing silently.
- The version number is shown in the web app footer, the startup banner and log, and the TBtools
  plugin name.
- README: if zotlet is not running, the official Zotero extension’s “could not communicate with
  Zotero… ensure Zotero is open” message means start zotlet; saving as .docx can lose citation
  fields (use .odt); Unlink Citations is irreversible.

## 0.6.0 — 2026-11-14

- Fix the Mac Word `zSetText` error “Can't make document … into the expected type. (-1700)”
  reported in 0.5.0. The text-range handler and the variable holding its result had the same name;
  the second lookup after inserting text could no longer call the handler. Range, field and story
  lookup handlers now have distinct names from all variables and parameters.
- Word error messages show the actual AppleScript error and its source line. Clipboard image warnings
  such as “Error creating a JP2 color space: falling back to sRGB” stay in `word.log`, alongside the
  complete error, instead of obscuring it in the alert.
- Releases now run the range-binding regression with the real AppleScript interpreter on macOS,
  as well as the Java, document-protocol and package checks. The interpreter check uses stand-in
  document/range values; real Word Apple events and clipboard operations still need a Mac with Word.
- Windows keeps its PowerShell/COM Word backend. GenOffice and LibreOffice keep their existing
  Zotero protocol integration; both paths are covered by the regression suite.

## 0.5.0 — 2026-11-14

- Word on a Mac now uses plain AppleScript, with the document session handled in Java. It no longer
  starts the JavaScript for Automation (JXA) Word helper that stopped with `exit 139` on the reported Mac.
  Windows continues to use its PowerShell helper; Zotero's Word templates and document format are unchanged.
- Each Mac command keeps the document and insertion position chosen before the citation pop-up opens.
  Switching to another document while choosing references cannot redirect the insertion there. If the
  original document is closed or renamed, the command stops and asks you to click the Word button again.
- Rich-text paste saves the clipboard first and restores it on both success and a Word error, along with
  Word's smart-paste setting. Track Changes and field/revision display settings are restored when a command
  finishes or fails. Unlinking several citations keeps the remaining field positions correct.
- The Mac adapter has automated checks for AppleScript result parsing, fields/bookmarks, document binding,
  state recovery, and the Word toolbar's complete citation/bibliography flow through a stand-in for osascript.
  These checks ran on Linux; the new AppleScript still needs verification with Word on a Mac.

## 0.4.1 — 2026-11-13

- The citation pop-up: no grey see-through frame around it, no bottom bar (an Insert button next to the chosen references), more compact, and references can be chosen with
  the mouse: a click adds one (click again to take it out), a double click inserts.
- Citing is quicker on a Mac: the pop-up opens at once (zotlet no longer tries the older macOS pop-up first,
  which did not start on some Macs, and prepares the window when it starts).
- Word on a Mac: when the helper that controls Word stops, the message and `~/.zotlet/word.log` now say why.

## 0.4.0 — 2026-11-13

- **Chinese literature without a plugin** (what Zotero needs Jasminum / 茉莉花 for): paste the GB/T 7714
  reference text that CNKI (知网), Wanfang or VIP show, or drop their EndNote / RefWorks / NoteExpress export
  (also RIS and BibTeX files from anywhere). Chinese names are split into family and given name, references
  with a Chinese title are marked `zh-CN`, and ids use pinyin (`zhang2020`).
- **GB/T 7714—2015 is built in** (numeric and author-date, the bilingual styles of the Zotero Chinese
  community): 等 after Chinese authors, et al. after English ones.
- **A real pop-up for choosing references on Windows and Linux** (and as the second choice on macOS, if the
  macOS one cannot start): a launcher-style window over Word, LibreOffice or GenOffice, light or dark like
  the system, with the same keys as on the Mac, instead of a browser window. The browser picker is only used
  when no window can be shown.
- Word on a Mac: when a button cannot be carried out, zotlet now says so in a message (before, nothing
  happened), and explains what to do when it runs inside TBtools, which macOS does not let control Word.
- New and not yet in daily use: the pop-up was checked on Linux only (on Windows it may need one click before
  it takes the keyboard), and the CNKI formats were checked against samples written by hand. If an export
  of yours is not read correctly, please send the file with a report.

## 0.3.0 — 2026-11-12

- **Microsoft Word** (macOS and Windows) without Zotero: zotlet puts Zotero's Word template into Word and
  answers its Zotero tab — Add/Edit Citation, Bibliography, Refresh, Document Preferences, Unlink — through
  Word's own scripting (AppleScript on macOS, COM via the PowerShell that comes with Windows). Documents stay
  Zotero documents (Word fields), so Zotero can open them too. New command: `zotlet word-install`.
- Word support is new: it was checked against a stand-in for Word, not yet in daily use. If something goes
  wrong, `~/.zotlet/word.log` has the details — please send it with a report.
- The TBtools plugin is now packaged and loaded the way TBtools does in the tests (start, closed class
  loader, second tab, reinstall, licence work-around, fallback panel).
- Building, testing and releasing are written down as a skill (`.claude/skills/zotlet-package`).

## 0.2.1 — 2026-11-12

- zotlet is now Java only: the Node version (`zotlet.js`, `src/`, `start-web.command`) is removed. Its
  behaviour is kept as recorded answers that the tests check the Java version against.
- TBtools plugin: removing or reinstalling the plugin while TBtools is open no longer leaves a broken zotlet
  behind; opening the new plugin takes over. `start-java` no longer opens a broken zotlet that is still
  running in TBtools; it says to quit TBtools first.

## 0.2.0 — 2026-11-12

zotlet without Node: it now also runs on Java, and as a plugin in TBtools.

### Use it in TBtools

- **TBtools-II plugin** (`zotlet.plugin`, also attached as `zotlet-0.2.0.plugin`): install it with
  *Install Plugin* and zotlet opens as a TBtools tab, running on TBtools' own Java. GenOffice and
  LibreOffice cite from it while TBtools is open. Export and *Add .csl file* use native Save / Open dialogs.
- Works around TBtools' browser license on Macs with the Intel build of TBtools (it picks the Apple-silicon
  key on every Mac, so the built-in browser refused to start); if TBtools' browser still cannot start,
  zotlet opens in your web browser and keeps running inside TBtools.

### Or with your own Java

- zotlet runs on **Java 11+** with the same page, data folder (`~/.zotlet`) and word-processor service
  (TCP 23116, HTTP 23119). Citations are formatted by the same citeproc-js, run by Rhino.
- Download the repository (or `zotlet-java-0.2.0.zip`) and double-click `start-java.command`, or run
  `./start-java.sh`; in a copy of the repository the first start builds zotlet.
- Every API answer, export file and word-processor session (GenOffice, LibreOffice, the HTTP protocol, and
  Word documents written by Zotero) is checked against the Node version by the test suite.

## 0.1.0 — 2026-11-05

The first release of zotlet: a tiny, local reference manager. If Zotero is more than you need, zotlet
covers the basics in a ~300 KB app, built on Zotero's word-processor plugins and open formats (CSL), so your
documents and references move freely between the two. It does need [Node.js](https://nodejs.org) (about
100 MB installed), which many people already have; zotlet uses that one and brings no runtime of its own.
Collect references for a project, cite them from your word processor, and export everything when you are done.

### Collect references

- **Projects** in the left pane (`+ New`, `Rename`, `Delete`), one per paper; a reference can be in any
  number of projects.
- **Import by DOI or PMID**: paste one or many at once. zotlet asks doi.org, then Crossref and PubMed,
  and cleans the author data, so Elsevier DOIs and similar import without validation errors.
- **Drop PDFs** on the list: the DOI is read from the file and the reference imported (the PDF itself
  is not stored).
- **Drop a CSL JSON file** exported from Zotero to bring an existing collection over.
- Search (`/`), sortable columns (Title, Authors, Year, Journal, Added), duplicate detection, and an
  edit dialog (double-click or Enter).

### Cite while you write

- Live citations and bibliographies in **GenOffice** and **LibreOffice** through the Zotero
  word-processor plugins: Add/Edit Citation, Add/Edit Bibliography, Refresh, Document Preferences.
  Quit Zotero first; zotlet uses the same ports (23116, 23119).
- On macOS the citation picker is a native pop-up over the document, like Zotero's quick format bar;
  elsewhere it opens in the browser.
- Documents stay **compatible with Zotero**: citations are Zotero fields with a full copy of each
  reference, so Zotero (also in Word, when *Also open in Microsoft Word with Zotero* is ticked before the
  first citation) can open and refresh them.

### Citation styles

- Nature, Science and Cell are built in. Under **Styles**, search and install any of the thousands of
  styles in the official CSL repository, or add your own `.csl` file.
- If a document uses a style you don't have, zotlet downloads it instead of silently switching styles.

### Export

- **Export** downloads the selection, project or whole library as one zip with **RIS**, **CSL JSON** and
  **BibTeX** (importable into Zotero).

### Look and running it

- Compact two-pane interface with light and dark themes (the choice is remembered).
- Runs on your own computer with your own Node.js (18.17 or newer, about 100 MB); nothing else to install. On macOS,
  double-click `start-web.command`; elsewhere run `start-web.sh` or `npm start`. zotlet opens in the browser
  at <http://127.0.0.1:23121/>.
- Your library is plain JSON in `~/.zotlet/`.

> zotlet has been tested in depth with GenOffice so far; LibreOffice uses the same protocol but has had
> less real-world use.

zotlet is an independent project, not affiliated with Zotero; thanks to the Zotero project and the CSL
community, whose plugins, styles and formats it uses. zotlet is MIT licensed; the bundled CSL styles and
locale stay CC BY-SA 3.0.
