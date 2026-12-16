#!/bin/sh
# One runbook step from a checkout to every artifact:
#   [--sync-ocrp]   copy ../ocrp/index.html into java/ocrp (when the sibling exists) and check its inline scripts
#   [--skip-tests]  skip npm test
#   [--no-jre]      build Zotlet.app without the bundled runtime (dev build, ~4 MB)
# Outputs: dist/zotlet-<version>.zip (universal, Java 11+), and when the tools are present:
#          dist/Zotlet-<version>-macos-arm64.dmg (macOS arm64 + swiftc)
#          dist/Zotlet-<version>-windows-x64.zip / -windows-arm64.zip (zig + python 3)
set -eu
cd "$(dirname "$0")/../../../.."
SYNC=0; TESTS=1; NO_JRE=""
for a in "$@"; do
  case "$a" in
    --sync-ocrp) SYNC=1 ;;
    --skip-tests) TESTS=0 ;;
    --no-jre) NO_JRE="--no-jre" ;;
    *) echo "usage: $0 [--sync-ocrp] [--skip-tests] [--no-jre]" >&2; exit 2 ;;
  esac
done
if [ "$SYNC" = 1 ] && [ -f ../ocrp/index.html ]; then sh scripts/sync-ocrp.sh; fi
sh scripts/build-java.sh
if [ "$TESTS" = 1 ]; then npm test; fi
ZOTLET_SKIP_BUILD=1 sh scripts/package-java.sh
if [ "$(uname -s)" = "Darwin" ] && [ "$(uname -m)" = "arm64" ] && command -v swiftc >/dev/null 2>&1 && swiftc -version >/dev/null 2>&1; then
  ZOTLET_SKIP_BUILD=1 sh scripts/package-mac-arm64.sh $NO_JRE
else
  echo "Skipping Zotlet.app: needs macOS arm64 and a working swiftc"
fi
if command -v zig >/dev/null 2>&1 || [ -x "$HOME/.local/share/mamba/envs/zig/bin/zig" ]; then
  ZOTLET_SKIP_BUILD=1 sh scripts/package-win.sh $NO_JRE
else
  echo "Skipping the Windows apps: zig is missing (micromamba create -n zig -c conda-forge zig)"
fi
VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
echo "Artifacts for $VERSION:"
ls -lh dist/zotlet-"$VERSION".zip 2>/dev/null || true
ls -lh dist/Zotlet-"$VERSION"-macos-arm64.dmg 2>/dev/null || true
ls -lh dist/Zotlet-"$VERSION"-windows-x64.zip 2>/dev/null || true
ls -lh dist/Zotlet-"$VERSION"-windows-arm64.zip 2>/dev/null || true
