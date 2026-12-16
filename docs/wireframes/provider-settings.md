# Wireframe: Provider settings view (Settings > Provedores)

Issue: #259. Layer: wireframe (first layer of the outside-in stack).
Status: **approved** by Fernando (design owner) on 2026-12-15, with the decisions in [Approval](#approval).

This wireframe fixes structure, states and flow. It does not fix colour, type or motion: those stay the app's own. UI text is pt-BR (it is what the person reads); identifiers and this prose are English. Setting values (`opus`, `on-request`, `workspace-write`) are the provider's own and are shown as the provider writes them.

## Where it lives

`Settings > Providers` (`ProviderSettingsPanel`, nav label `Provedores`) is already per environment: device tabs at the top pick the environment, the left list holds one row per provider instance (`ProviderInstanceCard`, `mode="list"`), and the right pane is the editor of the selected instance (`mode="editor"`: Runtime, Environment, Models). That editor edits what the app stores for the instance. It does not show what the provider itself resolves from its own files and env vars. This wireframe adds that, in one new view per provider instance.

What changes against today:

1. Each list row gets a `Ver configurações` text button. The editor header gets the same button and a badge naming the environment.
2. The button opens a side sheet with the provider's effective settings on that environment, each with value and source, editable or read-only.
3. Nothing else in the panel moves.

### Why a side sheet

- It is a read-mostly reference the person opens, checks and closes. The list and the environment tabs stay visible behind it, so the environment context is never lost.
- The right pane is already taken by the instance editor; replacing it would hide the form this view complements.
- A modal dialog is centred and hides the list; a new route is heavier than a view that has no state of its own to link to.
- `components/ui/sheet.tsx` exists (`side="right"`), so no new primitive. Width is `ui/sheet.tsx`'s own for `side="right"`; no size override. Escape or `[x]` closes it and focus returns to the `Ver configurações` button that opened it.

## Legend

```text
[ Texto ]      button
[Este Mac]     badge naming the environment (the environment's own label)
[x]            close
░░░░           loading placeholder (skeleton)
--             "não lido" / "não exposto": no value to show
chave: nome    the identifier the value is read from (file key, env var or app setting), muted
```

Source labels (second line of every row, always shown):

| Label on screen               | Meaning                                                                   | Who can change it                                                                  |
| ----------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `Arquivo · <path>`            | The provider's own config file on that environment                        | Read-only                                                                          |
| `Variável de ambiente (host)` | Set in the host's own environment                                         | Read-only, but an app setting overrides it                                         |
| `Ajuste do app`               | Stored by Ahrena Code in the provider instance config of that environment | Editable                                                                           |
| `Padrão do provedor`          | Not set anywhere; the provider's built-in default                         | Read-only, unless the setting is app-owned; then `[ Definir ]` sets an app setting |
| `Fonte desconhecida`          | The provider does not expose it                                           | Read-only                                                                          |

## Anatomy of the view

```text
Configurações de Claude                  [x]   title: driver name
Ambiente  [Este Mac]                           environment named, always
Lido às 14:02                [ Atualizar ]     when it was read, re-read button
────────────────────────────────────────
Modelo                              opus       label, effective value
Arquivo · ~/.claude/settings.json   somente leitura   source, then who may change it
chave: model                                   identifier (file and env sources)
...
────────────────────────────────────────
Ajuste do app vale mais que ...                footer: the precedence rule
```

Rules that apply to every state:

- The environment is named in the header, always, with the environment's own label. It is chosen outside the view: by the device tab the sheet was opened from. The view has no environment switcher (decision 3). Switching tab closes the sheet.
- Every row has label, effective value, source and either `[ Editar ]` or `somente leitura`. No row has a value without a source.
- Effective means what the provider will use on that environment: an app setting wins over an environment variable, which wins over a file, which wins over the provider default. The footer says so in one line.
- A setting the provider does not expose is never guessed: it shows `não exposto pelo provedor`, source `Fonte desconhecida`, read-only.
- Row order follows the issue: model, reasoning effort, context window, auto-compaction, permissions, then the rest.
- A value the app cannot show in full (a long argument string) truncates with the full text in the tooltip; labels wrap, they do not truncate.
- Secrets are never shown: an env var marked sensitive shows `definido, valor oculto` and no value (reuses `RedactedSensitiveText`).
- Same permission gate as the editor: if the session has limited permissions (`readOnly`), every row is read-only (State 11).
- While a re-read is in flight, the last values stay on screen; no spinner replaces them.

## The panel: entry point and environment badge

Settings > Provedores, Este Mac tab, Claude selected. New: `Ver configurações` on every list row and in the editor header, and the badge `[Este Mac]` in the editor header. List rows do not repeat the badge: every row in a tab shares the tab's environment.

```text
┌────────────────────────────────────────────────────────────────────────────────────────────────────┐
│ Configurações > Provedores                                                                         │
├────────────────────────────────────────────────────────────────────────────────────────────────────┤
│ [ Este Mac ]  [ workstation (SSH) ]                                      [ Atualizar status ]      │
├───────────────────────────────┬────────────────────────────────────────────────────────────────────┤
│ ● Claude            2.1.x    [on]│ Claude                [Este Mac]  2.1.x  [ Ver configurações ] [lixeira]│
│   Pronto                      │                                                                    │
│   [ Ver configurações ]       │ Execução                                                           │
│ ──────────────────────────────│   Caminho do binário ................................  claude      │
│ ● Codex             0.12.x   [on]│   Compactação automática após .......................  300000      │
│   Pronto                      │   ...                                                              │
│   [ Ver configurações ]       │                                                                    │
│ ──────────────────────────────│ Ambiente                                                           │
│ ○ Kiro              1.4.x    [on]│   Variáveis de ambiente do provedor ...                            │
│   Pronto                      │                                                                    │
│   [ Ver configurações ]       │ Modelos                                                            │
│ ──────────────────────────────│   ...                                                              │
│ + Adicionar provedor          │                                                                    │
│                               │                                                                    │
└───────────────────────────────┴────────────────────────────────────────────────────────────────────┘
```

Opening the button on a row that is not selected opens the sheet for that row and leaves the selection as it was.

## What the wireframe assumes the app can read and write

This is the assumption behind each `[ Editar ]` and `somente leitura` drawn below, to be confirmed against the code at the state layer. The full table for all six providers (acceptance criterion 1) is a doc, not a screen, and is not drawn here.

| Provider                   | Setting                                                                                              | Lives in                                                         | App reads | App writes        |
| -------------------------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------- | ----------------- |
| Claude                     | model, effort, permission mode                                                                       | `~/.claude/settings.json`                                        | yes       | no                |
| Claude                     | context window                                                                                       | derived from the model                                           | yes       | no                |
| Claude                     | auto-compaction                                                                                      | `autoCompactWindow` (app) over `CLAUDE_CODE_AUTO_COMPACT_WINDOW` | yes       | yes (app setting) |
| Claude                     | idle compaction, launch arguments                                                                    | app instance config                                              | yes       | yes               |
| Codex                      | model, `model_reasoning_effort`, `approval_policy`, `sandbox_mode`, `model_auto_compact_token_limit` | `~/.codex/config.toml`                                           | yes       | no                |
| Codex                      | context window                                                                                       | derived from the model                                           | yes       | no                |
| Codex, Kiro                | binary path, launch arguments                                                                        | app instance config                                              | yes       | yes               |
| Kiro, Cursor, OpenCode, Pi | model, effort, window, compaction, permissions                                                       | not exposed                                                      | no        | no                |

The app never edits a provider's own files in this design (decision 1). The file keys named on screen (`model`, `effortLevel`, `permissions.defaultMode`) are the ones this wireframe assumes; the state layer verifies each against the provider before they are shown.

## State 1: Claude on Este Mac, populated

Rows from three sources at once: file (read-only), provider default (read-only), app setting (editable). Auto-compaction is the app's `autoCompactWindow`, which the app passes to Claude as `CLAUDE_CODE_AUTO_COMPACT_WINDOW`.

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [Este Mac]                                         │
│ Lido às 14:02                                  [ Atualizar ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Modelo                                                  opus │
│ Arquivo · ~/.claude/settings.json            somente leitura │
│ chave: model                                                 │
│                                                              │
│ Esforço de raciocínio                                   alto │
│ Arquivo · ~/.claude/settings.json            somente leitura │
│ chave: effortLevel                                           │
│                                                              │
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                   300.000 tokens │
│ Ajuste do app                                     [ Editar ] │
│ chave: autoCompactWindow                                     │
│                                                              │
│ Compactar conversas ociosas                        ao voltar │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
│                                                              │
│ Modo de permissão                                acceptEdits │
│ Arquivo · ~/.claude/settings.json            somente leitura │
│ chave: permissions.defaultMode                               │
│                                                              │
│ Argumentos de inicialização                         --chrome │
│ Ajuste do app                                     [ Editar ] │
│ chave: launchArgs                                            │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## State 2: Claude on workstation (SSH), different effective values

Same provider, same sheet, the other environment tab. Different model, effort, permission mode and compaction point. Auto-compaction here comes from the host's own environment variable, so its source is `Variável de ambiente (host)`; it is still editable because an app setting overrides it. Launch arguments are unset, so the action is `[ Definir ]`.

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [workstation (SSH)]                                │
│ Lido às 14:03                                  [ Atualizar ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Modelo                                                sonnet │
│ Arquivo · ~/.claude/settings.json            somente leitura │
│ chave: model                                                 │
│                                                              │
│ Esforço de raciocínio                                  médio │
│ Arquivo · ~/.claude/settings.json            somente leitura │
│ chave: effortLevel                                           │
│                                                              │
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                   400.000 tokens │
│ Variável de ambiente (host)                       [ Editar ] │
│ chave: CLAUDE_CODE_AUTO_COMPACT_WINDOW                       │
│                                                              │
│ Compactar conversas ociosas                            nunca │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
│                                                              │
│ Modo de permissão                                    default │
│ Padrão do provedor                           somente leitura │
│                                                              │
│ Argumentos de inicialização                           nenhum │
│ Ajuste do app                                    [ Definir ] │
│ chave: launchArgs                                            │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

Editing a row whose value comes from the host variable saves an app setting; the variable itself is untouched. After saving, the source reads `Ajuste do app` (State 8).

## State 3: Codex on Este Mac

Everything the provider keeps in `config.toml` is read-only; only the binary path, which is the app's own setting, is editable.

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Codex                                   [x] │
│ Ambiente  [Este Mac]                                         │
│ Lido às 14:02                                  [ Atualizar ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Modelo                                           gpt-5-codex │
│ Arquivo · ~/.codex/config.toml               somente leitura │
│ chave: model                                                 │
│                                                              │
│ Esforço de raciocínio                                   high │
│ Arquivo · ~/.codex/config.toml               somente leitura │
│ chave: model_reasoning_effort                                │
│                                                              │
│ Janela de contexto                               272k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Limite de compactação automática              200.000 tokens │
│ Arquivo · ~/.codex/config.toml               somente leitura │
│ chave: model_auto_compact_token_limit                        │
│                                                              │
│ Política de aprovação                             on-request │
│ Arquivo · ~/.codex/config.toml               somente leitura │
│ chave: approval_policy                                       │
│                                                              │
│ Modo de sandbox                              workspace-write │
│ Arquivo · ~/.codex/config.toml               somente leitura │
│ chave: sandbox_mode                                          │
│                                                              │
│ Caminho do binário                                     codex │
│ Ajuste do app                                     [ Editar ] │
│ chave: binaryPath                                            │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## State 4: partial config (Kiro)

Kiro exposes none of the provider settings, so they say so and stay read-only. The two app settings are still known and editable. The row for the context window explains why (Kiro reports a percentage only, as in the Thread Details wireframe, #249). Cursor, OpenCode and Pi use this same layout until they expose more.

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Kiro                                    [x] │
│ Ambiente  [Este Mac]                                         │
│ Lido às 14:02                                  [ Atualizar ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Modelo                             não exposto pelo provedor │
│ Fonte desconhecida                           somente leitura │
│                                                              │
│ Esforço de raciocínio              não exposto pelo provedor │
│ Fonte desconhecida                           somente leitura │
│                                                              │
│ Janela de contexto                 não exposto pelo provedor │
│ Fonte desconhecida                           somente leitura │
│                                                              │
│ O Kiro informa só a porcentagem de uso, sem o tamanho.       │
│                                                              │
│ Compactação automática             não exposto pelo provedor │
│ Fonte desconhecida                           somente leitura │
│                                                              │
│ Modo de permissão                  não exposto pelo provedor │
│ Fonte desconhecida                           somente leitura │
│                                                              │
│ Caminho do binário                                  kiro-cli │
│ Ajuste do app                                     [ Editar ] │
│ chave: binaryPath                                            │
│                                                              │
│ Argumentos de inicialização                           nenhum │
│ Ajuste do app                                    [ Definir ] │
│ chave: launchArgs                                            │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## State 5: loading

Opening the sheet starts the read on the selected environment. The header (title and environment) is known at once; only the rows are placeholders. The region is `aria-live="polite"`.

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [Este Mac]                                         │
│ Lendo a configuração de Este Mac...                          │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ░░░░░░░░░░                                    ░░░░░░░░░░░░░░ │
│ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░                                 │
│                                                              │
│ ░░░░░░░░░░░░░░░░░░                                  ░░░░░░░░ │
│ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░                                 │
│                                                              │
│ ░░░░░░░░░░░░░░                                  ░░░░░░░░░░░░ │
│ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░                                 │
│                                                              │
│ ░░░░░░░░░░░░░░░░░░░░░░░░                        ░░░░░░░░░░░░ │
│ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░                                 │
│                                                              │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## State 6: error, environment unreachable

The SSH environment cannot be reached, so nothing can be read. The header keeps the environment name and says `sem conexão`. No values, no edit. Retry goes back to State 5. This reuses the panel's own unavailable wording (`EnvironmentUnavailablePlaceholder`), where the existing English says "device" (decision 4).

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [workstation (SSH)]  sem conexão                   │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│                                                              │
│ Não foi possível conectar a workstation (SSH).               │
│ A configuração é lida no ambiente, por isso nenhum valor     │
│ é exibido.                                                   │
│                                                              │
│ ▸ Detalhes                                                   │
│     Tempo esgotado ao conectar por SSH.                      │
│                                                              │
│ [ Tentar novamente ]  [ Fechar ]                             │
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

If an earlier read of this environment succeeded in this session and the connection then drops, the sheet keeps those values, marks them `desatualizado`, disables every edit and offers retry:

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [workstation (SSH)]  sem conexão                   │
│ Última leitura às 14:03                 [ Tentar novamente ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Modelo                                                sonnet │
│ Arquivo · ~/.claude/settings.json              desatualizado │
│ chave: model                                                 │
│                                                              │
│ Compactação automática após                   400.000 tokens │
│ Variável de ambiente (host)          [ Editar ] (desativado) │
│ chave: CLAUDE_CODE_AUTO_COMPACT_WINDOW                       │
│ ...                                                          │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Sem conexão: valores da última leitura, edição desativada.   │
└──────────────────────────────────────────────────────────────┘
```

## State 7: error, a source cannot be read

The environment answers but one source fails (a file is missing permission, or is not valid). Only the rows that depend on it change: they show `não lido` where the value would be. Rows from other sources stay. A notice at the top names the file and offers retry. A file that simply does not exist is not an error: its rows fall back to the default (State 9).

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [workstation (SSH)]                                │
│ Lido às 14:03                                  [ Atualizar ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Não foi possível ler ~/.claude/settings.json em workstation  │
│ (SSH): permissão negada. [ Tentar novamente ]                │
│                                                              │
│ Modelo                                                    -- │
│ Arquivo · ~/.claude/settings.json                   não lido │
│ chave: model                                                 │
│                                                              │
│ Esforço de raciocínio                                     -- │
│ Arquivo · ~/.claude/settings.json                   não lido │
│ chave: effortLevel                                           │
│                                                              │
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                   400.000 tokens │
│ Variável de ambiente (host)                       [ Editar ] │
│ chave: CLAUDE_CODE_AUTO_COMPACT_WINDOW                       │
│                                                              │
│ Modo de permissão                                         -- │
│ Arquivo · ~/.claude/settings.json                   não lido │
│ chave: permissions.defaultMode                               │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## State 8: edit flow, one editable field

Row `Compactação automática após` on Este Mac. Edit opens in place, one row at a time; opening another row's edit while one is open asks nothing and keeps the draft of the first until `Cancelar`. Only the middle of the sheet is drawn (the rows before and after are context).

8a. Editing. Input with the unit, the rule, `Salvar`, `Cancelar`, and `Restaurar padrão` (removes the app setting, so the value falls back to the variable, file or default):

```text
┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                                  │
│ [ 300000                      ] tokens                       │
│ Entre 100.000 e 1.000.000. Vazio usa o padrão do Claude.     │
│ [ Salvar ]  [ Cancelar ]                [ Restaurar padrão ] │
│                                                              │
│ Compactar conversas ociosas                        ao voltar │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
└┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘
```

8b. Invalid value. Message under the input, `Salvar` disabled. The rule is the contract's own pattern for `autoCompactWindow` (100.000 to 1.000.000 tokens; empty means default):

```text
┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                                  │
│ [ 50000                       ] tokens                       │
│ Use um número entre 100.000 e 1.000.000.                     │
│ [ Salvar ] (desativado)  [ Cancelar ]   [ Restaurar padrão ] │
│                                                              │
│ Compactar conversas ociosas                        ao voltar │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
└┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘
```

8c. Saving. Input and buttons disabled, status announced:

```text
┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                                  │
│ [ 350000 (bloqueado)          ] tokens                       │
│ Salvando em Este Mac...                                      │
│ [ Salvar ] (desativado)  [ Cancelar ] (desativado)           │
│                                                              │
│ Compactar conversas ociosas                        ao voltar │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
└┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘
```

8d. Saved. The row shows the new effective value, source `Ajuste do app`, and a one-line confirmation that stays until the next edit or until the sheet closes. It says it applies to new conversations, since the value is passed when a session starts:

```text
┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                   350.000 tokens │
│ Ajuste do app                                     [ Editar ] │
│ chave: autoCompactWindow                                     │
│ Salvo. Vale para novas conversas em Este Mac.                │
│                                                              │
│ Compactar conversas ociosas                        ao voltar │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
└┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘
```

8e. Save failed. The input keeps what the person typed, the previous value is stated as still in effect, nothing else changes. `Tentar novamente` re-sends (back to 8c); `Cancelar` drops the draft:

```text
┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐
│ Janela de contexto                               200k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Compactação automática após                                  │
│ [ 350000                      ] tokens                       │
│ Não foi possível salvar em Este Mac. O valor anterior        │
│ (300.000) continua em vigor.                                 │
│ [ Tentar novamente ]  [ Cancelar ]                           │
│                                                              │
│ Compactar conversas ociosas                        ao voltar │
│ Ajuste do app                                     [ Editar ] │
│ chave: idleCompaction                                        │
└┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘
```

## State 9: empty, nothing configured

A provider with no config file and no app settings. The sheet is not blank: it says so once, then shows every row at its provider default. Rows whose default is unknown say `padrão do provedor` instead of a value. Editable rows read `[ Definir ]`.

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Codex                                   [x] │
│ Ambiente  [Este Mac]                                         │
│ Lido às 14:02                                  [ Atualizar ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Nada configurado neste ambiente. Os valores abaixo são       │
│ os padrões do provedor.                                      │
│                                                              │
│ Modelo                                    padrão do provedor │
│ Padrão do provedor                           somente leitura │
│                                                              │
│ Esforço de raciocínio                     padrão do provedor │
│ Padrão do provedor                           somente leitura │
│                                                              │
│ Janela de contexto                               272k tokens │
│ Padrão do provedor (por modelo)              somente leitura │
│                                                              │
│ Limite de compactação automática          padrão do provedor │
│ Padrão do provedor                           somente leitura │
│                                                              │
│ Política de aprovação                     padrão do provedor │
│ Padrão do provedor                           somente leitura │
│                                                              │
│ Modo de sandbox                           padrão do provedor │
│ Padrão do provedor                           somente leitura │
│                                                              │
│ Caminho do binário                           codex (do PATH) │
│ Padrão do provedor                               [ Definir ] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## State 10: environment badge when there is one environment

With only the local environment the tabs show one tab; the sheet still names it (`[Este Mac]`). The badge is never dropped because the name is part of acceptance criterion 3.

## State 11: limited permissions

Same gate as the editor (`readOnly`, notice `Permissões limitadas`). Every row is read-only, `[ Editar ]` becomes `somente leitura`, and the notice names the environment:

```text
┌──────────────────────────────────────────────────────────────┐
│ Configurações de Claude                                  [x] │
│ Ambiente  [workstation (SSH)]                                │
│ Permissões limitadas: esta sessão pode ver as configurações de│
│ workstation (SSH), mas não alterá-las.                       │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Compactação automática após                   400.000 tokens │
│ Variável de ambiente (host)                  somente leitura │
│ chave: CLAUDE_CODE_AUTO_COMPACT_WINDOW                       │
│ ...                                                          │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Ajuste do app vale mais que variável de ambiente e arquivo.  │
└──────────────────────────────────────────────────────────────┘
```

## Flow

1. Person opens Settings > Provedores. The tab is an environment (`Este Mac` or `workstation (SSH)`). The list shows the instances of that environment.
2. Person clicks `Ver configurações` on a row (or in the editor header). The sheet opens on the right with the environment named: State 5.
3. The read finishes:
   - values for the provider: State 1, 2, 3 or 4;
   - nothing configured: State 9;
   - environment unreachable: State 6;
   - one source unreadable: State 7.
4. In State 6 or 7, `Tentar novamente` or `Atualizar` goes back to State 5.
5. On an editable row, `[ Editar ]` goes to 8a. Valid and `Salvar`: 8c, then 8d or 8e. 8e `Tentar novamente` goes back to 8c.
6. Escape or `[x]` closes the sheet; focus returns to the button that opened it. Switching the environment tab closes it.

The read happens when the sheet opens and on `Atualizar`; not on every render and not on a timer.

## Design questions, decided

1. Provider files stay read-only. Model, effort and permissions are shown, never written.
2. The compaction point (`autoCompactWindow`) is editable in the sheet and in the editor's Execution section. Both edit the same existing field through the existing `serverUpdateSettings` / `providerInstanceMutation` upsert. No new storage.
3. No environment selector. The environment is the tab the sheet was opened from, named at the top.
4. Names: `ambiente` in the new view; the environments' own labels (`Este Mac`, `workstation (SSH)`).
5. Precedence: the one-line footer stays; per-provider precedence is not spelled out.
6. Entry point: a button on every list row and in the editor header.
7. Keys: the `chave:` line is shown, muted.
8. Location: `docs/wireframes/` is the folder for wireframes.

Also decided: `launchArgs` rows carry no value from the backend by design; the UI binds them to the value the client already has in its settings payload. A not-exposed row shows `não exposto pelo provedor`.

## Design system mapping

The mockup (https://claude.ai/artifact/U4phsxGqYmzDidAy3ouJkj) is for structure and states only; it was not drawn in this app's design system. The implementation uses only components that exist in `apps/web/src/components/ui` and the current Settings > Providers patterns.

| Wireframe element                                                  | Existing component or pattern                                                                                                                                                                         |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Side sheet, `side="right"`, close `[x]`, Escape, focus return      | `ui/sheet.tsx`                                                                                                                                                                                        |
| Sheet header: title, `Ambiente` line, `Lido às`                    | `SheetHeader`, `SheetTitle`, `SheetDescription` in `ui/sheet.tsx` (the only `SheetDescription` in the sheet)                                                                                          |
| `[ Atualizar ]` re-read                                            | `ui/button.tsx` in the sheet header                                                                                                                                                                   |
| Row group (the setting rows, in the issue's order)                 | `SettingsSection` (`components/settings/settingsLayout.tsx`)                                                                                                                                          |
| Setting row: label, effective value, source line, muted `chave:`   | `SettingsRow` (same file): label in `title`, source and `chave:` lines in `description`. Locator contract: the row keeps `data-slot="settings-row"` and its label stays the exact text of its `title` |
| Row state: `somente leitura`, `desatualizado`, `não lido`          | `SettingsRow` `status`                                                                                                                                                                                |
| Row action: `[ Editar ]`, `[ Definir ]`                            | `SettingsRow` `control`, holding a `ui/button.tsx`                                                                                                                                                    |
| Precedence footer                                                  | Plain `<p className="text-xs text-muted-foreground">`, as `SettingsSection` renders its description; not a `SheetDescription`                                                                         |
| `Ver configurações` button (list row, editor header)               | `ui/button.tsx` inside `ProviderInstanceCard` (`mode="list"` and `mode="editor"`)                                                                                                                     |
| Environment badge `[Este Mac]`                                     | `ui/badge.tsx`                                                                                                                                                                                        |
| Loading rows (State 5)                                             | `ui/skeleton.tsx`                                                                                                                                                                                     |
| Unreachable, unreadable source, limited permissions, stale notices | `ui/alert.tsx`; the unreachable wording reuses `EnvironmentUnavailablePlaceholder`                                                                                                                    |
| Compaction point input with unit and range hint (State 8)          | `ui/number-field.tsx` or `ui/input.tsx`, as `ProviderSettingsForm` renders `autoCompactWindow`                                                                                                        |
| Idle compaction control                                            | `ui/select.tsx`, as `ProviderSettingsForm` renders `idleCompaction`                                                                                                                                   |
| Launch arguments, binary path inputs                               | `ui/input.tsx` in `ProviderSettingsForm`                                                                                                                                                              |
| Full text of a truncated value                                     | `ui/tooltip.tsx`                                                                                                                                                                                      |
| Sensitive value (`definido, valor oculto`)                         | `RedactedSensitiveText`                                                                                                                                                                               |
| `Detalhes` disclosure on the error                                 | `ui/collapsible.tsx`                                                                                                                                                                                  |
| Row separators                                                     | `ui/separator.tsx`                                                                                                                                                                                    |
| Save, edit, restore actions                                        | `ui/button.tsx`; the save mutation is the editor's own (`providerInstanceMutation` upsert)                                                                                                            |

## Approval

Approved by Fernando, design owner, on 2026-12-15, with these binding decisions:

1. Provider files are read-only. Model, effort and permissions are shown read-only. Only app-owned values are editable: Claude `autoCompactWindow`, `idleCompaction`, `launchArgs`, and each instance's app-owned `binaryPath` where the backend marks it editable.
2. The compaction point is editable in the sheet and in the editor's Execution section; both edit the same existing field through the existing `serverUpdateSettings` / `providerInstanceMutation` upsert. No new storage.
3. No environment selector in the sheet. The environment is the tab it was opened from (`Este Mac` or `workstation (SSH)`), named at the top.
4. Questions 4 to 8 take the proposals written for them (see above).
5. Sensitive rows show `definido, valor oculto`; not-exposed rows show `não exposto pelo provedor`.
6. The implementation uses only existing components (Design system mapping above).
