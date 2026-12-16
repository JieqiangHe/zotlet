#!/bin/sh
# Check (and say how to get) what building, testing and packaging zotlet needs.
# Usage: sh .claude/skills/zotlet-package/scripts/check-env.sh
ok=0
say() { printf '%-12s %s\n' "$1" "$2"; }
need() { # name, command, hint
  if command -v "$2" >/dev/null 2>&1; then say "$1" "ok ($(command -v "$2"))"; else say "$1" "MISSING — $3"; ok=1; fi
}
need java java "a JDK 11+: macOS 'micromamba install -n openjdk -c conda-forge openjdk' (envs/openjdk/lib/jvm/bin) or 'brew install openjdk'; Linux 'apt install openjdk-21-jdk'"
need javac javac "comes with the JDK (a JRE alone cannot build)"
need jar jar "comes with the JDK"
need curl curl "used once to download Rhino, citeproc-js and pdf.js"
need zip zip "macOS has it; Linux 'apt install zip'"
need unzip unzip "macOS has it; Linux 'apt install unzip'"
need node node "Node 18+ runs the tests only (the app does not need it): nodejs.org, 'brew install node', 'micromamba install -n nodejs -c conda-forge nodejs'"
if command -v javac >/dev/null 2>&1; then
  v=$(javac -version 2>&1 | sed -n 's/^javac \([0-9]*\).*/\1/p' | head -1)
  if [ -n "$v" ] && [ "$v" -lt 11 ]; then say javac "TOO OLD (javac $v) — need 11 or newer"; ok=1; fi
fi
if command -v java >/dev/null 2>&1; then
  if ! java -version >/dev/null 2>&1; then say java "ONLY A STUB (java -version fails) — put a real JDK first on PATH, e.g. a micromamba env: micromamba create -n jdk -c conda-forge openjdk (macOS: envs/jdk/lib/jvm/bin)"; ok=1; fi
fi
if command -v node >/dev/null 2>&1; then
  if node -e "require('playwright')" >/dev/null 2>&1; then say playwright ok
  else say playwright "optional — browser tests are skipped (npm i -g playwright && npx playwright install chromium; or NODE_PATH=<a node_modules folder that has playwright>)"; fi
fi

# --- the bundled runtime for Zotlet.app (scripts/package-mac-arm64.sh) ---
if command -v jlink >/dev/null 2>&1; then
  jh=$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p' | head -1)
  arch=unknown
  if [ -n "$jh" ] && [ -x "$jh/bin/java" ]; then
    arch=$(file "$jh/bin/java" 2>/dev/null | grep -oE 'arm64|x86_64' | head -1); [ -n "$arch" ] || arch=unknown
  fi
  if [ "$arch" = "arm64" ]; then say jlink "ok ($(command -v jlink); JDK target arm64)"
  else say jlink "wrong architecture (target $arch, arm64 needed for Zotlet.app; pass --no-jre to package-mac-arm64.sh for a dev build)"; fi
  if [ -d "$jh/jmods" ]; then :; else say jmods "MISSING — a full JDK is needed for jlink ($jh/jmods)"; fi
else
  say jlink "optional for the zip; needed for Zotlet.app — a full JDK 17+ (macOS 'micromamba install -n openjdk -c conda-forge openjdk')"
fi

# --- macOS native packaging tools ---
if [ "$(uname -s)" = "Darwin" ]; then
  swiftc_ok=""
  for c in "$(command -v swiftc 2>/dev/null)" /Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc /Library/Developer/CommandLineTools/usr/bin/swiftc; do
    [ -n "$c" ] && [ -x "$c" ] || continue
    if "$c" -version >/dev/null 2>&1; then swiftc_ok="$c"; break; fi
  done
  if [ -n "$swiftc_ok" ]; then say swiftc "ok ($swiftc_ok)"
  else say swiftc "MISSING or broken — install Xcode or the Command Line Tools (xcode-select --install); the /usr/bin stub must actually run 'swiftc -version'"; ok=1; fi
  for t in codesign iconutil hdiutil; do need "$t" "$t" "part of macOS (Xcode Command Line Tools for codesign)"; done
  if command -v rsvg-convert >/dev/null 2>&1; then say rsvg "ok ($(command -v rsvg-convert))"
  elif [ -x "$HOME/.local/share/mamba/envs/ffmpeg_9.0.2/bin/rsvg-convert" ]; then say rsvg "ok ($HOME/.local/share/mamba/envs/ffmpeg_9.0.2/bin/rsvg-convert)"
  else say rsvg "MISSING — renders the app icon: micromamba install -n tools -c conda-forge librsvg"; ok=1; fi
else
  say swiftc "n/a (Zotlet.app is built on macOS only; the universal zip builds anywhere)"
fi

# --- Windows cross-packaging (scripts/package-win.sh runs on macOS arm64 and Linux x86_64) ---
ZIG="$(command -v zig 2>/dev/null || true)"
[ -z "$ZIG" ] && [ -x "$HOME/.local/bin/zig" ] && ZIG="$HOME/.local/bin/zig"
[ -z "$ZIG" ] && [ -x "$HOME/.local/share/mamba/envs/zig/bin/zig" ] && ZIG="$HOME/.local/share/mamba/envs/zig/bin/zig"
if [ -n "$ZIG" ]; then say zig "ok ($ZIG)"
else say zig "MISSING — cross-compiles Zotlet.exe (x64, arm64): micromamba create -n zig -c conda-forge zig"; ok=1; fi
if command -v python3 >/dev/null 2>&1 || command -v python >/dev/null 2>&1; then say python "ok ($(command -v python3 || command -v python)) — ICO packing and the PE check"
else say python "MISSING — python 3 packs Zotlet.ico and verifies the PE files"; ok=1; fi

# --- the ocrp sibling repository (single-file reader, vendored into java/ocrp) ---
OCRP_SRC="${OCRP_DIR:-../ocrp}/index.html"
if [ -f "$OCRP_SRC" ]; then
  say ocrp "ok ($OCRP_SRC)"
  if [ -f java/ocrp/index.html ]; then
    if cmp -s "$OCRP_SRC" java/ocrp/index.html; then say ocrp-sync "ok (byte-identical to java/ocrp/index.html)"
    else say ocrp-sync "DIFFERS from java/ocrp/index.html — run: sh scripts/sync-ocrp.sh"; ok=1; fi
  else say ocrp-sync "java/ocrp/index.html missing — run: sh scripts/sync-ocrp.sh"; ok=1; fi
else
  say ocrp "not next door ($OCRP_SRC) — set OCRP_DIR or clone ../ocrp; the vendored java/ocrp/index.html is still used"
  [ -f java/ocrp/index.html ] || { say ocrp-sync "java/ocrp/index.html MISSING — run: sh scripts/sync-ocrp.sh"; ok=1; }
fi
say WPS "optional — zotlet installs its WPS add-in when WPS's jsaddons folder exists (macOS, Windows, Linux); zotlet wps-install by hand"
exit $ok
