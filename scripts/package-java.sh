#!/bin/sh
# Package zotlet (no Node needed; a Java 11+ runtime runs it):
#   dist/zotlet-<version>.zip   the app folder: double-click start-java.command (macOS) or
#                               start-java.bat (Windows), or run start-java.sh (Linux, macOS)
set -eu
cd "$(dirname "$0")/.."

VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
# (ZOTLET_SKIP_BUILD: the tests built it already.)
if [ -z "${ZOTLET_SKIP_BUILD:-}" ] || [ ! -f java/build/lib/zotlet.jar ]; then sh scripts/build-java.sh; fi

BUILD=java/build
NAME="zotlet-$VERSION"
STAGE="$BUILD/$NAME"
rm -rf "$STAGE" "dist/$NAME.zip"
mkdir -p "$STAGE/lib" "$STAGE/citeproc" "$STAGE/word" "$STAGE/wps" "$STAGE/ocrp" "$STAGE/pdfjs" dist

# The application folder: the page, the styles, citeproc-js, the Word templates, the WPS add-in and the PDF reader.
cp -R public styles locales "$STAGE/"
cp "$BUILD/lib/zotlet.jar" "$BUILD"/lib/rhino-*.jar "$STAGE/lib/"
cp -R java/word/. "$STAGE/word/"
cp -R java/wps/. "$STAGE/wps/"
cp -R java/ocrp/. "$STAGE/ocrp/"
cp "$BUILD"/pdfjs/pdf.min.js "$BUILD"/pdfjs/pdf.worker.min.js "$STAGE/pdfjs/"
cp "$BUILD/citeproc/citeproc_commonjs.js" "$BUILD/citeproc/LICENSE" "$STAGE/citeproc/"
cp start-java.sh start-java.command start-java.bat README.md LICENSE "$STAGE/"
printf '%s\n' "$VERSION" > "$STAGE/VERSION"
chmod +x "$STAGE/start-java.sh" "$STAGE/start-java.command"
find "$STAGE" -name '.DS_Store' -delete
cat > "$STAGE/THIRD-PARTY.txt" <<'EOF'
citeproc/   citeproc-js by Frank Bennett, CPAL 1.0 / AGPL 3.0 (citeproc/LICENSE)
lib/rhino-*.jar   Rhino JavaScript engine, Mozilla Public License 2.0 (https://github.com/mozilla/rhino)
styles/, locales/   Citation Style Language styles and locale, CC BY-SA 3.0
                    nature, science, cell from github.com/citation-style-language/styles;
                    gb-t-7714-2015-{numeric,author-date}-bilingual from github.com/zotero-chinese/styles (unchanged)
word/mac/, word/win/   Zotero's Word templates (Zotero.dotm, Zotero.scpt) from zotero.org, GNU GPL 3 or later:
                    github.com/zotero/zotero-word-for-mac-integration, github.com/zotero/zotero-word-for-windows-integration
wps/   zotlet's own add-in for WPS Office (MIT, like zotlet itself); it speaks Zotero's citation protocol
ocrp/   ocrp, a single-file PDF reader by Jieqiang He, GNU GPL 3 or later (https://github.com/JieqiangHe/ocrp)
pdfjs/   pdf.js 3.11.174 by Mozilla, Apache License 2.0 (https://github.com/mozilla/pdf.js)
EOF

(cd "$BUILD" && zip -qrX -D "../../dist/$NAME.zip" "$NAME")
echo "Built dist/$NAME.zip ($(du -h "dist/$NAME.zip" | cut -f1))"
