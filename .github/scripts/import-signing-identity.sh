#!/usr/bin/env bash
# Creates an unlocked keychain holding the Developer ID identity from CSC_LINK and prints the identity's hash (#443).
#   import-signing-identity.sh <keychain-path>      reads CSC_LINK and CSC_KEY_PASSWORD from the environment
set -euo pipefail

keychain="${1:?keychain path}"
: "${CSC_LINK:?CSC_LINK must be set}" "${CSC_KEY_PASSWORD:?CSC_KEY_PASSWORD must be set}"
p12="${RUNNER_TEMP:?}/signing-$$.p12"
trap 'rm -f "$p12"' EXIT

keychain_password="$(uuidgen)"
printf '%s' "$CSC_LINK" | base64 -D > "$p12"
security create-keychain -p "$keychain_password" "$keychain" >&2
security set-keychain-settings -lut 3600 "$keychain" >&2
security unlock-keychain -p "$keychain_password" "$keychain" >&2
security import "$p12" -k "$keychain" -P "$CSC_KEY_PASSWORD" -T /usr/bin/codesign >&2
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" > /dev/null
keychains=("$keychain")
while IFS= read -r existing; do
  existing="${existing//\"/}"
  existing="${existing#"${existing%%[![:space:]]*}"}"
  [[ -z "$existing" ]] || keychains+=("$existing")
done < <(security list-keychains -d user)
security list-keychains -d user -s "${keychains[@]}"
identity="$(security find-identity -v -p codesigning "$keychain" | awk '/Developer ID Application/ { print $2; exit }')"
[[ -n "$identity" ]] || { echo "::error::No Developer ID Application identity in CSC_LINK" >&2; exit 1; }
echo "$identity"
