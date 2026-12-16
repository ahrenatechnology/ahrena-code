# Provider settings map

Where each provider keeps the settings that decide how it behaves, and what Ahrena Code can read and change. The provider settings view shows the effective value of each setting for the environment you open it on (this device or an SSH host), with the source it came from.

Ahrena Code reads a provider's own files and never writes them. The only settings you can change here are the ones Ahrena Code stores itself, in the provider instance's settings. Anything marked **unverified** was not confirmed against the provider's shipped schema or Ahrena Code's own code; treat it as a best reading, not a promise.

## Which value wins

For a setting that has several sources, the first one that sets it wins:

1. The Ahrena Code setting for that provider instance.
2. An environment variable: first the `env` block of the provider's settings file, then the instance's own environment variables (Ahrena Code stores them with the instance and passes them over the host's), then the host's environment. An instance variable shows as an Ahrena Code setting named after the variable, and is changed in the instance's environment, not in this view.
3. The provider's settings file.
4. The provider's built-in default.

Two Claude settings have more than one source in the view: auto-compaction (all four steps) and "Compact idle threads" (the instance setting, then the app-wide mode). Only the compaction variables `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `DISABLE_AUTO_COMPACT` and `DISABLE_COMPACT` are read from an instance's environment; any other variable is never read or shown. A compaction variable marked sensitive or stored as a secret shows as set in the instance, without its value, and the host's variable of that name is not read; because its value is hidden, the view cannot tell whether a hidden `DISABLE_*` variable turns compaction off. For Claude, the model and the reasoning effort can also come from sources the app does not read: `ANTHROPIC_MODEL`, `CLAUDE_CODE_EFFORT_LEVEL`, launch arguments such as `--effort`, and the `maxEffortLevel` cap. A running thread can therefore differ from what the view shows for those two. Everything else comes from one place.

## Claude

Settings file: `settings.json` in `CLAUDE_CONFIG_DIR`, or in `~/.claude` when that is not set (a custom home path on the instance takes its place).

| Setting               | Where it lives                                                                                                                                                                                                                                                                                                                                                                                                  | App reads      | App writes                |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------- |
| Model                 | `model` in `settings.json` (the view does not read `ANTHROPIC_MODEL` or launch arguments, which a running thread can use instead)                                                                                                                                                                                                                                                                               | Yes            | No                        |
| Reasoning effort      | `effortLevel` in `settings.json` (`low`, `medium`, `high`, `xhigh`); not read: `CLAUDE_CODE_EFFORT_LEVEL`, `--effort` and the `maxEffortLevel` cap                                                                                                                                                                                                                                                              | Yes            | No                        |
| Context window        | Provider default, by model                                                                                                                                                                                                                                                                                                                                                                                      | No value shown | No                        |
| Auto-compaction point | App setting `autoCompactWindow`, then `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (`env` block of `settings.json`, then the instance's environment, then host; one from the instance's environment is not editable here), then `modelSettings.<model>.autoCompactWindow` (`<model>` is the `model` set in `settings.json`, without a `[1m]` suffix) and `autoCompactWindow` in `settings.json`, then the provider default | Yes            | Yes, the app setting only |
| Auto-compaction off   | `DISABLE_AUTO_COMPACT` or `DISABLE_COMPACT` (`env` block, then the instance's environment, then host), or `autoCompactEnabled: false` in `settings.json`; it beats the app setting                                                                                                                                                                                                                              | Yes            | No                        |
| Permission mode       | `permissions.defaultMode` in `settings.json`                                                                                                                                                                                                                                                                                                                                                                    | Yes            | No                        |
| Compact idle threads  | App setting `idleCompaction` of the instance; while it is unset or `default`, the app-wide mode (Providers > Advanced), shown as that mode                                                                                                                                                                                                                                                                      | Yes            | Yes                       |
| Launch arguments      | App setting `launchArgs`                                                                                                                                                                                                                                                                                                                                                                                        | Yes            | Yes                       |
| Binary path           | App setting `binaryPath`                                                                                                                                                                                                                                                                                                                                                                                        | Yes            | Yes                       |

Not read: project-level settings files (`.claude/settings.json`, `.claude/settings.local.json`) and `--settings` in launch arguments, because the view shows the environment, not a project. A thread running in a project can therefore see a different compaction point. Managed policy settings are unverified.

## Codex

Settings file: `config.toml` in the Codex home (the instance's home path, else `~/.codex`). Only top-level keys are read, not `[profiles.*]`.

| Setting                           | Where it lives                                             | App reads | App writes |
| --------------------------------- | ---------------------------------------------------------- | --------- | ---------- |
| Model                             | `model`                                                    | Yes       | No         |
| Reasoning effort                  | `model_reasoning_effort`                                   | Yes       | No         |
| Context window                    | `model_context_window`, else the provider default by model | Yes       | No         |
| Auto-compaction limit             | `model_auto_compact_token_limit`                           | Yes       | No         |
| Permission mode (approval policy) | `approval_policy`; the granular object form is not shown   | Yes       | No         |
| Sandbox mode                      | `sandbox_mode`                                             | Yes       | No         |
| Binary path                       | App setting `binaryPath`                                   | Yes       | Yes        |
| Launch arguments                  | App setting `launchArgs`                                   | Yes       | Yes        |

Environment overrides of these keys, and configuration layers other than the user `config.toml` (managed or project configuration), are unverified and not read.

## Kiro

| Setting                                                                   | Where it lives           | App reads | App writes |
| ------------------------------------------------------------------------- | ------------------------ | --------- | ---------- |
| Model, reasoning effort, context window, auto-compaction, permission mode | Not exposed              | No        | No         |
| Binary path                                                               | App setting `binaryPath` | Yes       | Yes        |

Kiro's own configuration (under `~/.kiro`) is not read by the app for these settings. Whether Kiro stores any of them in a file the app could read is unverified.

## Cursor

| Setting                                                                   | Where it lives | App reads | App writes |
| ------------------------------------------------------------------------- | -------------- | --------- | ---------- |
| Model, reasoning effort, context window, auto-compaction, permission mode | Not exposed    | No        | No         |

The Cursor instance has no editable setting that applies today. Its stored binary path and API endpoint are leftovers from an older version of the integration and are not shown.

## OpenCode

| Setting                                                                   | Where it lives           | App reads | App writes |
| ------------------------------------------------------------------------- | ------------------------ | --------- | ---------- |
| Model, reasoning effort, context window, auto-compaction, permission mode | Not exposed              | No        | No         |
| Binary path                                                               | App setting `binaryPath` | Yes       | Yes        |

The server URL and server password are app settings too, but they are not shown here: the password is a credential and the URL can carry one. OpenCode's own configuration file is unverified.

## Pi

| Setting                                                                   | Where it lives           | App reads | App writes |
| ------------------------------------------------------------------------- | ------------------------ | --------- | ---------- |
| Model, reasoning effort, context window, auto-compaction, permission mode | Not exposed              | No        | No         |
| Binary path                                                               | App setting `binaryPath` | Yes       | Yes        |
| Launch arguments                                                          | App setting `launchArgs` | Yes       | Yes        |

Pi's own settings under `PI_CODING_AGENT_DIR` are unverified and not read.

## Other providers

Every other provider is treated like Kiro: its model, reasoning effort, context window, auto-compaction and permission mode are not exposed, and no app setting is listed until someone confirms one.

## What is never shown

Only the settings in these tables are read. Credentials, API keys, the rest of a settings file and the host's environment are never returned. Launch arguments are shown as "set in the app" and are edited where they already are in the instance settings. The view never echoes their text, because they can carry credentials, proxy logins or inline settings.
