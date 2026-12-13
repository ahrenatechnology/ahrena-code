# Ahrena Code release candidate

The Ahrena fork reuses `scripts/build-desktop-artifact.ts` and the upstream CI dependency setup. Its entry point is `.github/workflows/ahrena-release.yml`. The upstream release workflow is restricted to pingdotgg/t3code and must not be enabled unchanged: it includes upstream npm, hosted web and relay publication.

## Scope

Manual candidates built only from `main`: macOS arm64/x64 signed DMGs, Linux arm64/x64 AppImage and DEB packages plus portable server archives, and Windows arm64/x64 unsigned installers. Every lane uploads SHA256SUMS with its artifacts. Windows signing is not configured and must not be described as verified. It does not publish a GitHub release, tag, npm package, website, or update feed. Publishing candidates requires successful CI and artifact verification; stable promotion remains separate.

## Version policy

All Ahrena Code cuts, including local review candidates, use numeric `0.MINOR.PATCH` versions with no prerelease or build suffixes. Candidate status belongs in the approval record, not in the version. Keep the major at zero until an explicit future decision authorizes 1.0. Increment MINOR and reset PATCH to zero for new functionality; increment PATCH for fixes only. A numeric version does not authorize stable promotion, publication or installation.

Before choosing a version, inspect both installed runtimes, published releases and tags. Advance the existing numeric sequence; do not reset it because the release list is empty. For example, after `0.1.19-ahrena-integrated`, a fixes-only cut is `0.1.20`; a cut adding functionality is `0.2.0`. Never reuse a published version for different bytes.

Use the same numeric value in staged package manifests, desktop build version, CLI archive version, artifact filenames and updater manifests. A separately approved release tag is `v0.MINOR.PATCH` on the exact built source commit. Do not create a tag or publish an updater feed during preparation. Regenerate artifacts and checksums when changing the version; renaming an existing signed archive is insufficient. Keep installed legacy versions available for rollback.

## Prerequisites

Configure the `release` GitHub environment with secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE`, and variable `APPLE_TEAM_ID`. The Developer ID certificate and provisioning profile must belong to Ahrena and cover bundle identifier `technology.ahrena.code`, including entitlements enabled by the upstream packager. Do not reuse the T3 bundle identity.

The workflow fails before building when prerequisites are missing, then checks codesign, Gatekeeper assessment and notarization stapling after packaging. Never downgrade a failed signed candidate to an unsigned release.

Local macOS updates follow the same signing requirements. The packager enables signing by default on macOS and rejects an explicit unsigned build. Keep `technology.ahrena.code` and the Ahrena Developer ID team stable across updates, including when replacing only `app.asar`: sign the complete bundle again with the same identity. Do not finish a local update with `codesign --sign -`; ad hoc signatures identify each build by its hash and macOS forgets microphone consent when that hash changes. Use `dev:desktop` for unsigned development, separate from the installed app. Migrating an existing ad hoc install to Developer ID may require consent once more; subsequent correctly signed updates retain that identity.

## Validation and promotion

1. Review and merge the candidate workflow and selected application changes through PR; run required CI on that exact commit.
2. Dispatch Ahrena Code release candidate with the explicit numeric version.
3. Test the resulting DMG on a clean account: launch, microphone permission, native account access, citation dictation, agent shelf and restart with retained data.
4. Validate upgrade behavior against a disposable copy of existing app state. Never test migrations on the only copy of user data.
5. Approve distribution and updater manifest publication separately. This candidate workflow intentionally does not implement stable promotion.

## Current evidence, 2026-12-08

Apple team `93MX2NV4T7` now has a Developer ID Application certificate and the `Ahrena Code Developer ID` profile for `technology.ahrena.code`. Repository secrets now contain the signing certificate/password, App Store Connect team API key/IDs and profile. A read-only notarytool history request authenticated successfully. No credential contents are stored in this repository.

Local-only signing does not claim any webcredentials domain when Clerk and RP domains are absent. Touch ID keychain access is enabled only when authorized by the profile; browser passkeys require separate Apple authorization and are not enabled by this profile. Associated Domains capability alone does not establish a working website association.

Packaged signing must fail closed (`forceCodeSigning`) and the resulting archive must pass codesign, Gatekeeper and stapler checks. A successful packager exit is not sufficient. Repeated Keychain prompts have not yet been validated as resolved.

The independent application icon is `ahrena/brand/app-icon.svg`, exported by `node scripts/export-ahrena-app-icon.ts`. Console assets remain unchanged. Existing in-app compact branding remains unchanged to avoid duplicating the word Code beside the app title.
