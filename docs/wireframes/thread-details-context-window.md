# Wireframe: Thread Details, context window breakdown

Issue: #249. Layer: wireframe (first layer of the outside-in stack).
Status: **awaiting approval** by the design owner. Approver: _not yet recorded_.

This wireframe fixes structure, states and flow. It does not fix colour, type or motion: those stay the app's own. UI text is pt-BR (it is what the person reads); identifiers and this prose are English.

## Where it lives

The existing `Context window` block of Thread Details (`ThreadDetailsContext`, block id `context`), in the card that is `--thread-details-panel-width` = 17.5rem (280px) wide. Section padding is 8px and row padding 10px, so rows have about 244px. Rows are 24px high at `text-xs`, the same grid the usage rows use today (label, hairline bar, value). Everything below is drawn at that width; a static mockup of the same states at real size accompanies this file.

What changes against today:

1. The block is on by default (new installs only; a stored choice to hide it is kept).
2. It always renders. Today it renders nothing when the thread has no snapshot; the new "no data yet" states replace that.
3. It gets a visible heading, `Janela de contexto`, because the block now holds more than one row.
4. Under the summary row it lists categories when the provider reports them.

## Legend

```text
┆        auto-compaction mark on the bar (where the buffer starts)
▸ / ▾    category with items, collapsed / expanded (a button, aria-expanded)
(none)   category without items: plain row, not interactive
000k     tokens;  0,0%  share of the window
░░░░     loading placeholder (skeleton) or empty bar track
```

## Anatomy of the block

```text
Janela de contexto                      heading, always shown
Contexto  ████░░░░┆░░░░  78k / 200k    summary row: used / window, mark
Prompt do sistema       3,2k    1,6%    used categories, /context order
...                                      (only what the provider reports)
────────────────────────────────────
Livre                  89,0k   44,5%    apart from the used rows
Reserva de compactação 33,0k   16,5%    apart from the used rows (label wraps)
────────────────────────────────────
Adiados (não contam como usados)        listed apart, tokens only
```

Rules that apply to every state:

- The summary row is today's row, unchanged: bar, tick at the compaction threshold, `used / window`. Tone stays as today: warning from 80% used, error from 90%.
- Category rows show label, tokens and % of the window. Items show label and tokens only.
- The sum of the used rows equals the used total in the summary row.
- Free space and the compaction buffer are never part of the used rows. Deferred rows are never counted as used and carry no %.
- A provider never gets a category it did not report. No estimates.
- A label too long for one line wraps to a second line; rows grow, they do not truncate a label that carries meaning. Item names (paths, tool names) truncate in the middle and show in full in the tooltip.
- Every row has a tooltip like today's rows (full label, exact tokens, window). Rows with items are buttons: Enter or Space toggles, `aria-expanded` is set.

## State 1: Claude, full breakdown, collapsed

Claude thread after a turn (`getContextUsage`, summary detail). Sample: Opus, 200k window.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ███████░░░░░░░░┆░░      78k / 200k │
│   Prompt do sistema              3,2k   1,6% │
│   Ferramentas do sistema        11,4k   5,7% │
│ ▸ Ferramentas MCP                9,8k   4,9% │
│   Instruções MCP                 1,1k   0,6% │
│ ▸ Agentes personalizados         1,6k   0,8% │
│ ▸ Arquivos de memória            4,7k   2,4% │
│ ▸ Skills                         2,3k   1,1% │
│   Mensagens                     43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   Livre                         89,0k  44,5% │
│   Reserva de compactação        33,0k  16,5% │
│   automática                                 │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│   Ferramentas MCP               14,2k        │
│   Ferramentas do sistema         2,1k        │
└──────────────────────────────────────────────┘
```

Notes: the mark sits where the buffer starts (200k minus 33k, 83,5% of the bar). Four categories carry a `▸`: MCP tools, custom agents, memory files and skills. Messages, prompt, system tools and MCP instructions have no items.

## State 2: Claude, full breakdown, one category expanded

Expanding fetches the full detail (`detail: "full"`) once, then lists items. Memory files:

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ███████░░░░░░░░┆░░      78k / 200k │
│   Prompt do sistema              3,2k   1,6% │
│   Ferramentas do sistema        11,4k   5,7% │
│ ▸ Ferramentas MCP                9,8k   4,9% │
│   Instruções MCP                 1,1k   0,6% │
│ ▸ Agentes personalizados         1,6k   0,8% │
│ ▾ Arquivos de memória            4,7k   2,4% │
│     CLAUDE.md                    2,4k        │
│     ~/.claude/CLAUDE.md          1,4k        │
│     .claude/rules/web.md          931        │
│ ▸ Skills                         2,3k   1,1% │
│   Mensagens                     43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   Livre                         89,0k  44,5% │
│   Reserva de compactação        33,0k  16,5% │
│   automática                                 │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│   Ferramentas MCP               14,2k        │
│   Ferramentas do sistema         2,1k        │
└──────────────────────────────────────────────┘
```

MCP tools expand by server, each server with its own tools (largest first, the first four, the rest summed in one non-interactive `+N ferramentas` row):

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ███████░░░░░░░░┆░░      78k / 200k │
│   Prompt do sistema              3,2k   1,6% │
│   Ferramentas do sistema        11,4k   5,7% │
│ ▾ Ferramentas MCP                9,8k   4,9% │
│     github                       5,2k        │
│       create_pull_request        1,1k        │
│       list_issues                 940        │
│       get_file_contents           812        │
│       search_code                 744        │
│       +14 ferramentas            1,6k        │
│     datadog                      4,6k        │
│       search_logs                1,2k        │
│       get_metric                  986        │
│       list_monitors               874        │
│       +11 ferramentas            1,5k        │
│   Instruções MCP                 1,1k   0,6% │
│ ▸ Agentes personalizados         1,6k   0,8% │
│ ▸ Arquivos de memória            4,7k   2,4% │
│ ▸ Skills                         2,3k   1,1% │
│   Mensagens                     43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   Livre                         89,0k  44,5% │
│   Reserva de compactação        33,0k  16,5% │
│   automática                                 │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│   Ferramentas MCP               14,2k        │
│   Ferramentas do sistema         2,1k        │
└──────────────────────────────────────────────┘
```

Agents and skills expand like memory files: one row per item, label and tokens. A long list scrolls inside the block (max about 10rem); the card does not grow without bound.

### State 2a: expanding, detail loading

The category stays open; its rows are skeletons until the detail arrives. The totals above do not change.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ███████░░░░░░░░┆░░      78k / 200k │
│   Prompt do sistema              3,2k   1,6% │
│   Ferramentas do sistema        11,4k   5,7% │
│ ▸ Ferramentas MCP                9,8k   4,9% │
│   Instruções MCP                 1,1k   0,6% │
│ ▸ Agentes personalizados         1,6k   0,8% │
│ ▾ Arquivos de memória            4,7k   2,4% │
│     ░░░░░░░░░░░░░░               ░░░░        │
│     ░░░░░░░░░░░░                  ░░░        │
│     ░░░░░░░░░░░░░░░░              ░░░        │
│ ▸ Skills                         2,3k   1,1% │
│   Mensagens                     43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   Livre                         89,0k  44,5% │
│   Reserva de compactação        33,0k  16,5% │
│   automática                                 │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│   Ferramentas MCP               14,2k        │
│   Ferramentas do sistema         2,1k        │
└──────────────────────────────────────────────┘
```

## State 3: error on expand

The detail request failed. Totals, summary row and category rows (from the summary detail) stay exactly as they were. Only the expanded area changes: a short message and a retry button. Retry re-sends the detail request and goes back to State 2a.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ███████░░░░░░░░┆░░      78k / 200k │
│   Prompt do sistema              3,2k   1,6% │
│   Ferramentas do sistema        11,4k   5,7% │
│ ▸ Ferramentas MCP                9,8k   4,9% │
│   Instruções MCP                 1,1k   0,6% │
│ ▸ Agentes personalizados         1,6k   0,8% │
│ ▾ Arquivos de memória            4,7k   2,4% │
│       Não foi possível carregar os itens.    │
│       [ Tentar novamente ]                   │
│ ▸ Skills                         2,3k   1,1% │
│   Mensagens                     43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   Livre                         89,0k  44,5% │
│   Reserva de compactação        33,0k  16,5% │
│   automática                                 │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│   Ferramentas MCP               14,2k        │
│   Ferramentas do sistema         2,1k        │
└──────────────────────────────────────────────┘
```

## State 4: Kiro, partial breakdown

Kiro thread (`_meta.kiro.breakdown`). Sample values come from `kiro_cloud_config/kiro_transcript.ndjson`: tools 5.481 tokens (0,5%), your prompts 4.303 tokens (0,4%), the rest 0, usage 0,9%.

Exactly the six categories Kiro reports, in Kiro's own order, with tokens and %. No free space, no buffer, no mark: Kiro reports neither. No window size either (only a percentage), so the summary value is the percentage alone.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ░░░░░░░░░░░░░░░░░░            0,9% │
│   Arquivos de contexto              0     0% │
│ ▸ Ferramentas                    5,5k   0,5% │
│   Memória                           0     0% │
│   Respostas do Kiro                 0     0% │
│   Seus prompts                   4,3k   0,4% │
│   Arquivos da sessão                0     0% │
└──────────────────────────────────────────────┘
```

Zero rows are shown as reported (`0 · 0%`) rather than hidden, so the list stays the same shape between turns. `Ferramentas` expands to the MCP and native split Kiro reports; context files and session files expand to their items when Kiro sends any (today the fixture sends none, so they have no `▸`).

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ░░░░░░░░░░░░░░░░░░            0,9% │
│   Arquivos de contexto              0     0% │
│ ▾ Ferramentas                    5,5k   0,5% │
│     MCP                             0     0% │
│     Nativas                      5,5k   0,5% │
│   Memória                           0     0% │
│   Respostas do Kiro                 0     0% │
│   Seus prompts                   4,3k   0,4% │
│   Arquivos da sessão                0     0% │
└──────────────────────────────────────────────┘
```

## State 5: totals only (Codex, and any provider that reports only totals)

Codex gpt-5, 272k window. The bar plus the split the provider reports; no category list, no empty rows. Cached is part of input and reasoning is part of output (contract: `providerRuntime.ts`), so they are drawn as sub-rows. Reasoning appears only when reported. A short note says why there is no list.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ████████░░░░░░░░░░     118k / 272k │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   Entrada                      103,4k        │
│     do qual em cache            62,9k        │
│   Saída                         15,0k        │
│     da qual raciocínio           5,9k        │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Este provedor não detalha categorias de      │
│ contexto.                                    │
└──────────────────────────────────────────────┘
```

If the provider reports only `used` and `window` (no split), the block is the summary row and the note.

## State 6: no data yet

The block is never hidden. Two wordings, same layout:

6a. New thread, nothing sent yet:

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ░░░░░░░░░░░░░░░░░░               — │
│ Aguardando o primeiro turno. O uso aparece   │
│ quando o provedor informar.                  │
└──────────────────────────────────────────────┘
```

6b. The thread has had turns but the provider reported no usage:

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Contexto  ░░░░░░░░░░░░░░░░░░               — │
│ Este provedor não informou o uso de contexto │
│ nesta conversa.                              │
└──────────────────────────────────────────────┘
```

While a refresh is in flight (after a turn or a compaction) the last known numbers stay on screen. No spinner replaces them.

## Flow

1. Person opens Thread Details. The block is there (default on). No snapshot yet: State 6a.
2. A turn ends. The provider reports usage:
   - Claude: summary request once per turn end (and after compaction) gives State 1.
   - Kiro: each `session_info_update` gives State 4.
   - Codex and others: totals give State 5.
   - Nothing reported after turns: State 6b.
3. Person expands a category with items (Claude only today): State 2a, then State 2 or State 3.
4. In State 3, Retry goes back to State 2a.
5. The next turn end or compaction refreshes the numbers in place; open categories stay open.

No call is made per render: the summary arrives with the turn, the detail only on expand.

## Open design questions

1. Segmented bar. The summary row keeps today's single hairline. A bar split per category would not read at about 100px with eight categories, so categories are text rows. Say if you want a segmented bar anyway.
2. Heading. The block gets a visible heading; today it has none. Other blocks that hold lists have one.
3. Kiro zero rows. Shown as `0 · 0%`, not hidden.
4. Kiro window. The fixture has no window size, so Kiro shows `0,9%` only. If Kiro sends one elsewhere, the row becomes `used / window`.
5. Detail refresh. Open categories stay open and re-fetch on the next turn end. The alternative is to collapse them.
6. Failed summary request. Not in the scenario. Proposed: the block falls back to State 5 with the note `Detalhe por categoria indisponível`.
7. Deferred rows. Listed under `Adiados`, tokens only, no %, visible without expanding.
8. Where this file lives. `docs/wireframes/` is a new folder: the repo has no wireframe convention (`docs/internals`, `docs/user`, `docs/operations` hold other things).

## Approval

Pending. To be recorded here by the layer owner, with who approved and when, before the end-to-end skeleton is written.
