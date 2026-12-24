# Wireframe: Ahrena memory (Settings > Integrations)

Issue: #699, part of #430. Round 1. **Approved by Fernando on 2026-12-23 (São Paulo)**,
subject to the Ahrena Code design system. Use the shared SettingsSection and
SettingsRow layout, native UI controls, Settings navigation and search.

## Future access to memory screens

Reserve the section header as the entry point for the future memory side panel
(#431). Once available, “Abrir memória” will open that panel for the selected
environment and closing it will return focus to the trigger. Until then omit
the trigger entirely. This layer adds no panel, embedded page or iframe.

Web and desktop share the Settings view. The sketches show proposed pt-BR copy.
Braces mark values supplied by the active environment. These are display states,
with no assumptions about transport, field names or a running service.

## Entry and scope

Add **Integrations** after Environments in Connections. Propose a distinct
`/settings/services` destination for this entry and the Settings search result
**Ahrena memory**. Searching for memory or restarts focuses the section.
Keep the legacy mapping in `settingsSearch.ts` and the existing route stub:
`/settings/integrations` still opens `/settings/browser`. Browser stays under Agents.
Keep the existing ways to open Settings and go back. No new shortcut or mobile screen.

```text
Configurações                    Integrações
[ Buscar nas configurações ]     Ambiente: {nome do ambiente ativo}

Conexões                         Memória do Ahrena
  Ambientes                      As alterações valem para todos os clientes
> Integrações                    conectados a este ambiente.
  Acesso
                                 Estado                 Em execução
                                 Reinícios              {contagem}
                                 [Reiniciar] [Desligar]

                                 Desligar mantém os dados salvos.
```

Use the Settings environment selection for local and remote connections, including
relay and tunnel. Never default a remote action to the desktop host. On narrow
windows use the existing single-pane navigation and stack the controls in reading
order. Keep the environment name visible above the section.

## What replaces the status and actions

Keep the section heading and environment in place. Each row below describes the
whole variable area. Show the reported restart count wherever available, including
zero. Use “Indisponível” for an unknown count. Never infer a reset, time window or
increment from a click.

| Situation                          | Visible content                                                                                | Available actions               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------- |
| No active environment              | Selecione um ambiente para consultar a memória.                                                | Abrir Ambientes                 |
| Reading status                     | Consultando a memória…                                                                         | None                            |
| Environment reports no integration | A memória do Ahrena não está disponível neste ambiente.                                        | Atualizar                       |
| Disconnected or read failed        | Não foi possível consultar a memória deste ambiente.                                           | Tentar novamente (read only)    |
| Running                            | Em execução · Reinícios {contagem}                                                             | Reiniciar, Desligar             |
| Failed while enabled               | Falha · Reinícios {contagem} · Motivo {descrição segura}                                       | Reiniciar, Desligar             |
| Intentionally off                  | Desligada · Reinícios {contagem} · Os dados salvos foram mantidos.                             | Reativar                        |
| Starting or changing               | Iniciando… / Reiniciando… / Desligando… / Reativando… · Reinícios {última contagem confirmada} | No repeat or conflicting action |
| Outcome unknown after interruption | Não foi possível confirmar o resultado. Consulte o estado antes de tentar de novo.             | Consultar estado                |

Show only a sanitized, user-facing reason. If unavailable, show “Motivo indisponível.”
Never render raw errors, logs, paths, credentials or stack traces, including in
tooltips and accessibility text. A failed status read cannot establish service failure.

## Actions and recovery

- **Reiniciar** → “Reiniciando…” → read the confirmed state and count. Show
  “Em execução” only when confirmed. A failed service stays actionable with its reason.
- **Desligar** → “Desligando…” → “Desligada” with **Reativar** in place of both
  controls. Keep the data retention explanation visible before and after the action.
- **Reativar** → “Reativando…” → confirmed running or failed state. Use the same
  saved data. No erase, reinstall or reset action appears in this flow.
- On explicit rejection, show “Não foi possível {ação} a memória.” with a safe
  explanation if available. Refresh status and offer only actions valid for the
  confirmed state. On uncertain outcome, retry the read only. Never replay a mutation.
- Switching environments clears the prior count, reason and pending feedback
  immediately. Load the new target independently. A late response cannot update it.
  Reopening the page or reconnecting reads current state, including changes from
  another client.

## Permissions, accessibility and localization

Until access is known, withhold actions. Without read access show only “Você não
tem permissão para consultar a memória neste ambiente.” in the section. With read
access alone, show status and “Somente leitura. Você não tem permissão para alterar
a memória.” Keep refresh available. For partial access offer only permitted actions.
On permission loss re-evaluate the view and remove any newly restricted details.

Use a named section, paired status and count labels, and keyboard-operable buttons.
Announce progress and completion politely, errors once as alerts. Keep focus on
the initiating control while busy. When it disappears, move focus to Reativar
after shutdown or Reiniciar after activation, falling back to the section heading
when access changes. Text conveys every state independently of color.

Use the shared web translation catalog for desktop and web, including search terms,
accessible names and feedback. English source labels include “Integrations”,
“Ahrena memory”, “Status”, “Restarts”, “Restart”, “Turn off” and “Turn back on”.
Translate each complete error sentence per action. Format counts for the locale
and allow long translated labels and safe reasons to wrap.
