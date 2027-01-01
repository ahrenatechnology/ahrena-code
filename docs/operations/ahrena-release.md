# Ahrena Code release candidate

The Ahrena fork reuses `scripts/build-desktop-artifact.ts` and the upstream CI dependency setup. Its entry point is `.github/workflows/ahrena-release.yml`. The upstream release workflow is restricted to pingdotgg/t3code and must not be enabled unchanged: it includes upstream npm, hosted web and relay publication.

## Scope

Manual candidates built only from `main`: macOS arm64/x64 signed DMGs, Linux arm64/x64 AppImage and DEB packages plus portable server archives, and Windows arm64/x64 unsigned installers. Every lane uploads SHA256SUMS with its artifacts. Windows signing is not configured and must not be described as verified. The default run only builds candidates. Explicit `publish=true` adds the final promotion job after every build lane succeeds: it verifies all eight desktop/CLI payload manifests, merges updater feeds, creates a draft release on the approved SHA, uploads and downloads the exact bytes for verification, then publishes `v0.MINOR.PATCH` and its updater assets. The npm launcher is published after it, by its own job, only when the `NPM_PUBLISH` switch is on (see [npm launcher](#npm-launcher)). After this workflow succeeds, the separate Ahrena downloads site workflow reads published stable GitHub releases, verifies installer digests against SHA256SUMS, and redeploys the landing and version history. The site catalog is generated during deployment; do not update docs/site/releases.json manually for each release. Candidate-only runs leave the published version unchanged. If catalog verification fails, the existing Pages deployment remains live.

## Official cuts and cadence

Official Ahrena Code cuts are produced by this repository's CI/CD release workflow from reviewed `main`. Local builds are validation evidence only and must not be promoted as official release artifacts. While major is zero, small reviewed changes may receive frequent cuts; frequency does not waive CI, review, signing, notarization, data-preservation checks or publication approval.

The operator approves the version and full source SHA before dispatch. The workflow requires `expected_sha`, rejects a moved or unprotected main, requires successful push CI for that exact commit and refuses an existing version tag or release. All build lanes depend on this gate. Each artifact bundle contains `RELEASE_MANIFEST.json` with version, commit, workflow run/attempt, platform, architecture, sizes and SHA256 values. Checksums and updater SHA512 values are recorded from final bytes after notarization; stale DMG differential blockmaps are omitted.

## Version policy

Stable cuts, including local review candidates, use numeric `0.MINOR.PATCH` versions with no prerelease or build suffixes. The only suffix allowed is the nightly one, `0.MINOR.PATCH-nightly.YYYYMMDD.N`, and only the nightly channel below produces it; never type it into a stable dispatch, which rejects it. Candidate status belongs in the approval record, not in the version. Keep the major at zero until an explicit future decision authorizes 1.0. Increment MINOR and reset PATCH to zero for new functionality; increment PATCH for fixes only. A numeric version does not authorize stable promotion, publication or installation.

Before choosing a version, inspect both installed runtimes, published releases and tags. Advance the existing numeric sequence; do not reset it because the release list is empty. For example, after `0.1.19-ahrena-integrated`, a fixes-only cut is `0.1.20`; a cut adding functionality is `0.2.0`. Never reuse a published version for different bytes.

Use the same numeric value in staged package manifests, desktop build version, CLI archive version, artifact filenames and updater manifests. A separately approved release tag is `v0.MINOR.PATCH` on the exact built source commit. Do not create a tag or publish an updater feed during preparation. Regenerate artifacts and checksums when changing the version; renaming an existing signed archive is insufficient. Keep installed legacy versions available for rollback.

## Nightly channel

The same workflow cuts nightlies on T3's model. A schedule checks every 30 minutes; a nightly is due when `main` has commits since the last nightly, at least six hours have passed since it was published, and push CI on that exact `main` commit is green (a tick that finds CI still running skips and the next one retries). A manual dispatch with `channel=nightly` applies the same checks and fails instead of skipping on red or unfinished CI. The version is resolved, never typed: the minor after the newest published stable (never below a nightly already shipped), the UTC date and the run number, so after `0.15.0` the line is `0.16.0-nightly.YYYYMMDD.N`. A manual nightly can set the base with `-f nightly_base=X.Y.Z`: it must be numeric, above the newest published stable and not below the newest shipped nightly's base, and a stable dispatch rejects it. Scheduled runs then stay on that base, because they never go below a shipped nightly, until a stable at or above it ships. Use it to start the `0.16.0` line before `0.15.0` is published.

A nightly runs every stable lane (signed and notarized macOS, Linux, Windows and the Linux CLI archives that remote servers update from) and the same `release` environment, and always publishes. It is a GitHub pre-release that is never marked latest, so `latest*.yml` and the latest stable release stay as they were. Its updater feeds are `nightly-mac.yml`, `nightly.yml` (Windows), `nightly-linux.yml` and `nightly-linux-arm64.yml`, which a desktop app on the `nightly` channel reads. The `update-feed` job then points the `update-feed` release's `nightly.json` at the new tag, because the updater reads that pointer before `releases.atom`. Do not delete the `update-feed` release. The macOS app of a nightly is `Ahrena Code (Nightly).app`.

```sh
gh workflow run ahrena-release.yml --repo ahrenatechnology/ahrena-code --ref main -f channel=nightly
```

**Pause.** Set the repository variable `PAUSE_NIGHTLY` to `true` (`gh variable set PAUSE_NIGHTLY --body true`); scheduled runs then end in the preflight without building. A manual `channel=nightly` dispatch still runs. Delete the variable or set it to `false` to resume.

**Promote.** From 0.16.0, a stable is a nightly that users already ran. Pick the nightly to promote, read the commit it shipped (`gh release view vX.Y.Z-nightly.YYYYMMDD.N --json targetCommitish`), and cut stable `X.Y.Z` from that exact commit with the stable runbook below. The stable gate still requires `main` to point at `expected_sha` when the run starts, so promote while `main` is on that commit; promoting an older nightly commit needs a reviewed change to that gate first.

## npm launcher

The npm package is `@ahrena/code`, with bin `ahrena`; it downloads the CLI archive of its own version from the GitHub release. In a publishing run, the `npm-launcher` job packs `ahrena-code.tgz` with `scripts/build-npm-launcher.ts` in a job with no environment and a read-only token, and `npm-publish` publishes it once the GitHub release job succeeded. `npm-publish` runs in the `release` environment with `id-token: write` and no npm token: the registry trusts this workflow through npm trusted publishing, which needs npm 11.5.1 or newer, and adds provenance. A nightly publishes with dist-tag `nightly` and a stable with `latest`, always `--access public`. A version already on npm is skipped with a notice, so a rerun after a partial failure is safe.

**Switch.** Both jobs run only when the repository variable `NPM_PUBLISH` is `true`. Without it the GitHub release publishes as before and npm is left alone.

**First setup, once.** A trusted publisher can only be configured on a package that exists, so Fernando publishes a placeholder by hand from a local build: `node scripts/build-npm-launcher.ts --version 0.16.0-nightly.0 --output-dir npm-packages`, then `npm publish npm-packages/ahrena-code.tgz --access public --tag nightly`. Then, on npmjs.com, in the package's trusted publisher settings, add GitHub Actions with organization `ahrenatechnology`, repository `ahrena-code`, workflow `ahrena-release.yml`, environment `release`, allowed action `npm publish`. A new trusted publisher expires if it is not used within 2 days, so right after configuring it set `NPM_PUBLISH=true` (`gh variable set NPM_PUBLISH --body true`) and dispatch a nightly. It is working when `npm view @ahrena/code dist-tags` shows `nightly` at that nightly's version.

## Prerequisites

Configure the `release` GitHub environment with secrets `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE`, and variable `APPLE_TEAM_ID`. The Developer ID certificate and provisioning profile must belong to Ahrena and cover bundle identifier `technology.ahrena.code`, including entitlements enabled by the upstream packager. Do not reuse the T3 bundle identity.

The workflow fails before building when prerequisites are missing, then checks codesign, Gatekeeper assessment and notarization stapling after packaging. Never downgrade a failed signed candidate to an unsigned release.

Never update the installed app in place. Do not copy a build, a bundle or `app.asar` into `/Applications/Ahrena Code*.app` or `~/Applications`, and do not re-sign it there: the developer is usually running it, and only the official release and its updater change it. A build without `--build-version` is a local Dev build (`Ahrena Code (Dev)`, bundle id `technology.ahrena.code.dev`) with its own Electron profile, single-instance lock and `~/.ahrena-code-dev` home, so it starts beside an open installed app. The packager removes it from its output folder when the run ends and refuses an output inside an Applications folder; pass `--keep-stage` to keep the staged app in the OS temp folder and run it from there. Prefer `dev:desktop`, which keeps worktree state in `<worktree>/.t3/userdata`, or the clean-account DMG test below. A copy outside `/Applications` does not register the VPN helper or connect the VPN; test the VPN with the released app. The packager signs by default on macOS and rejects an explicit unsigned build. Keep `technology.ahrena.code` and the Ahrena Developer ID team stable across releases. Never sign with `codesign --sign -`: ad hoc signatures identify each build by its hash and macOS forgets microphone consent when that hash changes. Migrating an existing ad hoc install to Developer ID may require consent once more; subsequent correctly signed updates retain that identity.

## Validation and promotion

1. Review and merge the candidate workflow and selected application changes through PR; run required CI on that exact commit.
2. After explicit candidate-run approval, dispatch Ahrena Code release candidate on `main` with the numeric version and full reviewed `expected_sha`. A moved main requires a fresh review; do not update the SHA merely to bypass the gate.
3. Test the resulting DMG on a clean account: launch, microphone permission, native account access, citation dictation, agent shelf and restart with retained data.
4. Validate upgrade behavior against a disposable copy of existing app state. Never test migrations on the only copy of user data.
5. Approve the integrated source SHA and publication before selecting `publish=true`. A candidate-only run does not publish; a publication run still executes every build and verification gate.

## Small-cut runbook

1. Select a reviewed change set on main and choose `0.MINOR.PATCH` from its scope. Inspect installed versions, tags and published releases first. Keep unapproved work out of the change set.
2. Confirm the push CI for the full reviewed main SHA is successful. Confirm the `release` environment, signing secrets and Apple team variable are configured and accessible; do not alter protection rules to make a run pass.
3. Obtain explicit approval for that candidate run. Then use Actions → **Ahrena Code release candidate** → **Run workflow**, branch `main`, inputs `version` and `expected_sha`. Equivalent CLI, with the approved SHA supplied literally:

   ```sh
   gh workflow run ahrena-release.yml --repo ahrenatechnology/ahrena-code --ref main -f version=0.2.0 -f expected_sha=FULL_REVIEWED_MAIN_SHA
   ```

4. Follow the resulting run, verify every required lane, and download its artifacts by run ID. Match each `RELEASE_MANIFEST.json` to the approved SHA and check `SHA256SUMS`. Inspect macOS codesign/Gatekeeper/stapler results. Windows remains unsigned until signing is explicitly configured.
5. Exercise the CI-built packages with isolated data, then record the visual/device acceptance and rollback decision. A local package is not a substitute if any CI lane failed.
6. For an explicitly approved official cut, pass `-f publish=true` with the approved version/SHA. The publish job has `contents: write` only in the protected `release` environment; build jobs remain read-only. It consumes artifacts from that same CI run, checks provenance/version/SHA256, merges macOS/Windows architectures using the existing manifest library, and verifies updater SHA512 values. The draft release is uploaded without replacing assets, downloaded again and checked against the local trusted SHA256SUMS before becoming visible/latest. The final tag must point to the approved SHA.
7. A failure after draft creation leaves a draft for inspection. Do not delete it, overwrite assets or rerun publication blindly: the unused-version gate deliberately rejects a partial existing release/tag. Inspect the recorded run, draft assets and expected hashes, then obtain a specific recovery decision. No installation is triggered by publication.

For recovery, first inspect the failed run ID, its source SHA, `gh release view v0.MINOR.PATCH --json isDraft,targetCommitish,assets`, and the tag ref. Download the original CI artifacts by that run ID and verify every existing draft asset against their recorded hashes. A reviewed recovery job may upload only missing assets from that same run, then repeat the full remote-byte verification before publishing. Do not rebuild missing bytes under the same version, use upload clobbering, delete/recreate a published version, or force-move a published tag. If original artifacts cannot be recovered or the version was already published, stop and plan a new numeric version. Recovery publication must also run in CI/CD; local commands are for inspection only.

The `release` environment permits only protected branches; the workflow additionally requires `main`. Only main was protected when the environment was configured. Do not enable bypasses or change branch protections to publish. Keep the existing repository signing secrets and Apple team configuration; never print their values.

## Current evidence, 2026-12-08

Apple team `93MX2NV4T7` now has a Developer ID Application certificate and the `Ahrena Code Developer ID` profile for `technology.ahrena.code`. Repository secrets now contain the signing certificate/password, App Store Connect team API key/IDs and profile. A read-only notarytool history request authenticated successfully. No credential contents are stored in this repository.

Local-only signing does not claim any webcredentials domain when Clerk and RP domains are absent. Touch ID keychain access is enabled only when authorized by the profile; browser passkeys require separate Apple authorization and are not enabled by this profile. Associated Domains capability alone does not establish a working website association.

Packaged signing must fail closed (`forceCodeSigning`) and the resulting archive must pass codesign, Gatekeeper and stapler checks. A successful packager exit is not sufficient. Repeated Keychain prompts have not yet been validated as resolved.

The independent application icon is `ahrena/brand/app-icon.svg`, exported by `node scripts/export-ahrena-app-icon.ts`. Console assets remain unchanged. Existing in-app compact branding remains unchanged to avoid duplicating the word Code beside the app title.
