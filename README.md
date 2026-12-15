# zotlet

A tiny local reference manager, for when Zotero is more than you need: collect the references for a paper,
cite them while you write, export them when you are done. It runs on the Java already on your computer and
opens in your browser. Your library is plain JSON in `~/.zotlet/`; nothing is uploaded.

- Import by DOI or PMID, by dropping PDFs, from CNKI / Wanfang / VIP exports, or from Zotero (CSL JSON)
- Live citations in **Microsoft Word** (macOS, Windows) and **WPS Office 文字** (macOS, Windows, Linux),
  without Zotero installed; the documents stay Zotero documents and read the same in Word and WPS
- Nature, Science, Cell and PNAS built in; thousands more under **Styles** (the GB/T 7714—2015 styles are
  no longer bundled; install them under **Styles** or from a `.csl` file)
- Export the references on screen (or the selection) as RIS, BibTeX and CSL JSON, with an option to include PDFs
- Topics: a nestable research-topic tree (子仓库). A reference can sit in several topics
- PDFs: store a copy or link the original file, and open the primary PDF from the library list

**Download: [latest release](https://github.com/JieqiangHe/zotlet/releases/latest)**: unzip
`zotlet-<version>.zip` and double-click `start-java.command` (macOS) or `start-java.bat` (Windows), or run
`./start-java.sh`. Needs Java 11+ (e.g. `brew install openjdk`). Keep the terminal window open while you work.

## Topics

The list on the left is a tree of research topics. **New** adds a topic, or a sub-topic of the one
that is open. Drag a topic onto another to nest it, onto the top or bottom edge of a row to reorder
it, or onto All references to make it top-level again. A short notice confirms the move. Rename and Delete are the buttons at the
bottom of the list; a right-click on a topic offers the same, plus a new sub-topic.

Opening a topic shows its references and those of every topic under it. The number beside the name
counts all of them. Search and Export use that same set. Importing while a topic is open files the
new references into that topic.

A reference can belong to more than one topic. The library row shows those names as chips after the title, on the same line. Drag references onto a
topic, or use **Add to topic** in the selection bar or the row menu. **Remove from topic** drops
only that one membership; the reference stays in the library and in any other topic.

Deleting a topic asks whether to also delete references that would otherwise belong to no topic
(including ones that were only in a sub-topic). References that also belong elsewhere are kept.
Leaving them in the library removes only the grouping.

An older library, with a flat project list, opens as top-level topics. Nothing is thrown away.

## PDFs

Drop a PDF on the library to import its DOI, as before. zotlet then asks whether to **store a copy**
under `~/.zotlet/files/` or **link** to the original file. The question is asked every time; nothing
is remembered. Linking uses a system file chooser, which zotlet brings to the front, because the browser does not provide the real
path — including when the PDF was dropped on the page first. A linked file is never copied or deleted.

A reference can have several PDFs. The first one added is the primary; right-click the row and open **PDFs** to choose
another, remove one, or add one. Double-click a row that has a PDF to open it in the system viewer.
If the file has moved, zotlet says so and lets you pick it again. **Edit** (toolbar, row menu, or
Enter) changes the reference. Drop a PDF onto a row, or use **Add PDF**, to attach another file.
Deleting a reference that has stored copies asks whether to delete those copies too.
Export can put the stored copies in the zip, and a linked file when it can still be read. README.txt in the zip lists each PDF that was included or missing. The PDF option is off unless you turn it on.

The citation pop-up in Word and WPS is unchanged: it inserts citations and does
not open PDFs. This needs a desktop session. A headless run can still import DOIs, but it cannot
show the file chooser or launch a PDF reader.

## Citing

Quit Zotero, keep zotlet running, and use the **zotlet** tab / Zotero toolbar in your word processor. **Add/Edit Citation**
opens a small pop-up: type to search, click references to choose them, then **Enter** or **Insert**. The
citation style is chosen with the first citation in a document, or later under **Document Preferences** — the
pop-up does not offer a style menu when you edit an existing citation (same idea as Zotero).

**Microsoft Word** gets Zotero's own tab (the Zotero template) from zotlet automatically; restart Word once, and on a Mac
allow zotlet to control Word when asked.

**WPS Office** gets a **zotlet** tab (five text buttons) from zotlet's own add-in, installed automatically when zotlet starts (or by hand:
`java -jar lib/zotlet.jar wps-install`). Restart WPS once. The add-in talks to zotlet directly, without Zotero and
without a proxy; if WPS says it cannot reach zotlet, start zotlet and keep it running. WPS loads the add-in from
`http://127.0.0.1:23121/wps/`, so zotlet has to be running while you cite.

Both write the same Zotero fields and document data, so a document started in Word continues in WPS and the other way
round, and Zotero itself opens it in Word. **Unlink Citations** is irreversible: the citations become plain text and
can no longer be refreshed or edited.

If zotlet is not running, the Zotero template in Word reports that it “could not communicate
with Zotero” and asks you to “ensure Zotero is open”. That message means start zotlet and leave it running; you do
not need Zotero itself.

If something does not work, `~/.zotlet/word.log` and the terminal window say why; please send them with a report.

## License

MIT. Bundled CSL styles and locales: CC BY-SA 3.0; citeproc-js: CPAL / AGPL; Rhino: MPL 2.0; Zotero's Word
templates: GPL 3+. zotlet is independent of, and grateful to, [Zotero](https://www.zotero.org) and
[CSL](https://citationstyles.org).
Development and releases: [CLAUDE.md](CLAUDE.md), [`.claude/skills/zotlet-package`](.claude/skills/zotlet-package/SKILL.md).