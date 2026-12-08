# Ahrena Code release candidate

The Ahrena fork reuses `scripts/build-desktop-artifact.ts` and the upstream CI dependency setup. Its entry point is `.github/workflows/ahrena-release.yml`. The upstream release workflow is restricted to pingdotgg/t3code and must not be enabled unchanged: it includes upstream npm, hosted web and relay publication.

## Scope

Manual macOS arm64 candidate, version `0.1.16-rc.1` (proposed, not tagged). The workflow uploads a signed DMG and SHA256SUMS as a CI artifact. It does not publish a GitHub release, tag, npm package, website, or update feed. Merge/publication remains a separate action after validation.

## Prerequisites

Configure the `release` GitHub environment with secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE`, and variable `APPLE_TEAM_ID`. The Developer ID certificate and provisioning profile must belong to Ahrena and cover bundle identifier `technology.ahrena.code`, including entitlements enabled by the upstream packager. Do not reuse the T3 bundle identity.

The workflow fails before building when prerequisites are missing, then checks codesign, Gatekeeper assessment and notarization stapling after packaging. Never downgrade a failed signed candidate to an unsigned release.

## Validation and promotion

1. Review and merge the candidate workflow and selected application changes through PR; run required CI on that exact commit.
2. Dispatch Ahrena Code release candidate with the explicit RC version.
3. Test the resulting DMG on a clean account: launch, microphone permission, native account access, citation dictation, agent shelf and restart with retained data.
4. Validate upgrade behavior against a disposable copy of existing app state. Never test migrations on the only copy of user data.
5. Approve distribution and updater manifest publication separately. This candidate workflow intentionally does not implement stable promotion.

## Current evidence, 2026-12-08

The local app has an ad hoc signature, `technology.ahrena.code` identifier and no TeamIdentifier. `security find-identity -v -p codesigning` returned zero valid identities. Repository secret/variable listings returned no entries. Environment-scoped credentials were not inspected. Repeated Keychain prompts are plausible with changing ad hoc builds, but the exact dialog has not been captured; packaging alone is not proof that prompts are resolved.

The independent application icon is `ahrena/brand/app-icon.svg`, exported by `node scripts/export-ahrena-app-icon.ts`. Console assets remain unchanged. Existing in-app compact branding remains unchanged to avoid duplicating the word Code beside the app title.
