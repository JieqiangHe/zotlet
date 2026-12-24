<h1>
  <picture><source media="(prefers-color-scheme: dark)" srcset="logo/zotlet-lockup-dark.svg"><img src="logo/zotlet-lockup.svg" alt="zotlet" height="40"></picture>
</h1>

A tiny local reference manager, for when Zotero is more than you need: cite references while you write
in **Microsoft Word** or **WPS Office**, and export them when you are done. Runs on the Java already on
your computer; the library is plain JSON in `~/.zotlet/`; nothing is uploaded.

**Download: [latest release](https://github.com/JieqiangHe/zotlet/releases/latest)** · [GitHub](https://github.com/JieqiangHe/zotlet)

Import by DOI / PMID, dropped PDFs, CNKI / Wanfang / VIP exports or Zotero CSL JSON. Nature, Science,
Cell and PNAS are built in. Find GB/T 7714—2015 and thousands more under **Styles**.
Organize references by topic and export a zip with RIS, BibTeX, CSL JSON and optional PDFs.
Dropping a PDF or using **Add PDF…** stores a copy. Double-click to read it in **ocrp**.
Notes and translations save directly into stored PDFs. **Link external PDF…** leaves the
original untouched and saves notes separately in `~/.zotlet/ocrp-notes/`.

## Usage

On macOS (Apple Silicon), drag **Zotlet.app** from `zotlet-<version>-macos-arm64.dmg` into Applications
(self-contained). Or unzip the universal `zotlet-<version>.zip` and double-click `start-java.command`
(macOS) / `start-java.bat` (Windows), or run `./start-java.sh`; the page opens at http://127.0.0.1:23121/. Keep zotlet running: WPS gets a **zotlet** tab and Word the
**Zotero** tab automatically (restart the word processor once), with Add/Edit Citation, Add/Edit
Bibliography, Refresh, Document Preferences and Unlink Citations.

## License

MIT. Bundled CSL styles and locales CC BY-SA 3.0; citeproc-js CPAL / AGPL; Rhino MPL 2.0; Zotero's
Word templates GPL 3+; [ocrp](https://github.com/JieqiangHe/ocrp) GPL 3+; pdf.js Apache 2.0. Thanks to
[Zotero](https://www.zotero.org) and [CSL](https://citationstyles.org).
