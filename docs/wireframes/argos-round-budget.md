# Wireframe: a spent Argos round budget and its reset

Issue: #793, part of #702. Layer: wireframe. Round 1. Status: **awaiting the design owner's approval**.

This fixes structure, states and flow, not colour, type or motion. UI text is pt-BR; identifiers and
this prose are English. Data is made up. Full page:
[argos-round-budget.wireframe.html](argos-round-budget.wireframe.html) (download it and open it in a
browser; the buttons switch state, place, width and theme).

## Scenario

Given a branch whose 3 review rounds are spent, when a person opens its review state, then they see
each round with its commit and verdict and the open findings of the last one; when they reset it and
confirm, then the branch has a fresh budget and shows who reset it.

## Where it lives

Started from the pull request panel's `Resumo` tab (`PullRequestSummaryTab`), where reviewers and
checks of a branch already show.

1. **Pull request panel.** A new collapsible section `Revisão do Argos` after `Checks`, open when
   spent. When spent, a meta row `Argos · Rodadas esgotadas` under `Labels` reveals it.
2. **Workflow escalation question** (`WorkflowQuestionCard`). The same block inside the card. The
   workflow reviews before it opens the pull request, so a person escalated there has no panel yet.
   Resetting does not answer the question: its three choices stay.

## States

| State          | What shows                                                                              |
| -------------- | --------------------------------------------------------------------------------------- |
| Loading        | Skeleton rows.                                                                          |
| Load error     | Alert with `Tentar novamente`.                                                          |
| No rounds      | Nothing: no section and no meta row.                                                    |
| Not spent      | Count and rounds, read only. No reset.                                                  |
| Spent          | Warning, each round (commit, verdict, who asked, when), open findings, `Zerar rodadas`. |
| Spent, no open | Same, saying the last round left no open finding.                                       |
| Read only      | Reset disabled, with the reason (the connection lacks the operate scope).               |
| Confirmation   | The same button reads `Confirmar zeragem`; Esc, outside click or 3 s disarm it.         |
| Resetting      | Button disabled with `Zerando...`.                                                      |
| Reset error    | Error alert with the correlation id; the budget is unchanged and the button returns.    |
| Reset done     | `0 de 3`, who reset it and when. Past rounds are no longer listed.                      |

Open findings are the last round's findings that are not `deferrable`, as the server escalates them.

The confirmation is the panel's own two-click pattern (`useInlineActionConfirm`), not a dialog.
Existing pieces: `PullRequestSection`, `PullRequestMetaRow`, `Badge`, `Alert`, `Button`, `Skeleton`,
`Spinner`, `FeedCard`.

## What the build needs beyond the reset RPC

- A client read RPC with every counted round (head, verdict, findings, source, date) and the latest
  reset. Only `argosRounds.reset` reaches a client today.
- The escalation question must carry its repository and branch.

Not covered: the mobile clients, and a branch reviewed by Claude Code or Codex that has no pull
request (that person is escalated in the thread and has no screen for it).

## Screens

### Flow

![Flow](argos-round-budget/flow.png)

### Spent, with open findings

![Spent](argos-round-budget/spent.png)

### Workflow escalation

![Workflow question](argos-round-budget/workflow-ask.png)

![Workflow question after reset](argos-round-budget/workflow-done.png)

### Confirmation, resetting, done

![Confirmation](argos-round-budget/confirm.png)

![Resetting](argos-round-budget/resetting.png)

![Done](argos-round-budget/done.png)

### Reset error

![Reset error](argos-round-budget/reset-error.png)

### Not spent, no rounds, loading, load error

![Not spent](argos-round-budget/not-spent.png)

![No rounds](argos-round-budget/no-rounds.png)

![Loading](argos-round-budget/loading.png)

![Load error](argos-round-budget/load-error.png)

### Spent without open findings, read only

![No open findings](argos-round-budget/spent-clean.png)

![Read only](argos-round-budget/readonly.png)

### Narrow window and dark theme

![Narrow](argos-round-budget/narrow.png)

![Dark](argos-round-budget/spent-dark.png)
