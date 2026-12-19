#!/usr/bin/env bash
# Checks one signed engine binary the way the release job does, on the packaged copy.
#
#   native/vpn-engine/verify-binary.sh <binary> <identifier> <expected-cdhash>
#
# Fails unless codesign --verify --strict passes, the identifier and cdhash match, the hardened
# runtime is on, there are no entitlements, and only system libraries are linked.
set -euo pipefail

binary="${1:?binary}"; identifier="${2:?identifier}"; cdhash="${3:?cdhash}"
fail() { echo "::error::$binary $1" >&2; exit 1; }

codesign --verify --strict "$binary" || fail "fails codesign --verify --strict"
details="$(codesign -dvvv "$binary" 2>&1)"
grep -q "^Identifier=$identifier$" <<<"$details" || fail "is not signed as $identifier"
grep -Eq "flags=0x[0-9a-f]+\(.*runtime" <<<"$details" || fail "lacks the hardened runtime"
[[ "$(sed -n 's/^CDHash=//p' <<<"$details")" == "$cdhash" ]] || fail "has a cdhash that differs from the published one"

# --xml prints the entitlements as a plist on stdout (the default format has no <key> tags, so a
# grep on it would never match). A codesign failure is a failure of the check, not "no entitlements".
entitlements="$(codesign -d --entitlements - --xml "$binary" 2>/dev/null)" || fail "entitlements could not be read"
if grep -q "<key>" <<<"$entitlements"; then fail "carries entitlements"; fi

libs="$(otool -L "$binary" | tail -n +2 | awk '{ print $1 }')"
if grep -Ev '^(/usr/lib/|/System/Library/)' <<<"$libs"; then fail "links a non-system library"; fi
