# zotlet

A tiny local reference manager: collect the references for a paper, cite them while you write in
**Microsoft Word** or **WPS Office 文字**, and export them when you are done. It runs on the Java
already on your computer and opens in your browser. Your library is plain JSON in `~/.zotlet/`;
nothing is uploaded.

**Download: [latest release](https://github.com/JieqiangHe/zotlet/releases/latest)** · [GitHub](https://github.com/JieqiangHe/zotlet)

- Import by DOI / PMID, dropped PDFs, CNKI / Wanfang / VIP exports, or Zotero CSL JSON
- Live citations in Microsoft Word (macOS, Windows) and WPS Office (macOS, Windows, Linux), without
  Zotero; both write Zotero's fields, so a `.docx` moves between them unchanged
- Nature, Science, Cell and PNAS built in; GB/T 7714—2015 and thousands more under **Styles**
- Topics, PDFs (copy or link), and one-click zip export (RIS, BibTeX, CSL JSON, optional PDFs)

## Usage

Unzip `zotlet-<version>.zip` and start it: double-click `start-java.command` (macOS) or
`start-java.bat` (Windows), or run `./start-java.sh`. Needs Java 11+. The page opens at
`http://127.0.0.1:23121/`.

**Citing**: keep zotlet running. WPS gets a **zotlet** tab from zotlet's add-in, Word gets the
**Zotero** tab from Zotero's template — both installed automatically; restart the word processor
once. Add/Edit Citation opens a pop-up (type, click references, Enter). Add/Edit Bibliography,
Refresh, Document Preferences and Unlink Citations sit beside it; Unlink is irreversible.

**Topics**: the sidebar tree. Drag to nest or reorder; **Add to topic** is in the selection bar and
the row menu. **PDFs**: drop one on the list to import its DOI, then store a copy or link; double-click
a row with a PDF to open it. **Export**: downloads a zip of what is on screen (or the selection), with
optional PDFs.

## Data and license

Everything lives in `~/.zotlet/` as plain files (`library.json`, `web-state.json`, `files/`,
`styles/`, `word.log`); `ZOTLET_HOME` moves it.

MIT. Bundled CSL styles and locales: CC BY-SA 3.0 (Nature, Science, Cell, PNAS); citeproc-js:
CPAL / AGPL; Rhino: MPL 2.0; Zotero's Word templates: GPL 3+. Thanks to
[Zotero](https://www.zotero.org) and [CSL](https://citationstyles.org).
