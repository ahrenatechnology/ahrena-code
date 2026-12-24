#!/bin/bash
set -euo pipefail
[[ "$1" == "darwin-arm64" || "$1" == "darwin-x64" ]]
codesign --force --options runtime --timestamp --keychain "$RUNNER_TEMP/vpn-signing.keychain-db" --sign "$(cat "$RUNNER_TEMP/vpn-signing-identity")" "$2"
codesign --verify --strict "$2"
