#!/usr/bin/env bash
# Moves the built engine between the job that builds it and the job that signs it.
#
#   engine-archive.sh pack   <dist-dir> <out.tar>                       prints the SHA-256 of the tar
#   engine-archive.sh unpack <in.tar> <expected-sha256> <dest-dir>
#
# The build job runs fetched source code, so the signing job treats its output as untrusted: it
# checks the hash it was handed through the job output, then accepts exactly the two binaries and
# their directories (no links, devices or other files) before it extracts anything.
set -euo pipefail

sha256() { shasum -a 256 "$1" | awk '{ print $1 }'; }
fail() { echo "error: $1" >&2; exit 1; }

case "${1:-}" in
  pack)
    dist="${2:?dist-dir}"; out="${3:?out.tar}"
    # COPYFILE_DISABLE keeps macOS tar from adding ._ metadata files.
    COPYFILE_DISABLE=1 tar -C "$dist" -cf "$out" vpn ssm
    sha256 "$out"
    ;;
  unpack)
    archive="${2:?in.tar}"; expected="${3:?expected-sha256}"; dest="${4:?dest-dir}"
    [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || fail "the expected hash is not a SHA-256"
    [[ "$(sha256 "$archive")" == "$expected" ]] || fail "$archive has a hash that differs from the one published by the build job"
    allowed='^(\./)?(vpn/?|ssm/?|vpn/openvpn|ssm/session-manager-plugin)$'
    names="$(tar -tf "$archive")"
    bad="$(grep -Ev "$allowed" <<<"$names" || true)"
    [[ -z "$bad" ]] || fail "unexpected entries in $archive: $bad"
    # Entries must be plain files or directories.
    types="$(tar -tvf "$archive" | cut -c1)"
    bad="$(grep -v '^[-d]$' <<<"$types" || true)"
    [[ -z "$bad" ]] || fail "unexpected entry types (links or special files) in $archive"
    mkdir -p "$dest"
    tar -xf "$archive" -C "$dest"
    ;;
  *)
    echo "usage: engine-archive.sh pack <dist-dir> <out.tar> | unpack <in.tar> <sha256> <dest-dir>" >&2
    exit 2
    ;;
esac
