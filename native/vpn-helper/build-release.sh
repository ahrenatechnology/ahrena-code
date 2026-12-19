#!/usr/bin/env bash
# Builds, signs and publishes the cdhash of the VPN helper and its client for a release (#443).
#
#   native/vpn-helper/build-release.sh fetch --arch arm64|x64 (#443)
#   native/vpn-helper/build-release.sh build --arch arm64|x64 --sign-identity NAME [--keychain PATH] (#443)
#
# `fetch` downloads the locked crates and needs no secrets, so the release job runs it before the signing identity exists (#443).
# `build` runs offline, in two steps because the helper pins the client (#443):
#   1. the client is built with no team id (so no pins are needed), signed, and its cdhash read (#443);
#   2. the helper is built with the team id and both pins, the engine cdhash and the cdhash from step 1, then signed (#443).
# The client that ships is the one from step 1, never rebuilt, so the pin matches the shipped bytes (#443).
# Output, per architecture, under native/vpn-helper/dist/<arch>/ (#443):
#   ahrena-vpn-helper, vpn-helper-client, helper-cdhash.env (#443)
# Third-party crates run at compile time, so `build` uses the fetched, locked crates (--locked --offline) (#443).
# The signing identity is only used by codesign (#443).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Fixed identifiers: the helper's trust requirement names the client's, and scripts/lib/vpn-helper.ts checks them too (#443).
HELPER_IDENTIFIER="technology.ahrena.code.vpn-helper"
CLIENT_IDENTIFIER="technology.ahrena.code.vpn-client"

mode="${1:-}"
[[ "$mode" == "fetch" || "$mode" == "build" ]] || { echo "usage: build-release.sh fetch|build --arch ..." >&2; exit 2; }
shift
arch=""
identity=""
keychain=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --arch) arch="${2:?--arch needs a value}"; shift 2 ;;
    --sign-identity) identity="${2:?--sign-identity needs a value}"; shift 2 ;;
    --keychain) keychain="${2:?--keychain needs a value}"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ "$arch" == "arm64" || "$arch" == "x64" ]] || { echo "--arch must be arm64 or x64" >&2; exit 2; }
if [[ "$mode" == "build" && -z "$identity" ]]; then echo "build needs --sign-identity" >&2; exit 2; fi
if [[ "$mode" == "fetch" && -n "$identity" ]]; then echo "--sign-identity is only accepted with build" >&2; exit 2; fi

out="$here/dist/$arch"
work="$here/.work/$arch"

sign() { # file identifier
  # Hardened runtime and no entitlements: the helper refuses a client with an injection entitlement or no runtime flag (#443).
  local args=(--force --options runtime --timestamp --identifier "$2" --sign "$identity")
  [[ -n "$keychain" ]] && args+=(--keychain "$keychain")
  codesign "${args[@]}" "$1"
  codesign --verify --strict "$1"
}

cdhash_of() {
  codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'
}

# A dylib from a path the user controls would run inside the privileged helper (#443).
assert_system_libs_only() { # file
  local bad
  bad="$(otool -L "$1" | tail -n +2 | awk '{ print $1 }' | grep -Ev '^(/usr/lib/|/System/Library/)' || true)"
  [[ -z "$bad" ]] || { echo "::error::$1 links a non-system library: $bad" >&2; exit 1; }
}

require_pin() { # variable name
  local value="${!1:-}"
  [[ -n "${value//[[:space:]]/}" ]] || { echo "::error::$1 must be set and non-blank to build the helper" >&2; exit 1; }
}

# rust-toolchain.toml pins the compiler; rustup installs it on the first cargo or rustc run here, in `fetch` (#443).
print_toolchain() {
  (cd "$here" && rustc -Vv)
}

fetch() {
  (cd "$here" && cargo fetch --locked)
  print_toolchain
}

build() {
  [[ "$(uname -s)" == "Darwin" ]] || { echo "the helper is built on macOS" >&2; exit 1; }
  require_pin AHRENA_VPN_ENGINE_CDHASH
  local team="${APPLE_TEAM_ID:-${T3CODE_APPLE_TEAM_ID:-}}"
  [[ -n "${team//[[:space:]]/}" ]] || { echo "::error::APPLE_TEAM_ID or T3CODE_APPLE_TEAM_ID must be set to build the helper" >&2; exit 1; }
  rm -rf "$work" "$out"; mkdir -p "$work" "$out"
  print_toolchain

  # 1. The client, built as a development build: no team id, so no pins (#443).
  #    `env -u` also drops the job-wide T3CODE_APPLE_TEAM_ID, which build.rs would read as a team id (#443).
  (cd "$here" && env -u AHRENA_VPN_HELPER_TEAM_ID -u T3CODE_APPLE_TEAM_ID \
    -u AHRENA_VPN_ENGINE_CDHASH -u AHRENA_VPN_CLIENT_CDHASH CARGO_TARGET_DIR="$work/client-target" \
    cargo build --release --locked --offline --bin vpn-helper-client)
  cp "$work/client-target/release/vpn-helper-client" "$out/vpn-helper-client"
  assert_system_libs_only "$out/vpn-helper-client"
  sign "$out/vpn-helper-client" "$CLIENT_IDENTIFIER"
  local client_cdhash
  client_cdhash="$(cdhash_of "$out/vpn-helper-client")"
  [[ -n "$client_cdhash" ]] || { echo "::error::could not read the client's cdhash" >&2; exit 1; }

  # 2. The helper, pinned to the signed engine and the signed client (#443).
  (cd "$here" && AHRENA_VPN_HELPER_TEAM_ID="$team" AHRENA_VPN_CLIENT_CDHASH="$client_cdhash" \
    CARGO_TARGET_DIR="$work/helper-target" \
    cargo build --release --locked --offline --bin ahrena-vpn-helper)
  cp "$work/helper-target/release/ahrena-vpn-helper" "$out/ahrena-vpn-helper"
  assert_system_libs_only "$out/ahrena-vpn-helper"
  sign "$out/ahrena-vpn-helper" "$HELPER_IDENTIFIER"

  {
    echo "AHRENA_VPN_CLIENT_CDHASH=$client_cdhash"
    echo "AHRENA_VPN_HELPER_CDHASH=$(cdhash_of "$out/ahrena-vpn-helper")"
  } > "$out/helper-cdhash.env"
}

case "$mode" in
  fetch) fetch; echo "crates fetched" ;;
  build) build; echo "helper and client built and signed in $out" ;;
esac
