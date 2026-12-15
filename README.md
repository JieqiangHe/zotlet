# zotlet

A tiny local reference manager, for when Zotero is more than you need: collect the references for a
paper, cite them while you write in **Microsoft Word** or **WPS Office 文字**, and export them when
you are done. It runs on the Java already on your computer and opens in your browser. Your library is
plain JSON in `~/.zotlet/`; nothing is uploaded.

**Download: [latest release](https://github.com/JieqiangHe/zotlet/releases/latest)** · [GitHub](https://github.com/JieqiangHe/zotlet)

- Import by DOI / PMID, dropping PDFs, CNKI / Wanfang / VIP exports, or Zotero CSL JSON
- Live citations in **Microsoft Word** (macOS, Windows) and **WPS Office** (macOS, Windows, Linux),
  without Zotero; both write the same Zotero fields, so a `.docx` moves between them unchanged
- Nature, Science, Cell and PNAS built in; the bilingual GB/T 7714—2015 styles and thousands more
  under **Styles**
- Topics, PDFs (copy or link), and one-click zip export (RIS, BibTeX, CSL JSON, optional PDFs)

## Download and start

Unzip `zotlet-<version>.zip`, then double-click `start-java.command` (macOS) or `start-java.bat`
(Windows), or run `./start-java.sh`. Needs **Java 11 or newer** (for example `brew install openjdk`,
or any JDK from Adoptium). Keep the terminal window open; the page opens at `http://127.0.0.1:23121/`.

The same jar has a command line:

```bash
java -jar lib/zotlet.jar web --open     # start (what the launchers do)
java -jar lib/zotlet.jar add 10.1038/…  # import a DOI or PMID
java -jar lib/zotlet.jar ls apple       # search the library
java -jar lib/zotlet.jar wps-install    # put the zotlet tab into WPS
java -jar lib/zotlet.jar word-install   # put the Zotero tab into Word
java -jar lib/zotlet.jar office-install # both
```

## Citing in Word and WPS

Quit Zotero, keep zotlet running, and use the **zotlet** tab (WPS) or the **Zotero** tab (Word).
**Add/Edit Citation** opens a pop-up: type to search, click references to choose them, then **Enter**
or **Insert**. The style is chosen with the first citation of a document, or later under **Document
Preferences**. **Add/Edit Bibliography**, **Refresh** and **Unlink Citations** are on the same tab.

Word gets Zotero's own tab (Zotero's template) from zotlet automatically; restart Word once, and on a
Mac allow zotlet to control Word when asked.

WPS gets a zotlet tab from zotlet's own add-in (five text buttons), installed automatically when
zotlet starts; restart WPS once. It talks to zotlet directly and is loaded from
`http://127.0.0.1:23121/wps/`, so zotlet has to be running while you cite.

Both write Zotero's fields and document data: a document started in Word continues in WPS and the
other way round, and Zotero itself opens it in Word. **Unlink Citations** is irreversible: the
citations become plain text. A citation is just the references you chose; one that already carries a
page locator, prefix or suffix (from Zotero or an older zotlet) keeps them when edited.

If Word says it "could not communicate with Zotero" and asks you to "ensure Zotero is open", that
means start zotlet and leave it running — you do not need Zotero itself. If something does not work,
the terminal window and `~/.zotlet/word.log` say why; `--no-office` (or `ZOTLET_NO_OFFICE=1`) starts
zotlet without the citation service.

## Topics

The sidebar is a tree of research topics. **New** adds a topic, or a sub-topic of the one that is
open; **Rename** and **Delete** are at the bottom. Drag a topic onto another to nest it, onto the top
or bottom edge of a row to reorder it, or onto *All references* to make it top-level again.

Opening a topic shows its references and those of every topic under it. Search, Export and Import
follow the open topic. A reference can sit in several topics: its row shows those names as chips
right after the title. Drag a reference onto a topic, or use **Add to topic** in the selection bar or
the row menu; **Remove from topic** drops only that membership.

Deleting a topic asks whether to also delete references that would otherwise belong to no topic.
References that also belong elsewhere are kept. An older library with a flat project list opens as
top-level topics; nothing is thrown away.

## PDFs

Drop a PDF on the library to import its DOI. zotlet then asks whether to **store a copy** under
`~/.zotlet/files/` or **link** to the original file — the question is asked every time. A linked file
is never copied or deleted.

A reference can have several PDFs; the first one added is the primary. Right-click the row and open
**PDFs** to choose another, remove one, or add one. Double-click a row that has a PDF to open it;
without a PDF, double-click still edits. If a file has moved, zotlet says so and lets you pick it
again. Deleting a reference that has stored copies asks whether to delete those copies too.

Export can put the stored copies in the zip and a linked file when it can still be read; `README.txt`
in the zip lists each PDF that was included or missing. The citation pop-up never opens PDFs.

## Styles

**Styles** lists the built-in styles (Nature, Science, Cell, PNAS), the styles you installed and
"Get more styles…": search Zotero's style repository by name or journal, install dependent journal
styles together with their parent style, add a `.csl` file, or remove a style you added. Built-in
styles cannot be removed. The bilingual GB/T 7714—2015 styles (顺序编码 / 著者-出版年) are installed
under **Styles**, not bundled. A document whose style is not installed is never silently switched:
zotlet offers to download it, or you choose one in Document Preferences.

## Export

**Export** downloads the references on screen (or the selection) as one zip: `<name>.ris` (Zotero,
EndNote, Mendeley, most reference managers), `<name>.bib` (BibTeX), `<name>.json` (CSL JSON, which
zotlet itself can import by dropping it on the list) and `README.txt`. Turn on the PDF option to
include stored copies and reachable linked files.

## Data and license

`~/.zotlet/` holds everything as plain files: `library.json` (the references, CSL JSON),
`web-state.json` (topics and when each reference was added), `attachments.json` and `files/` (PDF
copies), `styles/` (styles you installed), `style-index.json` (cached style repository) and
`word.log`. `ZOTLET_HOME` points zotlet at another home folder (`$ZOTLET_HOME/.zotlet`).

MIT (see [`LICENSE`](LICENSE)). Bundled CSL styles and locales are CC BY-SA 3.0 (Nature, Science,
Cell, PNAS); citeproc-js is CPAL / AGPL; Rhino is MPL 2.0; Zotero's Word templates are GPL 3+.

## Acknowledgements

Thanks to [Zotero](https://www.zotero.org) and [CSL](https://citationstyles.org). Development notes
and release steps: [CLAUDE.md](CLAUDE.md),
[`.claude/skills/zotlet-package`](.claude/skills/zotlet-package/SKILL.md).
