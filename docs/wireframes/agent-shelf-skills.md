# Wireframe: skills by specialty on the agent shelf

Issue: #705, part of #702. Layer: wireframe. Round 2. Status: **awaiting approval** by the design owner.

This fixes structure, states and flow, not colour, type or motion. UI text is pt-BR; identifiers and
this prose are English. Full page: [agent-shelf-skills.wireframe.html](agent-shelf-skills.wireframe.html)
(download it and open it in a browser). Catalog revision `18f880442c`: 83 skills, 19 specialties.

## Change from round 1

Round 1 listed every loading agent inside the skill card, which breaks card alignment. The card now
has two fixed lines, and the agent list moves to a side panel.

## Pattern: count on the card, list in the detail panel

- A skill card is a toggle button (`aria-pressed`) with the name and one line: `1 agente`,
  `8 agentes` or `Nenhum agente carrega esta skill`. Every card has the same height.
- Selecting it (click, tap, Enter or Space) fills the `Skill selecionada` panel: every agent, grouped
  under `Sempre` and `Conforme o trabalho`. It mirrors the `Agente selecionado` panel of the shelf.
- Grid columns are at least 240px wide, so the count line never wraps. A name wider than its card is
  truncated in the middle (`ui/middle-truncate`); the panel shows it whole.
- Narrow window: the panel replaces the list and `Voltar às skills` returns to it, with focus on the
  card that opened it. Stacked under the list, as in the agents view, it would fall below the fold.
- Search matches skill, specialty or agent name. Counts stay the skill's totals. If the selected skill
  leaves the results, the panel returns to its unselected text.

Existing pieces: `Dialog`, `InputGroup`, `ahrena-agent-card`, the selected panel, `ToggleGroup`,
`Button`, `Empty`, `Alert`, `Skeleton`, `MiddleTruncate`.

| Not chosen                      | Why                                                                           |
| ------------------------------- | ----------------------------------------------------------------------------- |
| Count only                      | It does not name the agents (AC-3); it is the card half of the chosen one.    |
| One or two chips plus `+N`      | Chip widths vary and wrap, and `+N` still needs a second surface.             |
| Popover or tooltip              | A hover tooltip fails touch; a popover inside the card button nests controls. |
| Skills listed on the agent card | AC-3 asks for the agents from the skill, and unloaded skills would vanish.    |

## States

| Flow                                 | Entry point                                   |
| ------------------------------------ | --------------------------------------------- |
| ![Flow](agent-shelf-skills/flow.png) | ![Agents view](agent-shelf-skills/agents.png) |

### Populated, nothing selected

![Populated](agent-shelf-skills/populated.png)

### Worst case: `reading-the-component-map`, 8 agents

![Eight agents](agent-shelf-skills/many-agents.png)

### Largest by-work list: `writing-terraform`, 7 agents

![Seven agents](agent-shelf-skills/by-work.png)

### Longest name (`configuring-github-capabilities`), no agent

![No agent](agent-shelf-skills/no-agent.png)

### Alignment with 0, 1 and 2 agents

![Alignment](agent-shelf-skills/alignment.png)

### Narrow window: list, then agent list open

![Narrow list](agent-shelf-skills/narrow.png)

![Narrow agent list](agent-shelf-skills/narrow-agents.png)

### Single skill, no results, loading, empty, error

![Single](agent-shelf-skills/single.png)

![No results](agent-shelf-skills/no-results.png)

![Loading](agent-shelf-skills/loading.png)

![Empty](agent-shelf-skills/empty.png)

![Error](agent-shelf-skills/error.png)

## Note for the build

`packages/contracts/src/frameworkSkills.ts` and `frameworkAgents.ts` do not record which agent loads
which skill. The counts here were read from the agent definitions at the pinned revision, so the build
has to add that relation to the contracts.
