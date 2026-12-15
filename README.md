# zotlet

A tiny local reference manager, for when Zotero is more than you need: cite references while you write
in **Microsoft Word** or **WPS Office**, and export them when you are done. Runs on the Java already on
your computer; the library is plain JSON in `~/.zotlet/`; nothing is uploaded.

**Download: [latest release](https://github.com/JieqiangHe/zotlet/releases/latest)** · [GitHub](https://github.com/JieqiangHe/zotlet)

Import by DOI / PMID, dropped PDFs, CNKI / Wanfang / VIP exports or Zotero CSL JSON. Nature, Science,
Cell and PNAS built in; GB/T 7714—2015 and thousands more under **Styles**. Topics, PDFs (copy or
link), and zip export (RIS, BibTeX, CSL JSON, optional PDFs).

## Usage

1. **Start** — unzip `zotlet-<version>.zip`, double-click `start-java.command` (macOS) or
   `start-java.bat` (Windows), or run `./start-java.sh`. Needs Java 11+; the page opens at
   http://127.0.0.1:23121/. Keep it running.
2. **Add references** — **Add references** → paste DOIs / PMIDs, or drop a PDF, or import a CNKI /
   Wanfang / VIP export or Zotero CSL JSON. File them under **topics** in the sidebar.
3. **Cite** — restart WPS or Word once: WPS gets a **zotlet** tab, Word the **Zotero** tab. In your
   document: **Add/Edit Citation** → search, click the references, **Enter** → **Add/Edit
   Bibliography** → **Document Preferences** to change the style.
4. **Export** — **Export** downloads a zip of what is on screen (or the selected rows): RIS, BibTeX,
   CSL JSON, with PDFs if you want them.

## License

MIT. Bundled CSL styles and locales CC BY-SA 3.0; citeproc-js CPAL / AGPL; Rhino MPL 2.0; Zotero's
Word templates GPL 3+. Thanks to [Zotero](https://www.zotero.org) and [CSL](https://citationstyles.org).
