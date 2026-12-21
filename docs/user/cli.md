# CLI reference (`t3`)

The `t3` command runs and manages Ahrena Code servers, background services, remote access, threads, workflows, and diagnostics. Run `ahrena --help` or `ahrena <command> --help` for full flags.

See [Install Ahrena Code](./install.md#command-line) for installation (`curl -fsSL https://raw.githubusercontent.com/ahrenatechnology/ahrena-code/main/scripts/install.sh | sh`, `irm https://raw.githubusercontent.com/ahrenatechnology/ahrena-code/main/scripts/install.ps1 | iex`, or `npx ahrena-code@latest`).

## Running and connecting

| Command                          | Description                                                                                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `ahrena [path]` / `ahrena start` | Start a foreground server and open the web app (optionally in a project directory).                                                  |
| `ahrena serve`                   | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                         |
| `ahrena app [path]`              | Open a directory as a project/thread in the running desktop app.                                                                     |
| `ahrena up`                      | Interactive setup for remote access (Ahrena Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `ahrena connect`                 | Manage Ahrena Connect (`ahrena connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                 |
| `ahrena status`                  | Show how other devices can reach this host (`--json`).                                                                               |
| `ahrena pair`                    | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                        |

## Background service and updates

| Command                               | Description                                                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ahrena service`                      | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md). |
| `ahrena update [version]`             | Update `t3` and the service (`--channel nightly`, `--allow-downgrade`, `--yes`).                                                                    |
| `ahrena install` / `ahrena uninstall` | Install or remove the `t3` launcher and background service (keeps `~/.t3/userdata`).                                                                |

## Threads, projects, and workflows

| Command           | Description                                                                                                                                                                                                       |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ahrena thread`   | Script threads on the host (`start`, `send`, `show`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-ahrena-thread). |
| `ahrena project`  | Manage projects on the host (e.g. `ahrena project add <path> --track <folder>`).                                                                                                                                  |
| `ahrena workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                            |

## Environments, auth, themes, and policy

| Command              | Description                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ahrena environment` | Name this environment on every device (`ahrena environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `ahrena auth`        | Manage pairing codes, sessions, and Ahrena Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                |
| `ahrena theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                       |
| `ahrena policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`).                                                 |

## Diagnostics and maintenance

| Command                | Description                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ahrena doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`); names a settings file it cannot read. |
| `ahrena browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `ahrena browser open`  | Open a URL in the thread's built-in browser or the default browser; Linux terminals use it as `BROWSER`.   |
| `ahrena trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `ahrena triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the Ahrena Code triage playbook.           |
| `ahrena feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
