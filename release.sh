#!/bin/sh
# Cut a zotlet release from this machine: build + test everything, tag, publish. One command, no CI.
#   ./release.sh 1.4.6
# Before: the "## <version>" section is in CHANGELOG.md and package.json / package-lock.json carry the version.
set -eu
cd "$(dirname "$0")"

VERSION="${1:-}"
case "$VERSION" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) echo "usage: ./release.sh X.Y.Z   (package.json must already carry that version)" >&2; exit 2 ;;
esac
[ -z "$(git status --porcelain)" ] || { echo "working tree is not clean: commit first" >&2; exit 1; }
[ "$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -1)" = "$VERSION" ] || { echo "package.json does not say $VERSION" >&2; exit 1; }
grep -q "^## $VERSION " CHANGELOG.md || { echo "CHANGELOG.md has no '## $VERSION' section" >&2; exit 1; }
if git ls-remote --exit-code --tags origin "refs/tags/v$VERSION" >/dev/null 2>&1; then echo "tag v$VERSION already exists (a published release is never replaced: cut the next version)" >&2; exit 1; fi

sh .claude/skills/zotlet-package/scripts/build-all.sh

for f in "dist/zotlet-$VERSION.zip" "dist/zotlet-$VERSION-macos-arm64.dmg" "dist/zotlet-$VERSION-windows-x64.zip" "dist/zotlet-$VERSION-windows-arm64.zip"; do
  [ -s "$f" ] || { echo "missing artifact: $f" >&2; exit 1; }
done

awk -v v="$VERSION" '/^## /{on = ($2 == v); next} on' CHANGELOG.md > "/tmp/zotlet-$VERSION-notes.md"
git tag "v$VERSION"
git push origin "v$VERSION"
gh release create "v$VERSION" "dist/zotlet-$VERSION.zip" "dist/zotlet-$VERSION-macos-arm64.dmg" \
  "dist/zotlet-$VERSION-windows-x64.zip" "dist/zotlet-$VERSION-windows-arm64.zip" \
  --target main --title "zotlet $VERSION" --notes-file "/tmp/zotlet-$VERSION-notes.md"
gh release view "v$VERSION" --json url --jq .url
