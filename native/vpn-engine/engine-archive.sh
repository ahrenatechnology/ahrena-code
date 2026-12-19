#!/usr/bin/env bash
# Moves the built engine between the job that builds it and the job that signs it.
#
#   engine-archive.sh pack   <dist-dir> <out.tar>                       prints the SHA-256 of the tar
#   engine-archive.sh unpack <in.tar> <expected-sha256> <dest-dir>
#
# The build job runs fetched source code, so the signing job treats its output as untrusted: it
# checks the hash it was handed through the job output, then accepts only an uncompressed tar of exactly the two binaries and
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
    # bsdtar auto-detects the format, and some formats (mtree `contents=`) read files from the
    # machine that extracts. So the magic is checked first, and Python's tarfile, which reads
    # tar and nothing else, lists and extracts: bsdtar never opens the archive.
    [[ "$(dd if="$archive" bs=1 skip=257 count=5 2>/dev/null)" == "ustar" ]] || fail "$archive is not an uncompressed ustar or pax archive"
    python3 -I - "$archive" "$dest" <<'PY'
import os, re, sys, tarfile

archive, dest = sys.argv[1], sys.argv[2]
allowed_dirs = {"vpn", "ssm"}
allowed_files = {"vpn/openvpn", "ssm/session-manager-plugin"}

# A name comes from the untrusted archive and the runner reads workflow commands from stderr, so a
# name is only ever written through %r, which escapes the newline that would start a command.
def unexpected(detail):
    sys.exit("error: unexpected entry in %s: %s" % (archive, detail))

with tarfile.open(archive, mode="r:") as tar:
    members = tar.getmembers()
    seen = set()
    for member in members:
        name = re.sub(r"^\./", "", member.name).rstrip("/")
        if member.isdir() and name in allowed_dirs:
            continue
        if member.isreg() and name in allowed_files and name not in seen:
            seen.add(name)
            continue
        unexpected("%r (type %r)" % (member.name, member.type))
    # Nothing is written until every entry has passed.
    for member in members:
        name = re.sub(r"^\./", "", member.name).rstrip("/")
        target = os.path.join(dest, name)
        if member.isdir():
            os.makedirs(target, mode=0o755, exist_ok=True)
            continue
        os.makedirs(os.path.dirname(target), mode=0o755, exist_ok=True)
        source = tar.extractfile(member)
        with open(target, "wb") as out:
            out.write(source.read())
        os.chmod(target, 0o755)
PY
    ;;
  *)
    echo "usage: engine-archive.sh pack <dist-dir> <out.tar> | unpack <in.tar> <sha256> <dest-dir>" >&2
    exit 2
    ;;
esac
