# Ahrena Code

An independent, unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), originally developed by T3 Tools, Inc. and its contributors. Ahrena maintains this distribution and its own adaptations.

**Unofficial. Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.**

This repository preserves the upstream history and MIT copyright notice. Ahrena publishes its own stable releases on [GitHub Releases](https://github.com/ahrenatechnology/ahrena-code/releases).

## Attribution and Ahrena changes

The coding-agent interface, provider integrations, remote capabilities and other inherited functionality originate in T3 Code. The original copyright, MIT license and Git authorship history remain intact. Ahrena branding does not transfer authorship of that work.

Ahrena-specific work includes its distribution identity, account-setting adaptations, and agent coordination and chat-organization additions. Changes and their authors are recorded in Git; a feature appearing in this fork is not, by itself, an Ahrena contribution.

## Licensing

Ahrena's original contributions for which it holds the necessary licensing rights are available under [Apache License 2.0](LICENSE-APACHE-2.0). Inherited T3 Code remains under the [original MIT License](LICENSE). Both licenses apply to their respective portions of the combined source, not as alternatives for the whole repository. Existing grants, third-party notices, trademarks, attribution, and upstream Git history are preserved. See [NOTICE](NOTICE) for the scope and contribution policy.

T3-hosted services and third-party integrations retain their own ownership and terms. This fork does not operate the official T3 websites, packages or app-store listings.

## Fork structure

- `main`: Ahrena changes on top of upstream.
- `upstream-main`: unmodified upstream snapshot.
- Local `origin`: this private repository.
- Local `upstream`: public T3 source; pushing is disabled in the working clone.

Pinned upstream: `29426f3f6a003d84adc4535ff454b03b7d3dc406`, fetched 2026-12-08.

No credentials, account state, databases, or previous spike adapters are included.

## Releases

Most inherited T3 release workflows are guarded to the upstream repository. [Release channels](docs/operations/release-channels.md) lists which release types Ahrena supports today and which are backlog to adapt.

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

See [upstream documentation](docs/README.md), [upstream MIT license](LICENSE), [Ahrena Apache 2.0 license](LICENSE-APACHE-2.0), [license scope and attribution](NOTICE), and [upstream trademark policy](TRADEMARK.md).
