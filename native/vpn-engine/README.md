# vpn-engine

Build recipe for the macOS binaries Ahrena Code bundles for its VPN feature:

| Binary                   | Source                                                         | Packaged at                                     | Signing identifier                  |
| ------------------------ | -------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------- |
| `openvpn`                | OpenVPN 2.6.x, OpenSSL 3.x LTS linked statically               | `Contents/Resources/vpn/openvpn`                | `technology.ahrena.code.openvpn`    |
| `session-manager-plugin` | `aws/session-manager-plugin`, built with a pinned Go toolchain | `Contents/Resources/ssm/session-manager-plugin` | `technology.ahrena.code.ssm-plugin` |

Only macOS arm64 and x64 are covered. Each arch is built natively on a runner of that arch; there is no cross-compiling.

## Pins

`pins.json` holds every source, its version and what it is verified by. `node scripts/vpn-engine.ts fetch` checks all of it on every run, including when the sources come from the release cache, and any mismatch fails the build.

| Source                 | Verified by                                                                                                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| OpenVPN                | SHA-256 of the tarball, and the detached signature `openvpn-<v>.tar.gz.asc` against the OpenVPN release signing key, pinned by its full primary fingerprint (`signingKeyFingerprint`). The public key is `keys/openvpn-release.asc`. |
| OpenSSL                | SHA-256 of the tarball.                                                                                                                                                                                                              |
| session-manager-plugin | The commit hash of the tag (`commit`). The source is fetched with `git fetch` of that exact commit and archived locally, so it does not depend on GitHub regenerating an archive tarball.                                            |
| Go toolchain           | SHA-256 of the tarball, per arch.                                                                                                                                                                                                    |

OpenVPN stays on the 2.6 line. On 2.7 the allowlisted `dns` directive runs a dns-updown handler.

### Updating a pin

OpenVPN:

1. Download `openvpn-<v>.tar.gz` and `openvpn-<v>.tar.gz.asc` from `https://build.openvpn.net/downloads/releases/`.
2. Verify the signature in a scratch keyring: `gpg --import keys/openvpn-release.asc`, then `gpg --verify openvpn-<v>.tar.gz.asc openvpn-<v>.tar.gz`. The `VALIDSIG` line must end in the pinned primary fingerprint (`F554 A368 7412 CFFE BDEF  E0A3 12F5 F7B4 2F2B 01E7`).
3. Put the version, URL and `sha256sum` of the tarball in `pins.json`.
4. If OpenVPN rotates its signing key, get the new key from `https://keys.openpgp.org/vks/v1/by-fingerprint/<fingerprint>`, compare the fingerprint with the one OpenVPN publishes, replace `keys/openvpn-release.asc` and `signingKeyFingerprint` in the same change, and say so in the pull request.

session-manager-plugin:

1. Resolve the tag to its commit: `git ls-remote https://github.com/aws/session-manager-plugin.git 'refs/tags/<tag>*'`. For an annotated tag take the line ending in `^{}`, which is the commit.
2. Put the tag, version and the 40-character commit in `pins.json`.
3. Run the fetch; it fetches that commit and fails if git does not return it.

OpenSSL and Go: put the version, URL and the SHA-256 published by the project in `pins.json`.

After any change, run the fetch for both arches, rebuild, and read the diff of the upstream release.

## Build and order

```sh
native/vpn-engine/build.sh --arch arm64 [--sign-identity "Developer ID Application: ..." [--keychain PATH]]
```

The build does not take a signing identity. It runs fetched source code, so the release workflow builds it in its own job (`vpn-engine`): no environment, no secrets, a read-only token, and a different VM from the one that signs. That job packs `dist/<arch>/{vpn,ssm}` with `engine-archive.sh pack` and publishes the tar's SHA-256 as a job output. The signing job (`macos`) downloads the tar, runs `engine-archive.sh unpack`, which refuses a hash mismatch, anything but an uncompressed tar (bsdtar would also read mtree, whose `contents=` copies files from the signing machine) and any entry other than the two plain binaries, and then runs `build.sh --arch <arch> --sign-only --sign-identity ...`, which runs only `codesign` and the cdhash export. `--no-fetch` reuses sources an earlier `node scripts/vpn-engine.ts fetch` verified. `verify-binary.sh` is the check the signing job runs on the packaged copy of each binary.

Output goes to `dist/<arch>/`:

- `vpn/openvpn`, `ssm/session-manager-plugin`
- `engine-cdhash.env` with `AHRENA_VPN_ENGINE_CDHASH` and `AHRENA_SSM_PLUGIN_CDHASH` (after `--sign-only`)
- `dist/sources/`: the exact tarballs, `patches/`, `SHA256SUMS` and `build-scripts/` (the recipe, `verify-binary.sh`, `pins.json`, this README, the signing key and the fetch code it runs), attached to the release for GPL compliance. The publish job does not trust that folder: `engine-sources.sh assemble` takes only the OpenVPN and OpenSSL tarballs from it, checks each against `pins.json` of the checkout, fetches the plugin again from its pinned commit, and copies the patches, pins and build scripts from the checkout

Order: the engine is built and signed first. Then the helper (`native/vpn-helper`) is built; its `build.rs` reads `AHRENA_VPN_ENGINE_CDHASH` from `dist/<arch>/engine-cdhash.env`. The packager signs the rest of the app and leaves the engine paths alone (`scripts/ahrena-sign-macos.ts`), so the cdhash published at engine-build time is the one inside the final app. The cdhash depends on the Developer ID designated requirement, so an ad hoc signature gives a different value.

The helper build needs both `AHRENA_VPN_ENGINE_CDHASH` (from this recipe, per arch) and `AHRENA_VPN_CLIENT_CDHASH` (from the helper's own client binary, per arch). The release job exports the first to later steps and stops before packaging if `native/vpn-helper` exists and the second is unset.

The engine is signed with the hardened runtime, a fixed identifier and no entitlements.

## OpenSSL

Linked statically (`no-shared no-module no-dso no-engine`). `--openssldir` is `/Library/Application Support/technology.ahrena.code/vpn/ssl`, a root-owned path. The helper also sets `OPENSSL_CONF=/dev/null` at spawn. `otool -L` on the result lists only `/usr/lib` and `/System/Library` libraries; `build.sh` fails the build otherwise (`assert_system_libs_only`), and the release job checks the packaged copy again.

## Patches

`patches/*.patch` are applied in name order with `-p1` to the pristine OpenVPN tree. To add one, write the header comment explaining why, number it after the last, and the build applies it. Patched source ships in the GPL source assets.

### Password length (#447)

OpenVPN 2.6.24 does not accept the AWS Client VPN SAML `CRV1` answer (up to 16 KiB) through the management interface. It drops it silently at four limits:

| Limit                               | Stock | Patched |
| ----------------------------------- | ----- | ------- |
| `USER_PASS_LEN` (`misc.h`)          | 128   | 20480   |
| management line buffer (`manage.c`) | 1024  | 32768   |
| `OPTION_PARM_SIZE` (`options.h`)    | 256   | 32768   |
| `TLS_CHANNEL_BUF_SIZE` (`common.h`) | 2048  | 32768   |

`0001-saml-sized-auth-buffers.patch` raises them. The helper strips `auth-federate`, so the engine does not parse it.
