# zotlet

A small, personal reference manager for when Zotero is more than you need: collect the references
for a paper, cite them while you write in **Microsoft Word** or **WPS Office 文字**, and export them
when you are done. It runs on the Java already on your computer and opens in your browser. Your
library is plain JSON in `~/.zotlet/`; nothing is uploaded anywhere.

- **Import** by DOI or PMID, by dropping PDFs, from CNKI / Wanfang / VIP exports (EndNote, RefWorks,
  NoteExpress, RIS, BibTeX, GB/T 7714 text), or from Zotero (CSL JSON, or a zip from zotlet).
- **Live citations** in Microsoft Word (macOS, Windows) and WPS Office (macOS, Windows, Linux),
  without Zotero installed. Both write Zotero's own fields and document data, so a `.docx` goes
  Word → WPS → Word unchanged and Zotero itself can open and refresh it.
- **Citation pop-up**: type to search, click references to choose them, Enter or Insert. A style menu
  appears with the first citation of a document; later the style is changed under **Document
  Preferences**.
- **Styles**: Nature, Science, Cell and PNAS built in; thousands more (including the bilingual
  GB/T 7714—2015 styles for Chinese literature) under **Styles**, or add your own `.csl` file.
- **Topics**: a nestable research-topic tree (子仓库); a reference can sit in several topics.
- **PDFs**: store a copy or link the original file, and open the primary PDF from the library list.
- **Export**: the references on screen (or the selection) as one zip with RIS, BibTeX, CSL JSON and
  README; PDFs can be included.

## Download and start

Download the [latest release](https://github.com/JieqiangHe/zotlet/releases/latest)
(`zotlet-<version>.zip`) and unzip it. Then:

- **macOS**: double-click `start-java.command`.
- **Windows**: double-click `start-java.bat`.
- **Linux / a terminal**: run `./start-java.sh`.

Needs **Java 11 or newer** (for example `brew install openjdk`, or any JDK from Adoptium). Keep the
terminal window open while you work; zotlet's page opens in your browser at
`http://127.0.0.1:23121/`.

The same jar has a small command line:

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
The buttons are **Add/Edit Citation**, **Add/Edit Bibliography**, **Refresh**, **Document
Preferences** and **Unlink Citations**.

**Microsoft Word** gets Zotero's own tab (Zotero's template) from zotlet automatically. Restart Word
once; on a Mac allow zotlet to control Word when asked. If Word says it "could not communicate with
Zotero" and asks you to "ensure Zotero is open", that means start zotlet and leave it running — you
do not need Zotero itself.

**WPS Office** gets a zotlet tab from zotlet's own add-in, installed automatically when zotlet starts
(or by hand: `java -jar lib/zotlet.jar wps-install`). Restart WPS once. The add-in talks to zotlet
directly (no Zotero, no proxy) and is loaded from `http://127.0.0.1:23121/wps/`, so zotlet has to be
running while you cite. Its buttons are text-only; the tab is called `zotlet`.

The citation pop-up shows the references you chose on one line, with **Insert** at the right end.
A citation is just the references you chose. If an existing citation already carries a page locator,
prefix or suffix (from Zotero or an older zotlet), it keeps them when edited and Refresh renders
them as before.

**Unlink Citations** is irreversible: the citations become plain text and can no longer be refreshed
or edited. If something does not work, the terminal window and `~/.zotlet/word.log` say why;
`--no-office` (or `ZOTLET_NO_OFFICE=1`) starts zotlet without the citation service.

## Topics

The sidebar is a tree of research topics. **New** adds a topic, or a sub-topic of the one that is
open; **Rename** and **Delete** are the buttons at the bottom. Drag a topic onto another to nest it,
onto the top or bottom edge of a row to reorder it, or onto *All references* to make it top-level
again.

Opening a topic shows its references and those of every topic under it; the number beside the name
counts all of them. Search, Export and Import follow the open topic. A reference can belong to more
than one topic: its row shows those names as chips right after the title, on the same line. Drag a
reference onto a topic, or use **Add to topic** in the selection bar or the row menu; **Remove from
topic** drops only that membership.

Deleting a topic asks whether to also delete references that would otherwise belong to no topic.
References that also belong elsewhere are kept; leaving them in the library removes only the
grouping. An older library with a flat project list opens as top-level topics; nothing is thrown
away.

## PDFs

Drop a PDF on the library to import its DOI. zotlet then asks whether to **store a copy** under
`~/.zotlet/files/` or **link** to the original file — the question is asked every time. Linking uses
a system file chooser that zotlet brings to the front. A linked file is never copied or deleted.

A reference can have several PDFs; the first one added is the primary. Right-click the row and open
**PDFs** to choose another, remove one, or add one. Double-click a row that has a PDF to open it in
the system viewer; without a PDF, double-click still edits. If a file has moved, zotlet says so and
lets you pick it again. Deleting a reference that has stored copies asks whether to delete those
copies too.

Export can put the stored copies in the zip and a linked file when it can still be read; `README.txt`
in the zip lists each PDF that was included or missing. The PDF option is off unless you turn it on.
The citation pop-up never opens PDFs. A headless run can still import DOIs, but it cannot show the
file chooser or launch a PDF reader.

## Styles

**Styles** lists the built-in styles (Nature, Science, Cell, PNAS), the styles you installed and
"Get more styles…": search Zotero's style repository by name or journal, install dependent journal
styles together with their parent style, add a `.csl` file, or remove a style you added. Built-in
styles cannot be removed or replaced. The bilingual GB/T 7714—2015 styles for Chinese literature
(顺序编码 / 著者-出版年) are no longer bundled: install them under **Styles** (or add their `.csl`
file). Documents that already use a style which is not installed are never silently switched: zotlet
offers to download it, or you choose one in Document Preferences.

## Export

**Export** downloads the references currently on screen (or the selection) as one zip:
`<name>.ris` (Zotero, EndNote, Mendeley, most reference managers), `<name>.bib` (BibTeX),
`<name>.json` (CSL JSON, which zotlet itself can import by dropping it on the list or from the New
dialog) and `README.txt`. Turn on the PDF option to include stored copies and reachable linked
files. The export's scope is shown in the button's tooltip and the toast.

## Where your data lives

`~/.zotlet/` holds everything, as plain files: `library.json` (the references, CSL JSON),
`web-state.json` (topics and when each reference was added), `attachments.json` and `files/` (PDF
copies), `styles/` (styles you installed), `style-index.json` (cached style repository) and
`word.log`. To keep several libraries apart, point `ZOTLET_HOME` at another folder (zotlet then
uses `$ZOTLET_HOME/.zotlet`).

## License

MIT. Bundled CSL styles and locales: CC BY-SA 3.0 (Nature, Science, Cell, PNAS from the official CSL
repository); citeproc-js: CPAL / AGPL; Rhino: MPL 2.0; Zotero's Word templates: GPL 3+. zotlet is
independent of, and grateful to, [Zotero](https://www.zotero.org) and [CSL](https://citationstyles.org).
Development notes and release steps: [CLAUDE.md](CLAUDE.md),
[`.claude/skills/zotlet-package`](.claude/skills/zotlet-package/SKILL.md).
