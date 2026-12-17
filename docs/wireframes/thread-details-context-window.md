# Wireframe: Thread Details, context window breakdown

Issue: #249. Layer: wireframe (first layer of the outside-in stack).
Status: **approved** as drawn, with the three recommendations, by Fernando (design owner) on 2026-12-15. See [Approval](#approval).

This wireframe fixes structure, states, flow and which colour goes where. It does not fix type or motion: those stay the app's own. UI text is pt-BR (it is what the person reads); identifiers and this prose are English.

## Where it lives

The existing `Context window` block of Thread Details (`ThreadDetailsContext`, block id `context`), in the card that is `--thread-details-panel-width` = 17.5rem (280px) wide. Section padding is 8px and row padding 10px, so rows have about 244px. Rows are 24px high at `text-xs`, the same grid the usage rows use today (label, hairline bar, value). Everything below is drawn at that width; a static mockup of the same states at real size accompanies this file.

What changes against today:

1. The block is on by default for everyone with no stored choice; only an explicit "hide" is persisted (decided 2026-12-16, option a).
2. It always renders. Today it renders nothing when the thread has no snapshot; the new "no data yet" states replace that.
3. It gets a visible heading, `Janela de contexto`, because the block now holds more than one row.
4. Under the summary row it lists categories when the provider reports them.
5. It opens collapsed: only the summary row shows (chevron, bar, `used / window`, the Compactar button, and the compaction mark when known). The categories open behind the chevron. Decided by the design owner (2026-12-15): collapsed is the default; the expanded form is kept below.
6. The bar is split by category and in colour, and each category row carries a dot of the same colour.
7. A `Compactar` button on the summary row runs manual compaction (same `/compact` the chat sends), only for providers that have `/compact`.
8. The compaction buffer is not a row. The mark on the bar says where automatic compaction starts.

## Legend

```text
┆        auto-compaction mark on the bar, with its label (read-only)
▸ / ▾    block or category collapsed / expanded (a button, aria-expanded)
█ ░      used / free part of the bar (colour is not drawable here; see Colour)
●        dot with the colour of the category's segment on the bar
○        free space: hollow dot, neutral
◐        two-tone dot (Codex input: new + cached)
[Compactar]  manual compaction button;  [⟳ Compactando…]  while it runs
000k     tokens;  0,0%  share of the window
░░░░     loading placeholder (skeleton) or empty bar track
```

## Anatomy of the block

```text
Janela de contexto                      heading, always shown
▸ ████░░░░┆░░░░ 78k / 200k [Compactar]  summary row (the collapsed block)
  ┆ compacta em 160k (80%)              compaction mark label, only if known
-- expanded, behind the chevron --
● Prompt do sistema     3,2k    1,6%    used categories, /context order
...                                      (only what the provider reports)
────────────────────────────────────
○ Livre               122,0k   61,0%    window minus used, one plain row
────────────────────────────────────
Adiados (não contam como usados)        listed apart, tokens only
```

Rules that apply to every state:

- The summary row is: chevron, segmented bar, `used / window`, then the button. The row label `Contexto` of today's row is dropped: the heading above already names the block. The whole chevron + bar + value area is the toggle (`aria-expanded`); the button is separate.
- The bar is split by category, in the list's order, each segment as wide as its share of the window. What is left of the track is free space and stays neutral. A segment never shows less than 2px. The sum of the used segments is the used total.
- The mark is a 1px vertical line on the bar at the provider's automatic-compaction threshold, with the label `compacta em 160k (80%)` under the bar (tokens, and the share of the window). It is read-only: it reads `autoCompactThreshold` from the snapshot, or whatever the provider exposes. Threshold unknown: no mark and no label. No link, no setting, no "set by the provider" text: viewing and adjusting each provider's compaction settings is issue #259.
- The compaction buffer has no row and no hatching. Free space is the window minus used, as one plain row.
- Tone: today the bar turns warning from 80% used and error from 90%. A coloured bar cannot also carry that, so the tone moves to the `used / window` text (see open questions).
- Category rows show dot, label, tokens and % of the window. Items show label and tokens only, no dot. Free space has a hollow dot. Deferred rows have no dot: they are not on the bar.
- Free space and deferred rows are never part of the used rows. Deferred rows carry no %.
- A provider never gets a category it did not report. No estimates.
- A label too long for one line wraps to a second line; rows grow, they do not truncate a label that carries meaning. Item names (paths, tool names) truncate and show in full in the tooltip.
- Every row has a tooltip like today's rows (full label, exact tokens, window). Rows with items are buttons: Enter or Space toggles, `aria-expanded` is set.
- Colour is never the only carrier: every segment has a row with its name and numbers, and the bar has an accessible text (`78k of 200k tokens used`).

## The Compactar button

Sits on the summary row, to the right of `used / window`. Same size as the small buttons of the panel (20px high).

| State    | When                                              | Draws                                                                                              |
| -------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Enabled  | the provider has `/compact`                       | `Compactar`                                                                                        |
| Disabled | the agent is in a turn or waiting for an approval | `Compactar`, disabled, with a tooltip that says why (text to be written with the components layer) |
| Running  | after a click, until the compaction ends          | `Compactando…` with a spinner, disabled                                                            |
| Absent   | the provider has no `/compact`                    | nothing; no disabled button                                                                        |

- Click sends the same `/compact` the chat sends (`sendStandaloneCommand("/compact")` in `ChatView`), so the composer and the button cannot drift.
- Support is per provider instance: it is true when the provider snapshot's `slashCommands` lists `compact` (`providerSupportsManualCompaction`). In today's code Codex, Kiro, OpenCode, Muse, Cursor and Pi advertise it; Claude depends on what the SDK lists; Antigravity advertises it dynamically. So "absent" is a runtime state, not a fixed provider list. Gemini and Copilot were not checked.
- When it ends, the block refreshes in place with the new totals; open categories stay open. While it runs the old numbers stay.
- The bar is narrower while it runs (the label is longer): about 80px with `Compactar`, about 50px with `Compactando…`, at 280px.

## Colour

Colours come from the app's chart tokens, `--chart-1` to `--chart-6`, plus two muted greys (`--m1`, `--m2`; today's muted foreground family). Free space is the neutral track. Which category gets which colour is fixed per provider, so a colour means the same thing between turns.

| Claude category        | Colour  | Kiro category        | Colour  | Codex part                                     | Colour  |
| ---------------------- | ------- | -------------------- | ------- | ---------------------------------------------- | ------- |
| Mensagens              | chart-1 | Respostas do Kiro    | chart-1 | Entrada (nova)                                 | chart-1 |
| Ferramentas do sistema | chart-2 | Ferramentas          | chart-2 | Entrada em cache                               | chart-2 |
| Ferramentas MCP        | chart-3 | Arquivos da sessão   | chart-4 | Saída                                          | chart-3 |
| Agentes personalizados | chart-4 | Memória              | chart-5 | (raciocínio: dentro da saída, sem cor própria) |         |
| Arquivos de memória    | chart-5 | Arquivos de contexto | chart-6 |                                                |         |
| Skills                 | chart-6 | Seus prompts         | muted 1 |                                                |         |
| Prompt do sistema      | muted 1 |                      |         |                                                |         |
| Instruções MCP         | muted 2 |                      |         |                                                |         |

Kiro draws only the segments it reports with a non-zero value. Codex draws input (new), cached and output; the `Entrada` row has a two-tone dot (new + cached). No data: the bar stays one grey track.

Contrast, measured (WCAG 1.4.11, non-text, 3:1) against the card background. Dark: card #0d0d0e, with the values of the app's HTML theme in `packages/shared/src/htmlRender.ts`. Light: card assumed white (the real light card token was not checked).

```text
            chart-1  chart-2  chart-3  chart-4  chart-5  chart-6  muted 1  muted 2
dark         7.6      10.4     11.6     7.4      7.2      12.9     4.1      7.7
light        5.2       3.7      3.2     5.4      4.7       3.1     4.7      7.8
```

Every colour passes 3:1 in both themes (the tightest are chart-6 3.1 and chart-3 3.2 in light). Neighbouring segments touch with no gap, so the pair that matters is each segment against the track, not against each other; the two greys are the weakest pair to tell apart (muted 1 vs muted 2) and are kept apart in the order (Prompt do sistema first, Instruções MCP fourth) and by the rows.

Where the tokens live today: `--chart-1` to `--chart-6` are defined only for rendered HTML (`packages/shared/src/htmlRender.ts`: chart-1 is the accent, chart-2 to chart-6 are fixed). `apps/web/src/index.css` does not define them. The components layer has to define them in the app theme (or map the categories to existing tokens).

## State 1: Claude, collapsed (the default)

Claude thread after a turn (`getContextUsage`, summary detail). Sample: Opus, 200k window, 78k used, automatic compaction at 160k (80%).

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ ███████░░░░░░░░┆░░░ 78k / 200k [Compactar] │
│   ┆ compacta em 160k (80%)                   │
└──────────────────────────────────────────────┘
```

Notes: the bar shows the eight categories in colour; the mark sits at 160k. This is all the block shows until the chevron is used. Height: about 100px for the block, against about 460px expanded.

State 1b, compaction running (the old numbers stay on screen):

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ █████░░░░░░┆░░ 78k / 200k [⟳ Compactando…] │
│   ┆ compacta em 160k (80%)                   │
└──────────────────────────────────────────────┘
```

State 1c, a provider without `/compact`: no button, and nothing disabled in its place. The bar gets the room.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ ████████████░░░░░░░░░░░░┆░░░░░░ 78k / 200k │
│   ┆ compacta em 160k (80%)                   │
└──────────────────────────────────────────────┘
```

## State 2: Claude, expanded

The chevron opens the categories. Four carry a `▸`: MCP tools, custom agents, memory files and skills. Messages, prompt, system tools and MCP instructions have no items.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ ███████░░░░░░░░┆░░░ 78k / 200k [Compactar] │
│   ┆ compacta em 160k (80%)                   │
│   ● Prompt do sistema            3,2k   1,6% │
│   ● Ferramentas do sistema      11,4k   5,7% │
│ ▸ ● Ferramentas MCP              9,8k   4,9% │
│   ● Instruções MCP               1,1k   0,6% │
│ ▸ ● Agentes personalizados       1,6k   0,8% │
│ ▸ ● Arquivos de memória          4,7k   2,4% │
│ ▸ ● Skills                       2,3k   1,1% │
│   ● Mensagens                   43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   ○ Livre                      122,0k  61,0% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│     Ferramentas MCP             14,2k        │
│     Ferramentas do sistema       2,1k        │
└──────────────────────────────────────────────┘
```

Expanding a category fetches the full detail (`detail: "full"`) once, then lists items. Memory files:

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ ███████░░░░░░░░┆░░░ 78k / 200k [Compactar] │
│   ┆ compacta em 160k (80%)                   │
│   ● Prompt do sistema            3,2k   1,6% │
│   ● Ferramentas do sistema      11,4k   5,7% │
│ ▸ ● Ferramentas MCP              9,8k   4,9% │
│   ● Instruções MCP               1,1k   0,6% │
│ ▸ ● Agentes personalizados       1,6k   0,8% │
│ ▾ ● Arquivos de memória          4,7k   2,4% │
│       CLAUDE.md                  2,4k        │
│       ~/.claude/CLAUDE.md        1,4k        │
│       .claude/rules/web.md        931        │
│ ▸ ● Skills                       2,3k   1,1% │
│   ● Mensagens                   43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   ○ Livre                      122,0k  61,0% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│     Ferramentas MCP             14,2k        │
│     Ferramentas do sistema       2,1k        │
└──────────────────────────────────────────────┘
```

MCP tools expand by server, each server with its own tools (largest first, the first four, the rest summed in one non-interactive `+N ferramentas` row):

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ ███████░░░░░░░░┆░░░ 78k / 200k [Compactar] │
│   ┆ compacta em 160k (80%)                   │
│   ● Prompt do sistema            3,2k   1,6% │
│   ● Ferramentas do sistema      11,4k   5,7% │
│ ▾ ● Ferramentas MCP              9,8k   4,9% │
│       github                     5,2k        │
│         create_pull_request      1,1k        │
│         list_issues               940        │
│         get_file_contents         812        │
│         search_code               744        │
│         +14 ferramentas          1,6k        │
│       datadog                    4,6k        │
│         search_logs              1,2k        │
│         get_metric                986        │
│         list_monitors             874        │
│         +11 ferramentas          1,5k        │
│   ● Instruções MCP               1,1k   0,6% │
│ ▸ ● Agentes personalizados       1,6k   0,8% │
│ ▸ ● Arquivos de memória          4,7k   2,4% │
│ ▸ ● Skills                       2,3k   1,1% │
│   ● Mensagens                   43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   ○ Livre                      122,0k  61,0% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│     Ferramentas MCP             14,2k        │
│     Ferramentas do sistema       2,1k        │
└──────────────────────────────────────────────┘
```

Agents and skills expand like memory files. A long list scrolls inside the block (max about 10rem); the card does not grow without bound.

### State 2a: expanding, detail loading

The category stays open; its rows are skeletons until the detail arrives. The totals above do not change.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ ███████░░░░░░░░┆░░░ 78k / 200k [Compactar] │
│   ┆ compacta em 160k (80%)                   │
│   ● Prompt do sistema            3,2k   1,6% │
│   ● Ferramentas do sistema      11,4k   5,7% │
│ ▸ ● Ferramentas MCP              9,8k   4,9% │
│   ● Instruções MCP               1,1k   0,6% │
│ ▸ ● Agentes personalizados       1,6k   0,8% │
│ ▾ ● Arquivos de memória          4,7k   2,4% │
│       ░░░░░░░░░░░░░░             ░░░░        │
│       ░░░░░░░░░░░░                ░░░        │
│       ░░░░░░░░░░░░░░░░            ░░░        │
│ ▸ ● Skills                       2,3k   1,1% │
│   ● Mensagens                   43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   ○ Livre                      122,0k  61,0% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│     Ferramentas MCP             14,2k        │
│     Ferramentas do sistema       2,1k        │
└──────────────────────────────────────────────┘
```

## State 3: error on expand

The detail request failed. Totals, summary row, button and category rows stay exactly as they were. Only the expanded area changes: a short message and a retry button. Retry re-sends the detail request and goes back to State 2a.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ ███████░░░░░░░░┆░░░ 78k / 200k [Compactar] │
│   ┆ compacta em 160k (80%)                   │
│   ● Prompt do sistema            3,2k   1,6% │
│   ● Ferramentas do sistema      11,4k   5,7% │
│ ▸ ● Ferramentas MCP              9,8k   4,9% │
│   ● Instruções MCP               1,1k   0,6% │
│ ▸ ● Agentes personalizados       1,6k   0,8% │
│ ▾ ● Arquivos de memória          4,7k   2,4% │
│         Não foi possível carregar os itens.  │
│         [ Tentar novamente ]                 │
│ ▸ ● Skills                       2,3k   1,1% │
│   ● Mensagens                   43,8k  21,9% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   ○ Livre                      122,0k  61,0% │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Adiados (não contam como usados)             │
│     Ferramentas MCP             14,2k        │
│     Ferramentas do sistema       2,1k        │
└──────────────────────────────────────────────┘
```

## State 4: Kiro, partial breakdown

Kiro thread (`_meta.kiro.breakdown`). Sample values come from `kiro_cloud_config/kiro_transcript.ndjson`: tools 5.481 tokens (0,5%), your prompts 4.303 tokens (0,4%), the rest 0, usage 0,9%.

Collapsed: two slivers of colour on a nearly empty track, `0,9%`, the button (Kiro advertises `/compact`). No window size (only a percentage), so the summary value is the percentage alone. No threshold known, so no mark and no label.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ █░░░░░░░░░░░░░░░░░░░░░░░░ 0,9% [Compactar] │
└──────────────────────────────────────────────┘
```

Expanded: exactly the six categories Kiro reports, in Kiro's own order, with tokens and %. No free space row, no mark. Zero rows are shown as reported (`0 · 0%`) so the list keeps its shape between turns; they have a dot but no segment. `Ferramentas` expands to the MCP and native split Kiro reports; context files and session files expand to their items when Kiro sends any (the fixture sends none, so they have no `▸`).

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ █░░░░░░░░░░░░░░░░░░░░░░░░ 0,9% [Compactar] │
│   ● Arquivos de contexto            0     0% │
│ ▾ ● Ferramentas                  5,5k   0,5% │
│       MCP                           0     0% │
│       Nativas                    5,5k   0,5% │
│   ● Memória                         0     0% │
│   ● Respostas do Kiro               0     0% │
│   ● Seus prompts                 4,3k   0,4% │
│   ● Arquivos da sessão              0     0% │
└──────────────────────────────────────────────┘
```

## State 5: totals only (Codex, and any provider that reports only totals)

Codex gpt-5, 272k window. Collapsed, the bar has three colours: input (new), input (cached) and output. No threshold is known for Codex in the snapshot (its own limit is a `config.toml` setting that this wireframe does not rely on), so no mark.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ ████████░░░░░░░░░░ 118k / 272k [Compactar] │
└──────────────────────────────────────────────┘
```

Expanded: the split the provider reports; no category list. Cached is part of input and reasoning is part of output (contract: `providerRuntime.ts`), so they are sub-rows. Reasoning appears only when reported. A short note says why there is no list.

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▾ ████████░░░░░░░░░░ 118k / 272k [Compactar] │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│   ◐ Entrada                    103,4k        │
│     ● da qual em cache          62,9k        │
│   ● Saída                       15,0k        │
│       da qual raciocínio         5,9k        │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ Este provedor não detalha categorias de      │
│ contexto.                                    │
└──────────────────────────────────────────────┘
```

If the provider reports only `used` and `window` (no split), the bar is one colour and the expanded block is the note.

## State 6: no data yet

The block is never hidden. The bar stays one grey track, with no segments and no mark. Two wordings, same layout:

6a. New thread, nothing sent yet:

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░ — [Compactar] │
│ Aguardando o primeiro turno. O uso aparece   │
│ quando o provedor informar.                  │
└──────────────────────────────────────────────┘
```

6b. The thread has had turns but the provider reported no usage:

```text
┌──────────────────────────────────────────────┐
│ Janela de contexto                           │
├┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┤
│ ▸ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░ — [Compactar] │
│ Este provedor não informou o uso de contexto │
│ nesta conversa.                              │
└──────────────────────────────────────────────┘
```

Both draw the button as enabled, because the provider has `/compact` and the agent is idle. Decided (2026-12-15): the button is disabled while the agent is in a turn or waiting for an approval, like `/compact` in chat, with a tooltip that says why (see the Compactar table). Whether it is also off when there is nothing to compact is not decided: it stays enabled, as drawn.

While a refresh is in flight (after a turn or a compaction) the last known numbers stay on screen. No spinner replaces them.

## Flow

1. Person opens Thread Details. The block is there (default on), collapsed. No snapshot yet: State 6a.
2. A turn ends. The provider reports usage:
   - Claude: summary request once per turn end (and after compaction) gives State 1.
   - Kiro: each `session_info_update` gives State 4.
   - Codex and others: totals give State 5.
   - Nothing reported after turns: State 6b.
3. Person clicks the chevron or the bar: the block expands (State 2, 4 or 5).
4. Person expands a category with items (Claude only today): State 2a, then State 2 or State 3. Retry in State 3 goes back to State 2a.
5. Person clicks `Compactar` (only where `/compact` exists): State 1b. When the compaction ends, the numbers refresh in place (State 1 with lower totals); open categories stay open.
6. The next turn end or an automatic compaction refreshes the numbers in place too.

No call is made per render: the summary arrives with the turn, the detail only on expand.

## Open design questions

Decided by the design owner on 2026-12-15 ("aprovado", with the three recommendations): question 5 (collapsed by default), question 6 (Compactar disabled during a turn or a pending approval, with a tooltip) and question 15 (`docs/wireframes/` approved). Defaults that stand: question 1 (the colour tokens `--chart-1` to `--chart-6` of `packages/shared/src/htmlRender.ts` move into the app theme) and question 3 (the 80% and 90% tones move from the bar to the `used / window` number). The other questions keep the answer drawn in the states above.

1. **Decided (default stands).** Colour tokens. `--chart-1` to `--chart-6` exist only in the rendered-HTML theme, not in `apps/web`; chart-1 is the accent, which varies by theme. Define them in the app theme, or map to existing tokens?
2. Bar height. Segments need more than today's 3px hairline; drawn at 6px. With about 80px of bar, five of the eight Claude categories are under 2px wide and show as 2px slivers.
3. **Decided (default stands).** Tone. The warning (80%) and error (90%) tones move from the bar to the `used / window` text, since the bar now carries category colours. Or keep the tone as an outline on the bar?
4. Summary row. The `Contexto` label is dropped for room; the bar is about 80px wide, about 50px while `Compactando…` shows.
5. **Decided: collapsed by default.** It keeps the card out of compact density on shorter windows (about 568px against 927px of card height with Claude expanded).
6. **Decided: disabled during a turn or a pending approval, with a tooltip.** Compactar availability. The button is enabled whenever the provider has `/compact`. The chat's own action also disables it while a turn is running, with a pending approval or input, or with nothing to compact (State 6a draws it enabled). Mirror those, and with what tooltip?
7. Compaction mark. Read-only, from `autoCompactThreshold`; absent for Kiro and Codex today. Codex's own limit (`model_auto_compact_token_limit`) is unconfirmed. Settings are issue #259.
8. Free space. Now the window minus used as one row (122,0k for the sample); the buffer row is gone.
9. Colour pair. The two muted greys are the weakest pair to tell apart; accepted because the rows name every segment.
10. Heading. The block gets a visible heading; today it has none.
11. Kiro window. The fixture has no window size, so Kiro shows `0,9%` only.
12. Detail refresh. Open categories stay open and re-fetch on the next turn end.
13. Failed summary request. Proposed: the block falls back to State 5 with the note `Detalhe por categoria indisponível`.
14. Deferred rows. Listed under `Adiados`, tokens only, no %.
15. **Decided: `docs/wireframes/` approved.** Where this file lives. `docs/wireframes/` is a new folder: the repo has no wireframe convention.

## Approval

- Approved by: Fernando (design owner).
- When: 2026-12-15.
- Answer: "aprovado", to the wireframe as drawn, with all three recommendations:
  1. The block is collapsed by default and shows only the summary line; the categories open behind the disclosure arrow.
  2. Compactar is disabled while the agent is in a turn or waiting for an approval, like `/compact` in chat, with a tooltip that says why.
  3. The new folder `docs/wireframes/` is approved.
- Defaults that stand: category colours come from the existing HTML chart colour tokens, moved into the app theme; the 80% (warning) and 90% (error) tones move from the bar to the `used / window` number.
- Visibility, decided 2026-12-16 by Fernando (design owner), "ok em tudo": option (a). The block shows for everyone with no stored choice; only an explicit "hide" is persisted. The earlier approval of the wireframe as drawn stands. Backend work (Claude adapter `getContextUsage`, Kiro adapter mapping of `_meta.kiro.breakdown`, the expand-detail handler) is out of scope for this frontend stack.
- Mockups (claude.ai, barte-ultra account):
  - https://claude.ai/artifact/5RDHo49325Q1Gke3X467Qy
  - https://claude.ai/artifact/HWUdCEEungmHTSW8f2W54L
- The red end-to-end skeleton is `apps/web/src/components/chat/ThreadDetailsContext.browser.test.tsx`.
