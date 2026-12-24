#!/bin/sh
# Build Zotlet.app for Apple Silicon (arm64) and dist/zotlet-<version>-macos-arm64.dmg:
#   macos/ZotletApp.swift   the native shell (WKWebView windows around zotlet's own server)
#   jlink                   a minimal Java runtime (java.base + java.desktop + jdk.crypto.ec) from the JDK on PATH
#   java/build              zotlet.jar, Rhino, citeproc, pdf.js (scripts/build-java.sh)
# The app is self-contained: no Java on the machine needed. The universal zip (package-java.sh) stays Java-free.
#   --no-jre   skip the runtime (a quick local build: the app then needs `java` on PATH, like start-java.sh)
# Usage: sh scripts/package-mac-arm64.sh [--no-jre]
set -eu
cd "$(dirname "$0")/.."
NO_JRE=0; [ "${1:-}" = "--no-jre" ] && NO_JRE=1

VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
BUILD=java/build
APP="$BUILD/Zotlet.app"
NAME="zotlet-$VERSION-macos-arm64"
DMG="dist/$NAME.dmg"
[ -f "$BUILD/lib/zotlet.jar" ] || sh scripts/build-java.sh

# ---------- a working swiftc (a stale /usr/bin stub must be caught, not silently used) ----------
SWIFTC=""
for c in "$(command -v swiftc 2>/dev/null)" /Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc /Library/Developer/CommandLineTools/usr/bin/swiftc; do
  [ -n "$c" ] && [ -x "$c" ] || continue
  if "$c" -version >/dev/null 2>&1; then SWIFTC="$c"; break; fi
done
[ -n "$SWIFTC" ] || { echo "swiftc not found or not working: install Xcode or the Command Line Tools (xcode-select --install)" >&2; exit 1; }
echo "swiftc: $SWIFTC ($("$SWIFTC" -version 2>&1 | head -1))"
echo "host: $(uname -s) $(uname -m), $(sw_vers -productVersion 2>/dev/null || echo '?')"  # GitHub: macos-15 = Apple Silicon; macos-15-intel would stop here
uname -m | grep -qx arm64 || { echo "this script builds an arm64 app: run it on an Apple Silicon Mac (GitHub: runs-on macos-15, not macos-15-intel)" >&2; exit 1; }

# ---------- the runtime ----------
if [ "$NO_JRE" = 0 ]; then
  command -v jlink >/dev/null 2>&1 || { echo "jlink not found: a JDK 17+ is needed (javac alone is not enough); or pass --no-jre" >&2; exit 1; }
  JAVA_BIN="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p' | head -1)/bin/java"
  [ -x "$JAVA_BIN" ] || JAVA_BIN="$(command -v java)"
  file "$JAVA_BIN" | grep -qi arm64 || { echo "the JDK on PATH is not arm64: $JAVA_BIN" >&2; exit 1; }
fi

# ---------- the icon: logo/zotlet.svg on a warm squircle, every size macOS asks for ----------
RSVG="$(command -v rsvg-convert 2>/dev/null || true)"
[ -z "$RSVG" ] && [ -x "$HOME/.local/share/mamba/envs/ffmpeg_9.0.2/bin/rsvg-convert" ] && RSVG="$HOME/.local/share/mamba/envs/ffmpeg_9.0.2/bin/rsvg-convert"
[ -n "$RSVG" ] || { echo "rsvg-convert not found: micromamba install -n tools -c conda-forge librsvg" >&2; exit 1; }
ICONSET="$BUILD/Zotlet.iconset"
rm -rf "$ICONSET" "$BUILD/Zotlet.icns"; mkdir -p "$ICONSET"
MARK="$(sed -n 's/.*<path fill="#1f2328" d="\([^"]*\)".*/\1/p' logo/zotlet.svg)"
cat > "$BUILD/icon.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<rect width="1024" height="1024" rx="230" ry="230" fill="#faf9f5"/>
<g transform="translate(194.6,194.6) scale(9.92)"><path fill="#1f2328" d="$MARK"/></g>
</svg>
EOF
for base in 16 32 128 256 512; do
  "$RSVG" -w "$base" -h "$base" "$BUILD/icon.svg" -o "$ICONSET/icon_${base}x${base}.png"
  "$RSVG" -w "$((base * 2))" -h "$((base * 2))" "$BUILD/icon.svg" -o "$ICONSET/icon_${base}x${base}@2x.png"
done
iconutil -c icns "$ICONSET" -o "$BUILD/Zotlet.icns"

# ---------- the bundle ----------
rm -rf "$APP" "$DMG"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Library/LaunchServices"
"$SWIFTC" -target arm64-apple-macos13.0 -O -framework Cocoa -framework WebKit -o "$APP/Contents/MacOS/Zotlet" macos/ZotletApp.swift
cp "$BUILD/Zotlet.icns" "$APP/Contents/Resources/Zotlet.icns"
cp macos/Info.plist "$APP/Contents/Info.plist"
sed -i '' "s/__VERSION__/$VERSION/g" "$APP/Contents/Info.plist"

# the app payload: the same folder the universal zip holds (public, styles, locales, word, wps, ocrp, pdfjs, lib, citeproc)
STAGE="$BUILD/zotlet-$VERSION"
ZOTLET_SKIP_BUILD=1 sh scripts/package-java.sh >/dev/null
rm -rf "$STAGE" && mkdir -p "$STAGE" && (cd "$BUILD" && unzip -q "../../dist/zotlet-$VERSION.zip")
mkdir -p "$APP/Contents/Resources/app"
cp -R "$STAGE"/. "$APP/Contents/Resources/app/"
rm -f "$APP/Contents/Resources/app/start-java."*  # the launchers are for the zip

if [ "$NO_JRE" = 0 ]; then
  JH="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p' | head -1)"
  [ -d "$JH/jmods" ] || { echo "no jmods in $JH: a full JDK is needed for jlink" >&2; exit 1; }
  COMPRESS="zip-6"  # JDK 21+; JDK 17 spells the same level "2"
  jlink --compress "$COMPRESS" --module-path "$JH/jmods" --add-modules java.base --output "$BUILD/jlink-probe" >/dev/null 2>&1 || COMPRESS=2
  rm -rf "$BUILD/jlink-probe"
  jlink --module-path "$JH/jmods" --add-modules java.base,java.desktop,jdk.crypto.ec --strip-debug --no-man-pages --no-header-files --compress "$COMPRESS" --output "$APP/Contents/Resources/jre"
  "$APP/Contents/Resources/jre/bin/java" --list-modules | grep -q '^jdk.crypto.ec@' || {
    echo "The bundled runtime is missing jdk.crypto.ec (required for HTTPS)" >&2; exit 1
  }
  echo "runtime: $(du -sh "$APP/Contents/Resources/jre" | cut -f1) ($COMPRESS)"
fi

chmod -R u+w "$APP"  # jlink leaves its legal/ files read-only
xattr -cr "$APP"
codesign --force --deep --sign - "$APP" >/dev/null
codesign --verify --deep --strict "$APP" && echo "codesign: ok (ad-hoc)"
echo "Zotlet.app: $(du -sh "$APP" | cut -f1)"

# ---------- the disk image ----------
mkdir -p dist
STAGING="$BUILD/dmg"
rm -rf "$STAGING"; mkdir -p "$STAGING"
cp -R "$APP" "$STAGING/Zotlet.app"
ln -s /Applications "$STAGING/Applications"
rm -f "$DMG"
hdiutil create -quiet -volname "zotlet $VERSION" -srcfolder "$STAGING" -ov -format UDZO "$DMG"
rm -rf "$STAGING" "$STAGE"
echo "Built $DMG ($(du -h "$DMG" | cut -f1))"
