#!/bin/sh
# Build the native Windows shells (Zotlet.exe, WebView2) for x64 and arm64 and dist/Zotlet-<version>-windows-<arch>.zip:
#   windows/ZotletApp.cpp      the C++ shell (cross-compiled with zig; no MinGW runtime DLLs needed)
#   WebView2Loader.dll         from the pinned Microsoft.Web.WebView2 NuGet (loaded at run time, not linked)
#   jre/                       sliced from the pinned Temurin 21.0.12.1+1 Windows jmods with a matching host jlink
# The zip layout mirrors Zotlet.app: Zotlet\<exe, dll, jre\, app\>. The universal zip (package-java.sh) stays Java-free.
#   --no-jre           skip the runtime (the app then needs java.exe on PATH, like start-java.bat)
#   --arch all|x64|arm64  which Windows architectures to build (default: all)
# Downloads are cached under java/build/download and verified by SHA-256 (see scripts/build-java.sh for the style).
set -eu
cd "$(dirname "$0")/.."
NO_JRE=0; ARCHS="x64 arm64"
for a in "$@"; do
  case "$a" in
    --no-jre) NO_JRE=1 ;;
    --arch) : ;;
    --arch=*) ARCHS="${a#--arch=}" ;;
    x64|arm64) ARCHS="$a" ;;
    *) echo "usage: $0 [--no-jre] [--arch all|x64|arm64]" >&2; exit 2 ;;
  esac
done

VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' package.json | head -1)"
BUILD=java/build
DL="$PWD/$BUILD/download"  # absolute: some steps run from other working directories
mkdir -p "$DL" dist

sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
fetch() { # url file sha256
  if [ -f "$2" ] && [ "$(sha256 "$2")" = "$3" ]; then return 0; fi
  echo "Downloading $1"
  curl -fsSL --retry 3 -o "$2.part" "$1"
  if [ "$(sha256 "$2.part")" != "$3" ]; then rm -f "$2.part"; echo "Checksum mismatch for $1" >&2; exit 1; fi
  mv "$2.part" "$2"
}

# ---------- pinned inputs ----------
ZIG="$(command -v zig 2>/dev/null || true)"
[ -z "$ZIG" ] && [ -x "$HOME/.local/bin/zig" ] && ZIG="$HOME/.local/bin/zig"
[ -z "$ZIG" ] && [ -x "$HOME/.local/share/mamba/envs/zig/bin/zig" ] && ZIG="$HOME/.local/share/mamba/envs/zig/bin/zig"
[ -n "$ZIG" ] || { echo "zig not found: micromamba create -n zig -c conda-forge zig (or put zig on PATH)" >&2; exit 1; }
PYTHON="$(command -v python3 || command -v python)"
[ -n "$PYTHON" ] || { echo "python 3 is needed for the ICO packer and the PE check" >&2; exit 1; }

WEBVIEW2_VERSION=1.0.4402.50
WEBVIEW2_SHA256=ce932a5fc2e49a050839434eec3d31f8ff0b7cb8e2ffcc79cb541b256f4b1f2b
fetch "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$WEBVIEW2_VERSION/microsoft.web.webview2.$WEBVIEW2_VERSION.nupkg" \
      "$DL/webview2-$WEBVIEW2_VERSION.nupkg" "$WEBVIEW2_SHA256"

# Temurin 21.0.12.1+1, both Windows architectures (full jmods), and a host JDK of the same version for jlink:
# a cross jlink (host 25 slicing Windows 21 jmods) refuses the version mismatch, so the host JDK is pinned too.
TEMURIN_V=21.0.12.1
fetch "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip" \
      "$DL/OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip" "f9d6e191ab098c0d416e7d588a24420a8621cd2f4720dab2459b8b7b2d2d8b4e"
fetch "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_aarch64_windows_hotspot_21.0.12.1_1.zip" \
      "$DL/OpenJDK21U-jdk_aarch64_windows_hotspot_21.0.12.1_1.zip" "ccf2e51f527d542a70ba5794a600d3aac04b4e967950e227834c7566cb1bec7b"
if [ "$NO_JRE" = 0 ]; then
  HOST_JLINK_OK=0
  if command -v jlink >/dev/null 2>&1; then
    jv="$(jlink --version 2>/dev/null | head -1)"
    [ "$jv" = "$TEMURIN_V" ] && HOST_JLINK_OK=1 && HOST_JDK="$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p' | head -1)"
  fi
  if [ "$HOST_JLINK_OK" != 1 ]; then
    case "$(uname -s)/$(uname -m)" in
      Darwin/arm64) HOST_URL="https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.12.1_1.tar.gz"
                    HOST_SHA=3623232f33a9c3baadf304480b2535f9a3cba8a58d42ecbb438ba267315d9998; HOST_KIND=tgz ;;
      Linux/x86_64) HOST_URL="https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.12.1%2B1/OpenJDK21U-jdk_x64_linux_hotspot_21.0.12.1_1.tar.gz"
                    HOST_SHA=ce79869e1307ed8ee1e2baa86a412b1eb5b75d10a01006d788a6f968bcfaee94  # Adoptium's published digest
                    HOST_KIND=tgz ;;
      *) echo "no pinned host JDK for $(uname -s)/$(uname -m): install Temurin $TEMURIN_V (jlink $TEMURIN_V on PATH) or pass --no-jre" >&2; exit 1 ;;
    esac
    HOST_FILE="$DL/host-jdk-$(basename "$HOST_URL")"
    fetch "$HOST_URL" "$HOST_FILE" "$HOST_SHA"
    rm -rf "$BUILD/host-jdk"; mkdir -p "$BUILD/host-jdk"
    if [ "$HOST_KIND" = tgz ]; then
      # a macOS/Linux tarball: Contents/Home on macOS, one top folder elsewhere
      top="$(tar -tzf "$HOST_FILE" | head -1 | cut -d/ -f1)"
      tar -xzf "$HOST_FILE" -C "$BUILD/host-jdk"
      HOST_JDK="$BUILD/host-jdk/$top"
      [ -d "$HOST_JDK/Contents/Home" ] && HOST_JDK="$HOST_JDK/Contents/Home"
    else
      unzip -q "$DL/host-jdk-$TEMURIN_V.tar.gz" -d "$BUILD/host-jdk"
      top="$(ls -d "$BUILD/host-jdk"/jdk-*)"
      HOST_JDK="$top"
    fi
  fi
  "$HOST_JDK/bin/jlink" --version | grep -q "$TEMURIN_V" || { echo "jlink $TEMURIN_V not available even after the host JDK download" >&2; exit 1; }
fi

for arch in x64 arm64; do
  if [ ! -d "$DL/win-jdk-$arch" ]; then
    rm -rf "$DL/win-jdk-$arch"; mkdir -p "$DL/win-jdk-$arch"
    case "$arch" in
      x64)   ZIP=OpenJDK21U-jdk_x64_windows_hotspot_21.0.12.1_1.zip ;;
      arm64) ZIP=OpenJDK21U-jdk_aarch64_windows_hotspot_21.0.12.1_1.zip ;;
    esac
    unzip -q "$DL/$ZIP" -d "$DL/win-jdk-$arch"
    mv "$DL/win-jdk-$arch"/jdk-21.0.12.1+1 "$DL/win-jdk-$arch/jdk"
  fi
done

[ -f "$BUILD/lib/zotlet.jar" ] || sh scripts/build-java.sh >/dev/null

# ---------- the icon: logo/zotlet.svg on the warm squircle, packed into Zotlet.ico with plain python ----------
RSVG="$(command -v rsvg-convert 2>/dev/null || true)"
[ -z "$RSVG" ] && [ -x "$HOME/.local/share/mamba/envs/ffmpeg_9.0.2/bin/rsvg-convert" ] && RSVG="$HOME/.local/share/mamba/envs/ffmpeg_9.0.2/bin/rsvg-convert"
[ -n "$RSVG" ] || { echo "rsvg-convert not found: micromamba install -n tools -c conda-forge librsvg" >&2; exit 1; }
RES="$BUILD/win-res"
rm -rf "$RES"; mkdir -p "$RES"
MARK="$(sed -n 's/.*<path fill="#1f2328" d="\([^"]*\)".*/\1/p' logo/zotlet.svg)"
cat > "$RES/icon.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<rect width="1024" height="1024" rx="230" ry="230" fill="#faf9f5"/>
<g transform="translate(194.6,194.6) scale(9.92)"><path fill="#1f2328" d="$MARK"/></g>
</svg>
EOF
for base in 16 32 48 64 128 256; do "$RSVG" -w "$base" -h "$base" "$RES/icon.svg" -o "$RES/icon-$base.png"; done
"$PYTHON" scripts/make-ico.py "$RES/Zotlet.ico" "$RES"/icon-*.png

# ---------- the resources (icon, version, manifest) ----------
# the version block: "1.4.1" -> 1,4,1,0 (FILEVERSION) and 1.4.1.0 (the manifest's assembly version)
V4="$(printf '%s' "$VERSION" | awk -F. '{ printf "%d,%d,%d,0", $1, $2, $3 }')"
V4D="$(printf '%s' "$VERSION" | awk -F. '{ printf "%d.%d.%d.0", $1, $2, $3 }')"
sed -e "s/__VERSION__/$VERSION/g" -e "s/__VERSION4__/$V4/g" windows/Zotlet.rc > "$RES/Zotlet.rc"
sed -e "s/__VERSION4DOT__/$V4D/g" windows/Zotlet.manifest > "$RES/Zotlet.manifest"
"$ZIG" rc "$RES/Zotlet.rc" "$RES/Zotlet.res"

# the WebView2 headers (extracted once) and the architecture-matched loader DLLs
rm -rf "$RES/webview2"; mkdir -p "$RES/webview2"
(cd "$RES/webview2" && unzip -q "$DL/webview2-$WEBVIEW2_VERSION.nupkg" "build/native/include/*" "build/native/x64/WebView2Loader.dll" "build/native/arm64/WebView2Loader.dll")

compile() { # arch, target
  arch="$1"; target="$2"
  echo "Compiling Zotlet.exe for $arch ($target)"
  "$ZIG" c++ -std=c++17 -O2 -DNDEBUG -DUNICODE -D_UNICODE -target "$target" -municode -static -Wl,--subsystem,windows \
    -Iwindows/include windows/ZotletApp.cpp "$RES/Zotlet.res" \
    -o "$BUILD/Zotlet-$arch.exe" -lole32 -lshell32 -luser32 -lgdi32 -lcomdlg32 -lshlwapi -lwinhttp
}

# the app payload: the same folder the macOS app holds under Contents/Resources/app
ZOTLET_SKIP_BUILD=1 sh scripts/package-java.sh >/dev/null
rm -rf "$BUILD/win-payload" "$BUILD/zotlet-$VERSION"
mkdir -p "$BUILD/win-payload"
(cd "$BUILD" && unzip -q "../../dist/zotlet-$VERSION.zip")  # fresh copy: unzip must not prompt over a stale one
mv "$BUILD/zotlet-$VERSION" "$BUILD/win-payload/Zotlet"
rm -f "$BUILD/win-payload/Zotlet/start-java."*  # the launchers are for the universal zip

for arch in $ARCHS; do
  case "$arch" in
    x64)   TARGET=x86_64-windows-gnu;  LOADER="$RES/webview2/build/native/x64/WebView2Loader.dll";   PE_ARCH=x64 ;;
    arm64) TARGET=aarch64-windows-gnu; LOADER="$RES/webview2/build/native/arm64/WebView2Loader.dll"; PE_ARCH=arm64 ;;
    *) echo "unknown arch $arch" >&2; exit 1 ;;
  esac
  compile "$arch" "$TARGET"

  BUNDLE="$BUILD/Zotlet-$VERSION-windows-$arch"
  rm -rf "$BUNDLE" "dist/Zotlet-$VERSION-windows-$arch.zip"
  mkdir -p "$BUNDLE/Zotlet"
  cp "$BUILD/Zotlet-$arch.exe" "$BUNDLE/Zotlet/Zotlet.exe"
  cp "$LOADER" "$BUNDLE/Zotlet/WebView2Loader.dll"
  cp -R "$BUILD/win-payload/Zotlet/." "$BUNDLE/Zotlet/app/"
  printf '%s\n' "Microsoft.Web.WebView2 $WEBVIEW2_VERSION - Microsoft Edge WebView2 loader, MIT-like license" \
    "  (https://www.nuget.org/packages/Microsoft.Web.WebView2; the DLL is redistributed unmodified)" >> "$BUNDLE/Zotlet/app/THIRD-PARTY.txt"
  if [ "$NO_JRE" = 0 ]; then
    rm -rf "$BUILD/win-jre-$arch"
    "$HOST_JDK/bin/jlink" --module-path "$DL/win-jdk-$arch/jdk/jmods" --add-modules java.base,java.desktop \
      --strip-debug --no-man-pages --no-header-files --compress zip-6 --output "$BUILD/win-jre-$arch"
    mkdir -p "$BUNDLE/Zotlet/jre"
    cp -R "$BUILD/win-jre-$arch/." "$BUNDLE/Zotlet/jre/"
    chmod -R u+w "$BUNDLE/Zotlet/jre"  # jlink leaves its legal/ files read-only
  fi

  echo "Verifying PE files ($arch)"
  if [ "$NO_JRE" = 0 ]; then
    "$PYTHON" scripts/verify-pe.py "$PE_ARCH" "$BUNDLE/Zotlet/Zotlet.exe" "$BUNDLE/Zotlet/WebView2Loader.dll" "$BUNDLE/Zotlet/jre/bin/java.exe" "--version=$VERSION"
  else
    "$PYTHON" scripts/verify-pe.py "$PE_ARCH" "$BUNDLE/Zotlet/Zotlet.exe" "$BUNDLE/Zotlet/WebView2Loader.dll" "--version=$VERSION"
  fi

  (cd "$BUNDLE" && zip -qrX -D "$OLDPWD/dist/Zotlet-$VERSION-windows-$arch.zip" "Zotlet")  # top-level folder: Zotlet/
  echo "Built dist/Zotlet-$VERSION-windows-$arch.zip ($(du -h "dist/Zotlet-$VERSION-windows-$arch.zip" | cut -f1))"
done
rm -rf "$RES"
