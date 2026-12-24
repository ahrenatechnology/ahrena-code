<!--
Read CONTRIBUTING.md before opening a PR. Review capacity is limited, and meeting
the requirements does not guarantee review or merging. Solve one underlying problem.
The same requirements apply to drafts. Draft status does not defer triage or closure.
Use a conventional commit title in plain language, such as "fix(web): new threads no longer spike CPU".
-->

## Problem

<!-- Explain the problem in a sentence or two. Include expected behavior and
reproduction steps or environment where relevant. -->

## Change

<!-- Explain how this fixes the problem. If it spans components or clients,
explain why those changes are needed for the same fix. Split independent fixes. -->

## Scope

<!-- External contributions must be bug fixes. Feature PRs must be submitted by an
Ahrena Code maintainer. State which category applies. Link the bug issue or
explain why a small, obvious fix needs no issue. Maintainers verify scope during review. -->

## Providers

<!-- Required when the change touches a provider-named file or behaves differently per provider.
Say which providers the change covers. For each provider it leaves out, say why that provider
cannot support it and link the follow-up issue, e.g. "Codex: not supported, no hook API (#123)".
See docs/internals/03_providers.md#capability-parity-across-providers. -->

## Verification

<!-- Describe the focused tests or manual checks you ran and the observed results
for the changed behavior. Ephemeral repro output or before/after captures satisfy
verification when a narrow fix does not warrant a permanent CI test ("Tests kept: none"
is fine). State anything you could not check. "Tests pass" alone is insufficient;
broad repo-wide checks are not required.

For UI changes, include clear before/after screenshots. Include a short recording
when motion, timing, transitions, or interaction details are needed to demonstrate
the change. Upload evidence to GitHub and embed or link it here. Never commit PR-only assets. -->

<!-- If you used an agent, end with the model and harness that did the work. -->
