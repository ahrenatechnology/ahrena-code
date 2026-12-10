# Ahrena Code

A private, independent shadow fork of [Ahrena Code](https://github.com/pingdotgg/t3code), with Ahrena branding and clearer account settings.

**Unofficial. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**

This repository preserves the upstream history and MIT copyright notice. A local macOS test build applies Ahrena branding. No public Ahrena release is available yet.

## Fork structure

- `main`: Ahrena changes on top of upstream.
- `upstream-main`: unmodified upstream snapshot.
- Local `origin`: this private repository.
- Local `upstream`: public T3 source; pushing is disabled in the working clone.

Pinned upstream: `29426f3f6a003d84adc4535ff454b03b7d3dc406`, fetched 2026-12-08.

GitHub Actions are disabled until inherited workflows and publishing destinations are reviewed. No credentials, account state, databases, or previous spike adapters are included.

## Direction

Preserve ALL T3 functionality: navigation, chat, tools, providers, account settings, Git, worktrees, MCP, skills, approvals, scheduling, remote access, and supported surfaces. No reduced edition, removed controls, or hidden features. Apply Ahrena identity and make AI account configuration easier to find. The initial visual proposal is in [ahrena/design](ahrena/design/). The design files remain illustrative previews. The local desktop build now applies the name, icons, stock palette and account labels to the original components.

Tauri migration and further account-continuity experiments remain separate work; this clean fork retains upstream runtime behavior.

## Updating from upstream

```sh
git fetch upstream main
git switch upstream-main
git merge --ff-only upstream/main
git push origin upstream-main
git switch -c chore/sync-upstream main
git merge upstream-main
```

Review conflicts and run focused checks before merging into `main`. Do not mirror-push all refs or tags. Keep branding changes small and separate from provider implementation.

See [upstream documentation](docs/README.md), [MIT license](LICENSE), and [upstream trademark policy](TRADEMARK.md).
