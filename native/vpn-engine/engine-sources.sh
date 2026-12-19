#!/usr/bin/env bash
# Assembles the GPL source offer in the publish job, which holds the release token.
#
#   engine-sources.sh assemble <artifact-dir> <out-dir>
#
# The build job runs fetched code, so what it uploads is not trusted. From <artifact-dir> only the
# OpenVPN and OpenSSL tarballs are used, and each is checked against the hash in pins.json of this
# checkout. The plugin source is fetched again from its pinned commit, and the patches, the pins
# and the build scripts are copied from this checkout.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
pins="${ENGINE_PINS_FILE:-$here/pins.json}"

fail() { echo "error: $1" >&2; exit 1; }
pin() { node -p "$1" "$pins"; }

case "${1:-}" in
  assemble) ;;
  *) echo "usage: engine-sources.sh assemble <artifact-dir> <out-dir>" >&2; exit 2 ;;
esac
artifact="${2:?artifact-dir}"; out="${3:?out-dir}"

openvpn_version="$(pin 'require(process.argv[1]).openvpn.version')"
openssl_version="$(pin 'require(process.argv[1]).openssl.version')"
ssm_version="$(pin 'require(process.argv[1]).ssmPlugin.version')"
ssm_repository="$(pin 'require(process.argv[1]).ssmPlugin.repository')"
ssm_commit="$(pin 'require(process.argv[1]).ssmPlugin.commit')"
[[ "$ssm_commit" =~ ^[0-9a-f]{40}$ ]] || fail "the plugin pin is not a full commit hash"

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/patches"

take_pinned() { # name version
  local file="$artifact/$1-$2.tar.gz" expected actual
  expected="$(pin "require(process.argv[1]).$1.sha256")"
  [[ -f "$file" ]] || fail "the artifact has no $1 tarball"
  actual="$(shasum -a 256 "$file" | awk '{ print $1 }')"
  [[ "$actual" == "$expected" ]] || fail "the $1 tarball differs from its pin (got $actual)"
  cp "$file" "$stage/$1-$2.tar.gz"
}
take_pinned openvpn "$openvpn_version"
take_pinned openssl "$openssl_version"

git init --quiet "$stage/ssm-repo"
git -C "$stage/ssm-repo" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=60 fetch --quiet --depth 1 "$ssm_repository" "$ssm_commit"
git -C "$stage/ssm-repo" cat-file -e "$ssm_commit^{commit}" || fail "the plugin commit is not in its repository"
git -C "$stage/ssm-repo" archive --format=tar.gz --prefix="session-manager-plugin-$ssm_version/" \
  --output "$stage/session-manager-plugin-$ssm_version.tar.gz" "$ssm_commit"
rm -rf "$stage/ssm-repo"

cp "$pins" "$stage/pins.json"
cp "$here"/patches/*.patch "$stage/patches/"
for file in native/vpn-engine/build.sh native/vpn-engine/verify-binary.sh native/vpn-engine/pins.json \
  native/vpn-engine/README.md native/vpn-engine/engine-archive.sh native/vpn-engine/engine-sources.sh \
  native/vpn-engine/keys/openvpn-release.asc scripts/vpn-engine.ts scripts/lib/vpn-engine.ts; do
  [[ -f "$repo/$file" ]] || fail "$file is missing from the source offer"
  mkdir -p "$stage/build-scripts/$(dirname "$file")"
  cp "$repo/$file" "$stage/build-scripts/$file"
done
(cd "$stage" && find . -type f ! -name SHA256SUMS | sort | xargs shasum -a 256 > SHA256SUMS)

rm -rf "$out"
mkdir -p "$(dirname "$out")"
mv "$stage" "$out"
trap - EXIT
