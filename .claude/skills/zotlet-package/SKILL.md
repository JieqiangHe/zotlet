---
name: zotlet-package
description: Set up the tools, build, test, package and distribute zotlet — the stand-alone Java app (zotlet-X.Y.Z.zip) with the Word integration files and the WPS Office add-in — and publish a GitHub release. Use whenever the user asks to build, package, test, release, publish, ship or distribute zotlet, or to set up a machine or agent to do so — even without saying "package".
---

# Packaging and distributing zotlet

zotlet is a Java 11 app (`java/src/zotlet/`) with a static page (`public/`), Zotero's Word templates
(`java/word/`) and zotlet's own WPS Office add-in (`java/wps/`). It is distributed one way, built by
one script:

| What | File | Who uses it |
|---|---|---|
| Stand-alone app | `dist/zotlet-X.Y.Z.zip` (also: a plain copy of the repository) | anyone with Java 11+: double-click `start-java.command` (macOS) / `start-java.bat` (Windows) or run `start-java.sh` |

The zip holds `public/`, `styles/`, `locales/`, `word/`, `wps/`, `lib/zotlet.jar` + `lib/rhino-*.jar`,
`citeproc/`, the three launchers, `README.md`, `LICENSE`, `THIRD-PARTY.txt` and `VERSION`, under one
folder `zotlet-X.Y.Z/`. Nothing bundles a Java runtime. Node is only a test tool. There is no TBtools
plugin any more (removed in 1.0.0).

## 1. Set up the machine (once per machine or agent)

```bash
sh .claude/skills/zotlet-package/scripts/check-env.sh
```

It lists what is missing and how to get it. Needed: a **JDK 11+** (`javac`, `jar`; a JRE is not
enough), `curl`, `zip`, `unzip`. For the tests: **Node 18+**; Playwright with Chromium is optional
(browser tests skip themselves without it). Examples:

- macOS: `brew install openjdk node`, or a micromamba env (`micromamba create -n jdk openjdk nodejs`;
  the JDK is then in `envs/jdk/lib/jvm/bin` on macOS, `envs/jdk/bin` on Linux — put it first on `PATH`).
- Debian/Ubuntu: `sudo apt install openjdk-21-jdk zip unzip nodejs`.
- Cloud sandboxes usually have a JDK and Node already; Rhino and citeproc-js come from Maven Central
  and the npm registry, which package-registry network policies allow.

Playwright installed elsewhere (e.g. in a micromamba env) is found by the browser tests when its
`node_modules` is on `NODE_PATH`:
`NODE_PATH=~/micromamba/envs/playwright/lib/node_modules npm test`.

## 2. Build and test

```bash
sh scripts/build-java.sh      # java/build/lib/zotlet.jar + rhino jar + java/build/citeproc/ (SHA-256 pinned downloads)
npm test                      # everything below; about a minute
```

`npm test` runs, against the real jar:

- `test/app.test.js` — API, exports, PDFs, styles, and word-processor sessions over the HTTP citing
  protocol (a WPS session on a Word document, a document whose style is missing, the plain protocol),
  compared with `test/fixtures/golden.json` (recorded from the original implementation).
- `test/word.test.js` — Microsoft Word: the Mac template's HTTP call and the Windows window event through
  `test/fake-word.mjs`; the real Mac adapter/process route through `test/fake-osascript.mjs`; parsing,
  document/selection binding, fields/bookmarks and error recovery in `java/test/WordMacTest.java`;
  `zotlet word-install`. The stand-ins do not validate real Word or the native clipboard.
- `test/wps.test.js` — WPS Office: the CORS rules for the add-in, `/wps/`, `zotlet wps-install` /
  `office-install`, and the real add-in (`java/wps/wps.js`) in an in-memory WPS (`test/fakewps.js`)
  against the jar, including a WPS → Word → WPS round trip. Real WPS is not validated here.
- `test/ui.test.js` — the page in Chromium (skipped without Playwright).
- `test/unit.test.js` — `java/test/UnitTest.java` (picker request/answer, the WPS installer,
  document-data pieces) and syntax checks of the add-in.
- `test/popup.test.js` — Java's citation pop-up on Xvfb (skipped without Xvfb).
- `test/applescript.test.js` — handler/variable binding checks, plus the range-binding probe in the
  real AppleScript interpreter on macOS. The release workflow runs it on a Mac before publishing;
  it does not exercise actual Word or the clipboard.

All tests must pass before packaging for release. The Mac AppleScript (`java/word/word-mac.applescript`)
and COM (`java/word/word-win.ps1`) parts only run with Word: on a machine with PowerShell 7
(`dotnet tool install -g PowerShell`), the parse + C# compile check in "Word helpers" below still applies.

## 3. Package

```bash
sh scripts/package-java.sh
```

Outputs `dist/zotlet-X.Y.Z.zip` (the version comes from `package.json`; `ZOTLET_SKIP_BUILD=1` keeps the
jar the tests built). Check before committing:

```bash
unzip -Z1 dist/zotlet-X.Y.Z.zip | grep -E '^zotlet-[^/]+/(word|wps|lib)/' | head   # the Word files, the WPS add-in, the jars
unzip -Z1 dist/zotlet-X.Y.Z.zip | grep -E 'start-java\.(command|bat|sh)$'          # the three launchers
```

Never commit `dist/` or `java/build/`.

## 4. Try it by hand (the parts tests cannot reach)

On a Mac or Windows machine with Word and/or WPS Office:

1. Word: zotlet installs Zotero's template at start (log line `Word: installed the Zotero tab…`; on macOS 15
   Finder may open the template and Word's startup folder to drag it once). Restart Word, then use the
   Zotero tab. macOS asks once to allow controlling Microsoft Word. Problems: `~/.zotlet/word.log`.
2. WPS: zotlet installs its add-in at start (log line `WPS: installed the zotlet tab…`; `zotlet wps-install`
   by hand). Restart WPS; the **zotlet** tab has Add/Edit Citation, Add/Edit Bibliography, Refresh,
   Document Preferences, Unlink Citations. The add-in is loaded from `http://127.0.0.1:23121/wps/`, so
   zotlet must be running. Check: the tab appears, the first citation opens the pop-up, the bibliography
   has its tab stop and hanging indent, and a document written in Word refreshes in WPS (and back).
   If WPS does not show the tab, look at `jsaddons/publish.xml` in WPS's folder (see CLAUDE.md › WPS Office).
3. Export downloads with a Save dialog; *Styles › Add .csl file* opens a file dialog.
4. Stand-alone: unzip `zotlet-X.Y.Z.zip`, double-click `start-java.command` (macOS) or
   `start-java.bat` (Windows), or run `./start-java.sh`.

## 5. Release

Versions: **new features → minor** (`1.0.0` → `1.1.0`); **bug fixes and small UX tweaks (optimisation)
→ patch** (`1.0.0` → `1.0.1`). The version is in `package.json` (+ lock file). An already published
release is finished: never move its tag, replace its asset or add changes to it — cut the next version
and publish that (the user, 2026-12-16).

```bash
new=X.Y.Z
sed -i "s/\"version\": \"[0-9.]*\"/\"version\": \"$new\"/" package.json   # macOS: sed -i ''
sed -i "s/\"version\": \"[0-9.]*\"/\"version\": \"$new\"/g" package-lock.json
```

Write the `## X.Y.Z — YYYY-MM-DD` section of `CHANGELOG.md` (it becomes the release notes; user terms,
claims matching the app). Run `npm test`, commit (no AI attribution), push `main`.

Then publish with the **release** GitHub Actions workflow (`.github/workflows/release.yml`): it checks out
`main`, runs the AppleScript test on a Mac, `npm test` with Java 17 on Ubuntu, runs `package-java.sh`,
and creates the GitHub release `vX.Y.Z` with `zotlet-X.Y.Z.zip`, notes from the CHANGELOG section. Start
it by pushing the tag, or by hand (it creates the tag):

```bash
git tag vX.Y.Z && git push origin vX.Y.Z                    # or:
gh workflow run release.yml --ref main                       # or the GitHub MCP tool actions_run_trigger (run_workflow)
gh release view vX.Y.Z                                       # assets: the zip
```

Some cloud sandboxes cannot push tags (the git proxy refuses): use the workflow by hand. Rerunning the
workflow for an existing version only updates the notes.

## Word helpers

- `java/word/mac/Zotero.dotm`, `mac/Zotero.scpt`, `win/Zotero.dotm` are Zotero's templates, unchanged
  (GPL 3+, see `java/word/NOTICE.md`). To update them, copy from zotero/zotero-word-for-mac-integration
  and …-for-windows-integration (`install/`) and record the commits in NOTICE.md.
- `WordMac.java` + `word-mac.applescript` (plain osascript AppleScript; no JXA) and `word-win.ps1`
  (Windows PowerShell 5.1 + C# via Add-Type, COM) are zotlet's. Check the PowerShell one where PowerShell 7 is available:

```bash
pwsh -NoProfile -Command '$t=$null;$e=$null;$a=[System.Management.Automation.Language.Parser]::ParseFile("java/word/word-win.ps1",[ref]$t,[ref]$e);$e;
  Add-Type -TypeDefinition ($a.FindAll({$args[0] -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $args[0].StringConstantType -eq "SingleQuotedHereString"},$true)|Select-Object -First 1).Value; "ok"'
```

## Troubleshooting

- `javac not found`: a JRE is installed, not a JDK. Install a JDK.
- `Checksum mismatch` in build-java.sh: a proxy changed the download; retry, or fetch the jar/tgz by hand
  and compare with the SHA-256 in the script. Never change a checksum without checking the file.
- The browser tests are skipped (`Playwright is not installed`): `npm i -g playwright && npx playwright install chromium`,
  or point `NODE_PATH` at an existing Playwright (`node_modules` folder) as shown in step 1.
- The WPS tab does not appear: is zotlet running (the add-in is loaded from its port)? Does WPS's
  `jsaddons/publish.xml` contain the `name="zotlet"` entry (see CLAUDE.md › WPS Office for the folder)?
  Restart WPS after the install.
