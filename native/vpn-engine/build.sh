#!/usr/bin/env bash
# Builds the pinned VPN engine (OpenVPN + AWS session-manager-plugin) from source.
#
#   native/vpn-engine/build.sh --arch arm64|x64 [--no-fetch]
#   native/vpn-engine/build.sh --arch arm64|x64 --sign-only --sign-identity NAME [--keychain PATH]
#
# The build never sees a signing identity: building runs fetched source code, so the release job
# builds first (no secrets in its environment) and signs the finished binaries in a second run
# with --sign-only, which builds nothing. --no-fetch reuses the sources an earlier
# `node scripts/vpn-engine.ts fetch` already verified.
#
# Sources and their SHA-256 come from pins.json and are verified by
# scripts/vpn-engine.ts before anything is built; a mismatch fails the build.
# Output, per architecture, under native/vpn-engine/dist/<arch>/:
#   vpn/openvpn, ssm/session-manager-plugin, engine-cdhash.env (after --sign-only)
# and, once, under native/vpn-engine/dist/sources/: the exact tarballs and patches (GPL source offer).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"

# Fixed identifiers; scripts/lib/vpn-engine.ts and the VPN helper (#441) pin the same names.
OPENVPN_IDENTIFIER="technology.ahrena.code.openvpn"
SSM_IDENTIFIER="technology.ahrena.code.ssm-plugin"
# Root-owned directory the helper installs OpenSSL's configuration to; baked into libcrypto.
OPENSSL_DIR="/Library/Application Support/technology.ahrena.code/vpn/ssl"

arch=""
identity=""
keychain=""
fetch=yes
sign_only=no
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) arch="$2"; shift 2 ;;
    --sign-identity) identity="$2"; shift 2 ;;
    --keychain) keychain="$2"; shift 2 ;;
    --no-fetch) fetch=no; shift ;;
    --sign-only) sign_only=yes; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ "$arch" == "arm64" || "$arch" == "x64" ]] || { echo "--arch must be arm64 or x64" >&2; exit 2; }
[[ "$sign_only" == "no" || -n "$identity" ]] || { echo "--sign-only needs --sign-identity" >&2; exit 2; }
[[ "$sign_only" == "yes" || -z "$identity" ]] || { echo "--sign-identity is only accepted with --sign-only" >&2; exit 2; }

pin() { node -p "const p=require('$here/pins.json'); $1"; }
min_macos="$(pin 'p.minMacosVersion')"
openvpn_version="$(pin 'p.openvpn.version')"
openssl_version="$(pin 'p.openssl.version')"
ssm_version="$(pin 'p.ssmPlugin.version')"

cache="$here/.cache/$arch"
work="$here/.work/$arch"
out="$here/dist/$arch"
sources_out="$here/dist/sources"
jobs="$(sysctl -n hw.ncpu)"

fetch_sources() {
  [[ "$fetch" == "yes" ]] || return 0
  node "$repo/scripts/vpn-engine.ts" fetch --arch "$arch" --dir "$cache"
}

unpack() { # tarball destination
  rm -rf "$2"; mkdir -p "$2"
  tar -xzf "$1" -C "$2" --strip-components=1
}

apply_patches() { # source directory
  local patch_file
  # Applied in name order; patches/ may be empty.
  for patch_file in "$here"/patches/*.patch; do
    [[ -e "$patch_file" ]] || continue
    echo "applying $(basename "$patch_file")"
    patch -p1 --batch --directory="$1" < "$patch_file"
  done
}

build_openssl() { # prefix of the space-free copy that OpenVPN links against
  local src="$work/openssl-src" stage="$work/openssl-stage" target
  case "$arch" in
    arm64) target="darwin64-arm64-cc" ;;
    x64) target="darwin64-x86_64-cc" ;;
  esac
  unpack "$cache/openssl.tar.gz" "$src"
  rm -rf "$stage"
  # Static, with no dynamic engines or providers; configuration is read from the root-owned directory only.
  (cd "$src" && ./Configure "$target" no-shared no-module no-dso no-engine no-tests no-docs \
    --prefix="$OPENSSL_DIR" --openssldir="$OPENSSL_DIR" --libdir=lib \
    "-mmacosx-version-min=$min_macos")
  make -C "$src" -j "$jobs"
  make -C "$src" install_sw DESTDIR="$stage"
  rm -rf "$work/openssl-root"; mkdir -p "$work/openssl-root"
  cp -R "$stage$OPENSSL_DIR/include" "$stage$OPENSSL_DIR/lib" "$work/openssl-root/"
}

build_openvpn() {
  local src="$work/openvpn-src"
  unpack "$cache/openvpn.tar.gz" "$src"
  apply_patches "$src"
  (cd "$src" && ./configure \
    --disable-lzo --disable-lz4 --disable-plugins --disable-debug --disable-pkcs11 \
    --disable-unit-tests --disable-dependency-tracking --enable-management \
    --with-crypto-library=openssl \
    OPENSSL_CFLAGS="-I$work/openssl-root/include" \
    OPENSSL_LIBS="$work/openssl-root/lib/libssl.a $work/openssl-root/lib/libcrypto.a" \
    CFLAGS="-O2 -mmacosx-version-min=$min_macos" \
    LDFLAGS="-mmacosx-version-min=$min_macos")
  make -C "$src" -j "$jobs"
  mkdir -p "$out/vpn"
  cp "$src/src/openvpn/openvpn" "$out/vpn/openvpn"
  strip -x "$out/vpn/openvpn"
}

build_ssm_plugin() {
  local go_root="$work/go" src="$work/ssm-src" gopath="$work/ssm-gopath"
  unpack "$cache/go.tar.gz" "$go_root"
  unpack "$cache/ssm-plugin.tar.gz" "$src"
  apply_patches_for_ssm "$src"
  # The plugin predates Go modules: it builds in GOPATH mode against its vendor directory.
  rm -rf "$gopath"; mkdir -p "$gopath/src/github.com/aws/session-manager-plugin"
  cp -R "$src/src" "$gopath/src/github.com/aws/session-manager-plugin/src"
  mkdir -p "$out/ssm"
  (cd "$src" && GOROOT="$go_root" GOTOOLCHAIN=local GO111MODULE=off CGO_ENABLED=0 \
    GOOS=darwin GOARCH="$([[ "$arch" == "x64" ]] && echo amd64 || echo arm64)" \
    GOPATH="$gopath:$src/vendor" \
    "$go_root/bin/go" build -trimpath -ldflags "-s -w" \
    -o "$out/ssm/session-manager-plugin" \
    github.com/aws/session-manager-plugin/src/sessionmanagerplugin-main)
}

apply_patches_for_ssm() { :; } # none yet; the recipe patches only OpenVPN

sign() { # file identifier
  # Hardened runtime and no entitlements. The helper pins the cdhash of the signed engine.
  local args=(--force --options runtime --timestamp --identifier "$2" --sign "$identity")
  [[ -n "$keychain" ]] && args+=(--keychain "$keychain")
  codesign "${args[@]}" "$1"
  codesign --verify --strict "$1"
}

cdhash_of() {
  codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'
}

# Fails unless every library the binary loads is a system one. A dylib from a path the user
# controls (the bundle, Homebrew, /usr/local) would run inside the privileged engine.
assert_system_libs_only() { # file
  local libs bad
  libs="$(otool -L "$1" | tail -n +2 | awk '{ print $1 }')"
  bad="$(printf '%s\n' "$libs" | grep -v -E '^(/usr/lib/|/System/Library/)' || true)"
  if [[ -n "$bad" ]]; then
    echo "error: $1 loads non-system libraries:" >&2
    printf '%s\n' "$bad" >&2
    exit 1
  fi
}

publish_sources() {
  rm -rf "$sources_out"; mkdir -p "$sources_out/patches"
  cp "$cache/openvpn.tar.gz" "$sources_out/openvpn-$openvpn_version.tar.gz"
  cp "$cache/openssl.tar.gz" "$sources_out/openssl-$openssl_version.tar.gz"
  cp "$cache/ssm-plugin.tar.gz" "$sources_out/session-manager-plugin-$ssm_version.tar.gz"
  cp "$here/pins.json" "$sources_out/pins.json"
  cp "$here"/patches/*.patch "$sources_out/patches/" 2>/dev/null || true
  # The scripts that control the build: the recipe and the fetch and verify code it runs.
  local file
  for file in native/vpn-engine/build.sh native/vpn-engine/verify-binary.sh native/vpn-engine/pins.json \
    native/vpn-engine/README.md native/vpn-engine/engine-archive.sh native/vpn-engine/keys/openvpn-release.asc \
    scripts/vpn-engine.ts scripts/lib/vpn-engine.ts; do
    [[ -f "$repo/$file" ]] || { echo "error: $file is missing from the source offer" >&2; exit 1; }
    mkdir -p "$sources_out/build-scripts/$(dirname "$file")"
    cp "$repo/$file" "$sources_out/build-scripts/$file"
  done
  (cd "$sources_out" && find . -type f ! -name SHA256SUMS | sort | xargs shasum -a 256 > SHA256SUMS)
}

require_macos_host() {
  [[ "$(uname -s)" == "Darwin" ]] || { echo "the engine is built on macOS only" >&2; exit 1; }
  local host
  case "$(uname -m)" in arm64) host=arm64 ;; x86_64) host=x64 ;; esac
  [[ "$host" == "$arch" ]] || { echo "build on a $arch host (this is $host); the recipe does not cross-compile" >&2; exit 1; }
}

build_macos() {
  require_macos_host
  rm -rf "$out"; mkdir -p "$work" "$out"
  fetch_sources
  build_openssl
  build_openvpn
  build_ssm_plugin
  publish_sources

  assert_system_libs_only "$out/vpn/openvpn"
  assert_system_libs_only "$out/ssm/session-manager-plugin"
}

# Signs the binaries a previous run built. Runs codesign and nothing else.
sign_macos() {
  require_macos_host
  assert_system_libs_only "$out/vpn/openvpn"
  assert_system_libs_only "$out/ssm/session-manager-plugin"
  sign "$out/vpn/openvpn" "$OPENVPN_IDENTIFIER"
  sign "$out/ssm/session-manager-plugin" "$SSM_IDENTIFIER"
  {
    echo "AHRENA_VPN_ENGINE_CDHASH=$(cdhash_of "$out/vpn/openvpn")"
    echo "AHRENA_SSM_PLUGIN_CDHASH=$(cdhash_of "$out/ssm/session-manager-plugin")"
  } > "$out/engine-cdhash.env"
}

case "$(uname -s)-$arch" in
  Darwin-arm64|Darwin-x64)
    if [[ "$sign_only" == "yes" ]]; then sign_macos; echo "engine signed in $out"; else build_macos; echo "engine built in $out"; fi ;;
  *) echo "unsupported platform for $arch" >&2; exit 1 ;;
esac
