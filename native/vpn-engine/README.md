# vpn-engine

Build recipe for the macOS binaries Ahrena Code bundles for its VPN feature:

| Binary                   | Source                                                         | Packaged at                                     | Signing identifier                  |
| ------------------------ | -------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------- |
| `openvpn`                | OpenVPN 2.6.x, OpenSSL 3.x LTS linked statically               | `Contents/Resources/vpn/openvpn`                | `technology.ahrena.code.openvpn`    |
| `session-manager-plugin` | `aws/session-manager-plugin`, built with a pinned Go toolchain | `Contents/Resources/ssm/session-manager-plugin` | `technology.ahrena.code.ssm-plugin` |

Only macOS arm64 and x64 are covered. Each arch is built natively on a runner of that arch; there is no cross-compiling.

## Pins

`pins.json` holds every source URL, version and SHA-256. A download whose hash differs from the pin fails the build and the file is deleted. To update a pin, change the version, URL and checksum together, rebuild, and read the diff of the upstream release.

OpenVPN stays on the 2.6 line. On 2.7 the allowlisted `dns` directive runs a dns-updown handler.

## Build and order

```sh
native/vpn-engine/build.sh --arch arm64 [--sign-identity "Developer ID Application: ..." [--keychain PATH]]
```

Output goes to `dist/<arch>/`:

- `vpn/openvpn`, `ssm/session-manager-plugin`
- `engine-cdhash.env` with `AHRENA_VPN_ENGINE_CDHASH` and `AHRENA_SSM_PLUGIN_CDHASH` (only when signing)
- `dist/sources/`: the exact tarballs, `pins.json`, `patches/` and `SHA256SUMS`, attached to the release for GPL compliance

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
