# Contributing to Ahrena Code

External contributions are welcome for bug fixes. New features are reserved for repository maintainers.

## Contribution scope

- External pull requests must fix a reproducible bug, regression, or performance defect. Describe the expected and actual behavior, and link an existing issue when available.
- Feature pull requests must be submitted by an Ahrena Code maintainer. Renaming a feature as a bug fix does not change its scope.
- Maintainers classify contributions during review. External feature pull requests are not eligible for merge; proposals can be discussed in an issue first.
- Search existing issues and pull requests before starting. Keep each pull request focused on one problem.

## Merge requirements

All changes to `main`, including maintainer changes, require a pull request, resolved review discussions, a successful GitHub Actions `Check` result, and a successful `argos/verdict` status on the pull request's current commit. The branch must be up to date with `main`. Approval does not replace passing CI, and passing CI does not replace review.

Two rulesets enforce this. `Protect main` blocks direct pushes, force pushes, and branch deletion, and requires `Check` on an up-to-date branch; no bypass actors are configured. `Main approval for non-admins` requires `argos/verdict` and resolved review threads; repository admins can bypass it, only when merging a pull request.

Argos's approval is a required status check, not a required approving review. Argos publishes its verdict as the `argos/verdict` commit status on the commit it reviewed, `success` only for an approval, and not as a GitHub review, so a required review could only be met by bypassing the ruleset. A status belongs to one commit: any new push, including an update from `main`, leaves the new head without a verdict until Argos reviews it again. The status is posted with a maintainer's token rather than by the Argos GitHub App, so the check cannot be pinned to the app, and anyone who can write commit statuses could set it; today that is only the repository admin, who can already bypass the ruleset. Pinning the check to the app, once Argos publishes through it, is tracked in #386.

## Verification

Describe focused tests and their actual results, including any limitations. For visible changes, attach before-and-after evidence to the pull request rather than committing review-only assets. Follow `AGENTS.md` for repository development commands and checks. If an agent assisted, identify the model and harness used.

Ahrena Code is an independent fork of T3 Code. See the [NOTICE](NOTICE), [upstream MIT license](LICENSE), [Apache 2.0 license](LICENSE-APACHE-2.0), and [upstream trademark policy](TRADEMARK.md) for attribution and redistribution terms.

## Contribution licensing

By submitting original material for inclusion, you agree to license that material under Apache-2.0, unless explicitly agreed otherwise with the maintainer. Submit only material you have the right to contribute. Preserve the original licensing and attribution of inherited T3 Code (MIT) and third-party material. If your contribution includes code or assets under other terms, identify their sources and licenses before merge. Previously granted licenses are not revoked.

## Automated review and merge

Argos must approve the exact current commit, through the `argos/verdict` status described under Merge requirements. A comment, an incomplete review, provider failure, or a stale approval does not qualify. Maintainer feature PRs can use automatic merge once Argos publishes its verdict through the GitHub App (#386): until then the automatic merge workflow, which waits for the app's approving review, holds every pull request, and approved pull requests are merged by hand. External bug fixes additionally need the `triage:bugfix` label applied by a maintainer.

Sensitive paths, including authentication, permissions, credentials, migrations, release/signing, dependencies and workflows, require a human maintainer approval for the current commit. Automatic merge also requires the GitHub Actions `Check` gate and all branch rules to pass. The merge request is pinned to the reviewed commit.

The GitHub App supplies the reviewer identity. Its installation alone does not run the review. Claude-to-Codex fallback belongs to the Argos execution service, not to the Ahrena Code chat or this merge workflow. A missing execution service leaves PRs waiting for review.
