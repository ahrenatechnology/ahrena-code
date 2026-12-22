# Wireframe: Start development from an issue (preview and detail panel)

Issue: #578 (layer: wireframe), sub-issue of #253. Story criteria: AC-1 to AC-10.
Status: **approved** by Fernando Seguim on 2026-12-21, with two changes to carry into the build. See [Approval](#approval).

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own: the review images were rendered from `components/ui` (`Dialog`, `Button`, `Badge`, `Alert`, `Skeleton`, `Tooltip`, `PreviewCard`), `ProviderModelPicker`, `PullRequestSection`, `LinkedPullRequestRow`, the real preview card body and `index.css` tokens. The new compositions (start dialog, session card, footer) and the panel's title row around them were assembled for the images and are not app code yet. UI text is pt-BR; identifiers and this prose are English. The review images (PR evidence, not committed per AGENTS.md) are named by the ids in the tables below: `D1` to `D13` for the dialog, `preview-*` and `panel-*` with `F1` to `F10`, `B2` and `B3` for the two surfaces.

## Where it lives

Both surfaces share one follow-up block and one start dialog.

`IssueLinkPreview` (`w-80`): the block is a footer under the card body, separated by a border.

```text
┌ PreviewCardPopup ──────────────────────────┐
│ owner/repo #253 · Open                     │  unchanged
│ Issue title                                │
│ (avatar) author · opened 2d ago            │
├────────────────────────────────────────────┤
│ [Trabalhando] #253 Thread title            │  session card (when one exists)
│   (pr) feat: ...                     #589  │  up to 2 pull requests
│ [ Abrir thread ]                           │  one action
└────────────────────────────────────────────┘
```

`IssueDetailPanel`: a new `PullRequestSection` titled `Desenvolvimento`, after the Labels and Assignees rows and before `Linked pull requests`. Same block, with every pull request of the shown session. The title row (`IssueThreadLinks` count and link buttons) does not change.

The preview card body is also the pull request card's fallback (`IssueLinkPreviewFallback`), so the block appears there too.

## Controls reused

| Piece                           | Use                                                                                                                        | Why                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `LinkPullRequestDialog` pattern | `DialogPopup className="max-w-110"`, header, panel, footer with outline Cancel and one primary; no dismissal while pending | the app's small submit-one-thing dialog                             |
| `ProviderModelPicker`           | the single model and account control, with `SETTINGS_PICKER_TRIGGER_CLASSNAME`, as Scheduled tasks does                    | a provider instance is the account, so one pick chooses both (AC-2) |
| `IssueThreadLinks`              | stays as is; reaches the other linked threads                                                                              | the count button already opens them in the command palette          |
| `LinkedPullRequestRow`          | pull requests inside the session card                                                                                      | same row as the panel's linked pull requests                        |
| `Badge`                         | session state: `info`, `warning`, `success`, `error`                                                                       | static, no pulsing dot                                              |

The dialog is hosted outside the preview card (an atom plus a host, like `LinkPullRequestDialogHost`): the card closes when the pointer leaves it and must not take the dialog with it.

## The action

At most one of these is shown.

| Id  | Condition                                           | What shows                                                                                                              |
| --- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| B1  | open issue, no active session                       | `Iniciar desenvolvimento`, opens the dialog. Also after a completed or failed session                                   |
| B2  | no `AuthOrchestrationOperateScope`                  | the same button, disabled and still focusable, tooltip says why (AC-9). `Abrir thread` stays enabled: opening is a read |
| B3  | closed issue                                        | no start button (AC-5). No block at all without a linked session                                                        |
| B4  | a session is `running` or `waiting`                 | `Abrir thread`, one click, no dialog (AC-4). The session card drops its own button, so there is one                     |
| B5  | server without `capabilities.issueStartDevelopment` | no start button. Linked sessions still show                                                                             |
| B6  | issue from a standalone tracker (Linear, Jira)      | no start button: the server maps git-host repositories only. Linked sessions still show                                 |

## Follow-up

The card shows the first session of `issues.linkedThreads`, which the server orders active first, then most recent. So an active session stays ahead of a newer finished one (AC-8). Archived and tag-hidden threads are not drawn in the card.

| Id  | State                                           | What shows                                                                                                          |
| --- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| F1  | no linked session                               | preview: the button alone. Panel: `Nenhuma thread ainda.` and the button                                            |
| F2  | running                                         | badge `Trabalhando`, title, pull requests if any, `Abrir thread` below                                              |
| F3  | waiting for the person                          | badge `Aguardando resposta`, `Abrir thread` below                                                                   |
| F4  | completed                                       | badge `Concluída`, `Abrir thread` in the card, pull requests, start button below                                    |
| F5  | failed                                          | badge `Falhou`, `Abrir thread` in the card, start button below                                                      |
| F6  | more than one linked session                    | as above, plus `Ver todas as threads (N)`, which opens the command palette list                                     |
| F7  | linked sessions loading                         | skeleton, no button yet                                                                                             |
| F8  | linked sessions failed to load                  | compact error `Alert` with `Tentar de novo`; the start button stays, since the server never starts a second session |
| F9  | older server without `state` and `pullRequests` | title and `Abrir thread`, no badge, no rows                                                                         |
| F10 | closed issue with a session                     | card and pull requests stay, no start button                                                                        |

Pull requests: the preview shows two, then `Mais N pull requests`, which opens the thread. The panel shows all. A pull request with `snapshot: null` shows `owner/repo#N` with a neutral icon. No session row carries a draft or "closes this issue" mark: the contract does not send them.

## Start dialog

| Id  | State                                                                                                         | Primary button                                                    |
| --- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| D1  | default model and account preselected                                                                         | `Iniciar`, initial focus                                          |
| D2  | another model or account picked; the project default is not changed                                           | `Iniciar`                                                         |
| D3  | no default model (AC-3): trigger reads `Escolher modelo`                                                      | disabled until a pick                                             |
| D4  | the default's provider cannot run on this environment                                                         | disabled until a pick                                             |
| D5  | no provider available at all                                                                                  | `Configurar provedores` (to Settings > Providers)                 |
| D6  | unmapped repository (AC-6): names it and how to add it; no picker                                             | `Adicionar projeto` (opens the add-project palette); no `Iniciar` |
| D7  | starting: picker and Cancel locked, no dismissal                                                              | `Iniciando...`, disabled, so one thread only                      |
| D8  | `StartDevelopmentFailedError`, `provider-disabled`                                                            | disabled until another pick                                       |
| D9  | `failed` at stage `launch`: no thread was created                                                             | `Tentar de novo`                                                  |
| D10 | `failed` at stage `link` or `send`: the start did not happen and nothing was left (#582)                      | `Tentar de novo`                                                  |
| D11 | `IssueTooLongError`                                                                                           | none; only `Fechar`                                               |
| D12 | `IssueClosedError` (closed while the dialog was open); the issue is re-read                                   | none; only `Fechar`                                               |
| D13 | `IssueOperationError` or `IssueUnavailableError`: a pt-BR message by kind of failure, never the server's text | `Tentar de novo`                                                  |

The `D13` kind comes from the error's fields, never from its `detail` or `message`: rate limit is `IssueOperationError` with `reason: "rate-limited"`; authentication is `IssueUnavailableError` with `reason: "unauthenticated"`; unavailable is `IssueUnavailableError` with any other reason; everything else takes the generic message. The dialog title stays `Não foi possível iniciar`.

`IssueUnmappedRepositoryError` from the server turns into D6, and `IssueModelRequiredError` into D3. Every failure keeps the dialog open with the pick preserved.

## Flow

```text
open issue
  -> Iniciar desenvolvimento            (B1)
       repository unmapped              -> D6
       otherwise                        -> D1, D3, D4 or D5
         Iniciar                        -> D7
           started: true                -> dialog closes, app opens the new thread
           started: false               -> app opens the active thread, toast "Esta issue já tinha uma thread ativa."
           error                        -> D8 to D13, dialog stays open
  back on the issue (preview or panel)  -> F2, B4
  -> Abrir thread                       -> opens that thread
```

## Copy

| Where                          | English source (`gt`)                                                                                         | pt-BR                                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Button, dialog title           | `Start development`                                                                                           | `Iniciar desenvolvimento`                                                                                                   |
| Section title                  | `Development`                                                                                                 | `Desenvolvimento`                                                                                                           |
| Empty (panel)                  | `No threads yet.`                                                                                             | `Nenhuma thread ainda.`                                                                                                     |
| Open button                    | `Open thread`                                                                                                 | `Abrir thread`                                                                                                              |
| No permission                  | `You do not have permission to start threads on this environment.`                                            | `Você não tem permissão para iniciar threads neste ambiente.`                                                               |
| State `running`                | `Working`                                                                                                     | `Trabalhando`                                                                                                               |
| State `waiting`                | `Awaiting Input`                                                                                              | `Aguardando resposta`                                                                                                       |
| State `completed`              | `Completed`                                                                                                   | `Concluída`                                                                                                                 |
| State `failed`                 | `Failed`                                                                                                      | `Falhou`                                                                                                                    |
| More sessions                  | `See all threads (${{ count }})`                                                                              | `Ver todas as threads (N)`                                                                                                  |
| More pull requests             | plural `N more pull request(s)`                                                                               | `Mais N pull request(s)`                                                                                                    |
| Sessions failed to load        | `Could not load the threads of this issue.`                                                                   | `Não foi possível carregar as threads desta issue.`                                                                         |
| Retry                          | `Try again`                                                                                                   | `Tentar de novo`                                                                                                            |
| Description                    | `Creates a thread in the project ${{ project }} and sends the issue to Athena.`                               | `Cria uma thread no projeto {project} e envia a issue para a Athena.`                                                       |
| Field label                    | `Model and account`                                                                                           | `Modelo e conta`                                                                                                            |
| Under the picker, default      | `Account: ${{ account }} · project default`                                                                   | `Conta: {account} · padrão do projeto`                                                                                      |
| Under the picker, another pick | `Account: ${{ account }} · this thread only; the project default does not change`                             | `Conta: {account} · só nesta thread; o padrão do projeto não muda`                                                          |
| D3 trigger                     | `Choose model`                                                                                                | `Escolher modelo`                                                                                                           |
| D3 helper                      | `This project has no default model. Choose a model to continue.`                                              | `Este projeto não tem modelo padrão. Escolha um modelo para continuar.`                                                     |
| D4 helper                      | `The default model's provider is not available on this environment. Choose another.`                          | `O provedor do modelo padrão não está disponível neste ambiente. Escolha outro.`                                            |
| D5                             | `No provider available` / `Turn on a provider on this environment to start development.` / `Set up providers` | `Nenhum provedor disponível` / `Ative um provedor neste ambiente para iniciar o desenvolvimento.` / `Configurar provedores` |
| D6 title, description          | `Repository without a project` / `No project is mapped to the repository ${{ repository }}.`                  | `Repositório sem projeto` / `Nenhum projeto está ligado ao repositório {repository}.`                                       |
| D6 how                         | `How to add it` / `Add a local copy of ${{ repository }} as a project and start again.` / `Add project`       | `Como adicionar` / `Adicione como projeto uma cópia local de {repository} e inicie de novo.` / `Adicionar projeto`          |
| Footer                         | `Cancel` / `Start` / `Starting...` / `Close`                                                                  | `Cancelar` / `Iniciar` / `Iniciando...` / `Fechar`                                                                          |
| Error title                    | `Could not start`                                                                                             | `Não foi possível iniciar`                                                                                                  |
| D8                             | `The selected model's provider is disabled. Choose another model or account.`                                 | `O provedor do modelo escolhido está desativado. Escolha outro modelo ou conta.`                                            |
| D9                             | `The thread was not created. Code: ${{ id }}`                                                                 | `A thread não foi criada. Código: {id}`                                                                                     |
| D10 (`link` and `send`)        | `The development did not start and nothing was left behind. Code: ${{ id }}`                                  | `O desenvolvimento não foi iniciado e nada ficou para trás. Código: {id}`                                                   |
| D11                            | `Issue too long` / `The issue does not fit in the first message. Shorten the issue and try again.`            | `Issue longa demais` / `A issue não cabe na primeira mensagem. Encurte a issue e tente de novo.`                            |
| D12                            | `Issue closed` / `Development cannot start on a closed issue.`                                                | `Issue fechada` / `Não dá para iniciar o desenvolvimento em uma issue fechada.`                                             |
| D13, rate limit                | `The issue tracker is limiting requests. Try again later.`                                                    | `O rastreador de issues está limitando as requisições. Tente de novo mais tarde.`                                           |
| D13, unavailable               | `The issue tracker is not available on this environment.`                                                     | `O rastreador de issues não está disponível neste ambiente.`                                                                |
| D13, authentication            | `The issue tracker has no working credentials. Check the account in Settings.`                                | `O rastreador de issues está sem credenciais válidas. Confira a conta nas Configurações.`                                   |
| D13, any other failure         | `The issue tracker request failed.`                                                                           | `A requisição ao rastreador de issues falhou.`                                                                              |
| Reused session toast           | `This issue already had an active thread.`                                                                    | `Esta issue já tinha uma thread ativa.`                                                                                     |

The issue state (`Open`, `Closed`), titles and pull request titles come from the tracker and are not translated.

## Decisions taken (change any at approval)

1. **The dialog resolves the default model as the app does for a new thread** (`resolveProjectSettings(...).settings.defaultModelSelection`) and always sends `modelSelection`. The server alone reads only the project's stored field, so a default set in Settings would be missed. An automatic fallback model does not count as a default (AC-3).
2. **The account is written under the picker.** The trigger shows only an initials badge. Alternative: nothing under it; rejected, since AC-2 is about picking an account.
3. **No effort picker.** An unchanged default keeps its options; a new pick takes that model's defaults. Alternative: add `TraitsPicker`; not asked by the story.
4. **Start stays available after a completed or failed session**, with the same label. Alternative: `Iniciar de novo`; rejected, one label is simpler.
5. **"thread", not "sessão", on screen**, as in the rest of the app.
6. **One session card, not a list.** Older ones are one click away through the existing list.

## Approval

Approved by Fernando Seguim, the repository and design owner, on 2026-12-21, at commit `6c20ba3000885e42b2554ede7e073cdcc49b3bb0`, relayed by Athena. Preselecting the default model from Settings and always sending it is approved as drawn.

Two changes came with the approval, carried into the tables above without a redraw. The `D10` and `D13` review images show the earlier copy.

1. `D13`: every on-screen string is pt-BR through `gt`. Known tracker failures (rate limit, unavailable, authentication) get their own message, with a generic fallback; the upstream error text is never rendered.
2. `D10`: the server is being fixed in #582 so that a failed link or first message leaves no launched thread and nothing linked to the issue. The state says the start did not happen and nothing was left, with the correlation id.
