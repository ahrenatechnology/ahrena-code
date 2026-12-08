# Contributing to Ahrena Code

External contributions are welcome for bug fixes. New features are reserved for repository maintainers.

## Contribution scope

- External pull requests must fix a reproducible bug, regression, or performance defect. Describe the expected and actual behavior, and link an existing issue when available.
- Feature pull requests must be submitted by an Ahrena Code maintainer. Renaming a feature as a bug fix does not change its scope.
- Maintainers classify contributions during review. External feature pull requests are not eligible for merge; proposals can be discussed in an issue first.
- Search existing issues and pull requests before starting. Keep each pull request focused on one problem.

## Merge requirements

All changes to `main`, including maintainer changes, require a pull request, at least one approving review, resolved review discussions, and a successful GitHub Actions `Check` result. The branch must be up to date with `main`. New commits dismiss stale approvals.

Direct pushes, force pushes, and branch deletion are blocked by the active `Protect main` ruleset. No bypass actors are configured. Approval does not replace passing CI, and passing CI does not replace review.

## Verification

Describe focused tests and their actual results, including any limitations. For visible changes, attach before-and-after evidence to the pull request rather than committing review-only assets. Follow `AGENTS.md` for repository development commands and checks. If an agent assisted, identify the model and harness used.

Ahrena Code is an independent fork of T3 Code. See the README, LICENSE, and upstream trademark notices for attribution and redistribution terms.

## Automated review and merge

Argos must publish an approving review for the exact current commit. A comment, an incomplete review, provider failure, or a stale approval does not qualify. Maintainer feature PRs can use automatic merge. External bug fixes additionally need the `triage:bugfix` label applied by a maintainer.

Sensitive paths, including authentication, permissions, credentials, migrations, release/signing, dependencies and workflows, require a human maintainer approval for the current commit. Automatic merge also requires the GitHub Actions `Check` gate and all branch rules to pass. The merge request is pinned to the reviewed commit.

The GitHub App supplies the reviewer identity. Its installation alone does not run the review. Claude-to-Codex fallback belongs to the Argos execution service, not to the Ahrena Code chat or this merge workflow. A missing execution service leaves PRs waiting for review.
