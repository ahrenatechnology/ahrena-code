#!/usr/bin/env bash
# Build and sign modes are split so no cargo run shares a job with a signing identity: #443.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

HELPER_IDENTIFIER="technology.ahrena.code.vpn-helper"
CLIENT_IDENTIFIER="technology.ahrena.code.vpn-client"

usage() {
  cat >&2 <<'EOF'
usage: build-release.sh MODE --arch arm64|x64 [options]

  fetch         download the locked crates (no secrets)
  build-client  build the client unsigned, with no team id and no pins
                  -> dist/<arch>/vpn-helper-client
  build-helper  build the helper pinned to the signed engine and client; needs
                AHRENA_VPN_ENGINE_CDHASH, AHRENA_VPN_CLIENT_CDHASH and
                APPLE_TEAM_ID or AHRENA_CODE_APPLE_TEAM_ID, all public values
                  -> dist/<arch>/ahrena-vpn-helper
  stage         accept a binary built in another job
                  --kind client|helper --file PATH --sha256 HEX
  sign-client   sign dist/<arch>/vpn-helper-client with codesign only
                  --sign-identity NAME [--keychain PATH]
                  -> client-cdhash.env
  sign-helper   sign dist/<arch>/ahrena-vpn-helper, after checking that the client
                in dist/ has the cdhash in AHRENA_VPN_CLIENT_CDHASH
                  --sign-identity NAME [--keychain PATH]
                  -> helper-cdhash.env

fetch and the build modes run third-party code (crate build scripts, proc macros) and
must run in a job with no secrets. Only the sign modes take an identity. #443
EOF
  exit 2
}

mode="${1:-}"
case "$mode" in
  fetch | build-client | build-helper | stage | sign-client | sign-helper) shift ;;
  *) usage ;;
esac
arch=""
identity=""
keychain=""
kind=""
file=""
sha=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) arch="${2:?--arch needs a value}"; shift 2 ;;
    --sign-identity) identity="${2:?--sign-identity needs a value}"; shift 2 ;;
    --keychain) keychain="${2:?--keychain needs a value}"; shift 2 ;;
    --kind) kind="${2:?--kind needs a value}"; shift 2 ;;
    --file) file="${2:?--file needs a value}"; shift 2 ;;
    --sha256) sha="${2:?--sha256 needs a value}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ "$arch" == "arm64" || "$arch" == "x64" ]] || { echo "--arch must be arm64 or x64" >&2; exit 2; }

signing=no
[[ "$mode" == "sign-client" || "$mode" == "sign-helper" ]] && signing=yes
if [[ "$signing" == "yes" && -z "$identity" ]]; then echo "$mode needs --sign-identity" >&2; exit 2; fi
if [[ "$signing" == "no" && ( -n "$identity" || -n "$keychain" ) ]]; then echo "--sign-identity and --keychain are only accepted by the sign modes" >&2; exit 2; fi
if [[ "$mode" != "stage" && ( -n "$kind" || -n "$file" || -n "$sha" ) ]]; then echo "--kind, --file and --sha256 are only accepted by stage" >&2; exit 2; fi

out="$here/dist/$arch"
work="$here/.work/$arch"
client_bin="$out/vpn-helper-client"
helper_bin="$out/ahrena-vpn-helper"

sign() { # file identifier
  # Hardened runtime, no entitlements: the helper refuses a client without them (#443).
  local args=(--force --options runtime --timestamp --identifier "$2" --sign "$identity")
  [[ -n "$keychain" ]] && args+=(--keychain "$keychain")
  codesign "${args[@]}" "$1"
  codesign --verify --strict "$1"
}

cdhash_of() {
  codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'
}

# A dylib from a user-controlled path would run inside the privileged helper (#443).
assert_system_libs_only() { # file
  local bad
  bad="$(otool -L "$1" | tail -n +2 | awk '{ print $1 }' | grep -Ev '^(/usr/lib/|/System/Library/)' || true)"
  [[ -z "$bad" ]] || { echo "::error::$1 links a non-system library: $bad" >&2; exit 1; }
}

require_pin() { # variable name
  local value="${!1:-}"
  [[ -n "${value//[[:space:]]/}" ]] || { echo "::error::$1 must be set and non-blank" >&2; exit 1; }
}

require_macos() {
  [[ "$(uname -s)" == "Darwin" ]] || { echo "the helper is built and signed on macOS" >&2; exit 1; }
}

require_file() { # path
  [[ -f "$1" && ! -L "$1" ]] || { echo "::error::$1 is missing or is not a regular file" >&2; exit 1; }
}

# rust-toolchain.toml pins the compiler; rustup installs it in `fetch` (#443).
print_toolchain() {
  (cd "$here" && rustc -Vv)
}

cargo_build() { # bin target-dir
  (cd "$here" && CARGO_TARGET_DIR="$2" cargo build --release --locked --offline --bin "$1")
  mkdir -p "$out"
  cp "$2/release/$1" "$out/$1"
  assert_system_libs_only "$out/$1"
}

fetch() {
  (cd "$here" && cargo fetch --locked)
  print_toolchain
}

build_client() {
  require_macos
  rm -rf "$work/client-target" "$client_bin"; mkdir -p "$work"
  print_toolchain
  # A development build has no team id, so build.rs asks for no pins: nothing the job carries may reach it (#443).
  (
    unset AHRENA_VPN_HELPER_TEAM_ID AHRENA_CODE_APPLE_TEAM_ID APPLE_TEAM_ID AHRENA_VPN_ENGINE_CDHASH AHRENA_VPN_CLIENT_CDHASH
    cargo_build vpn-helper-client "$work/client-target"
  )
}

build_helper() {
  require_macos
  require_pin AHRENA_VPN_ENGINE_CDHASH
  require_pin AHRENA_VPN_CLIENT_CDHASH
  local team="${APPLE_TEAM_ID:-${AHRENA_CODE_APPLE_TEAM_ID:-}}"
  [[ -n "${team//[[:space:]]/}" ]] || { echo "::error::APPLE_TEAM_ID or AHRENA_CODE_APPLE_TEAM_ID must be set to build the helper" >&2; exit 1; }
  rm -rf "$work/helper-target" "$helper_bin"; mkdir -p "$work"
  print_toolchain
  AHRENA_VPN_HELPER_TEAM_ID="$team" cargo_build ahrena-vpn-helper "$work/helper-target"
}

stage() {
  local target actual
  case "$kind" in
    client) target="$client_bin" ;;
    helper) target="$helper_bin" ;;
    *) echo "--kind must be client or helper" >&2; exit 2 ;;
  esac
  [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::--sha256 is not a lowercase SHA-256" >&2; exit 1; }
  require_file "$file"
  actual="$(shasum -a 256 "$file" | awk '{ print $1 }')"
  [[ "$actual" == "$sha" ]] || { echo "::error::$file has a hash that differs from the one the build job published" >&2; exit 1; }
  mkdir -p "$out"
  install -m 755 "$file" "$target"
}

sign_client() {
  require_macos
  require_file "$client_bin"
  assert_system_libs_only "$client_bin"
  sign "$client_bin" "$CLIENT_IDENTIFIER"
  local hash
  hash="$(cdhash_of "$client_bin")"
  [[ -n "$hash" ]] || { echo "::error::could not read the client's cdhash" >&2; exit 1; }
  echo "AHRENA_VPN_CLIENT_CDHASH=$hash" > "$out/client-cdhash.env"
}

sign_helper() {
  require_macos
  require_pin AHRENA_VPN_CLIENT_CDHASH
  require_file "$client_bin"
  require_file "$helper_bin"
  # The helper was built to pin this cdhash; the client that ships must be the one it names (#443).
  [[ "$(cdhash_of "$client_bin")" == "$AHRENA_VPN_CLIENT_CDHASH" ]] || { echo "::error::the client's cdhash is not the one the helper was built to pin" >&2; exit 1; }
  assert_system_libs_only "$helper_bin"
  sign "$helper_bin" "$HELPER_IDENTIFIER"
  {
    echo "AHRENA_VPN_CLIENT_CDHASH=$AHRENA_VPN_CLIENT_CDHASH"
    echo "AHRENA_VPN_HELPER_CDHASH=$(cdhash_of "$helper_bin")"
  } > "$out/helper-cdhash.env"
}

case "$mode" in
  fetch) fetch; echo "crates fetched" ;;
  build-client) build_client; echo "client built in $out" ;;
  build-helper) build_helper; echo "helper built in $out" ;;
  stage) stage; echo "$kind staged in $out" ;;
  sign-client) sign_client; echo "client signed in $out" ;;
  sign-helper) sign_helper; echo "helper signed in $out" ;;
esac
