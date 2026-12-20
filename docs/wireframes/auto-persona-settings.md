# Wireframe: Auto persona setting (Settings > Labs > Beta)

Issue: #355 (layer: wireframe), sub-issue of #349. Story: #326, criterion AC-2.
Status: **approved** as drawn by the design owner (Fernando) on 2026-12-18. See [Approval](#approval).

AC-2 served: "Settings offers the Auto persona with the options neutral, Product Manager, Tech Lead and, from phase 2, custom, and neutral is selected by default." Phase 1 shows only Neutro, Product Manager and Tech Lead. `custom` is phase 2 and is not an option in this wireframe.

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own: the review images were rendered from the real `SettingsSection`, `SettingsRow`, `ScopedSwitch`, `Select` and `SidebarNav` components and `index.css` tokens, not drawn by hand. UI text is pt-BR (what the person reads); identifiers and this prose are English.

## Where it lives

`Settings > Labs` (`LabsSettingsPanel`, section `Beta`). One new row, `Personalidade do Auto`, goes **right after the `Ahrena Auto` row** (`AhrenaLabsSettings`, `frameworkAutoEnabled`) and before `Handoffs de continuação`. Nothing else in the panel moves.

```text
Beta
┌──────────────────────────────────────────────────────────────────────────────┐
│ Catálogo de agentes Ahrena                                          [ on  ●] │
│ Escolha especialistas para novos chats neste ambiente. ...                   │
├──────────────────────────────────────────────────────────────────────────────┤
│ Ahrena Auto                                                         [ on  ●] │
│ Escolha Auto para novos chats neste ambiente. ...                            │
├──────────────────────────────────────────────────────────────────────────────┤
│ Personalidade do Auto                                           [ Neutro  v] │   NEW
│ Muda como o Auto fala e por qual especialista o trabalho novo entra. Vale    │
│ para todos os clientes deste servidor. No Claude, a voz muda em um chat      │
│ novo ou reaberto.                                                            │
├──────────────────────────────────────────────────────────────────────────────┤
│ Handoffs de continuação                                             [ on  ●] │
└──────────────────────────────────────────────────────────────────────────────┘
```

## Control: a Select, reusing the neighbours' pattern

A server-scoped choice of one among N values in Settings is a `Select` inside a `SettingsRow`: `AgentFeedbackRow` (Labs), `Chat width` and `HTML preview width` (Appearance). The row reuses it as is: `SelectTrigger size="sm"` with `w-full sm:w-40`, `SelectPopup align="end" alignItemWithTrigger={false}`, `SelectItem hideIndicator`. The row is `serverScoped` with `settingKeys={["autoPersona"]}` and `useSearchableSetting()`, like its neighbours.

Why a Select and not radios or a segmented control: it matches every other enum row in Settings, it keeps the helper line at the same width as the rows around it, and phase 2 appends `custom` to the same list without changing the row.

Value to label (the stored value and the label differ for the last two on purpose: the contract's `delivery` is shown as the role the person knows):

| Stored value (`AutoPersona`) | Label on screen | Phase 1 |
| ---------------------------- | --------------- | ------- |
| `neutral` (default)          | Neutro          | shown   |
| `product`                    | Product Manager | shown   |
| `delivery`                   | Tech Lead       | shown   |
| `custom`                     | not drawn       | phase 2 |

## Copy

| Where                                     | English source (`gt`)                                                                                                                                                  | pt-BR                                                                                                                                                                 |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Row title, trigger `aria-label`           | `Auto persona`                                                                                                                                                         | `Personalidade do Auto`                                                                                                                                               |
| Option `neutral`                          | `Neutral`                                                                                                                                                              | `Neutro`                                                                                                                                                              |
| Option `product`                          | `Product Manager`                                                                                                                                                      | `Product Manager`                                                                                                                                                     |
| Option `delivery`                         | `Tech Lead`                                                                                                                                                            | `Tech Lead`                                                                                                                                                           |
| Helper line under the title (description) | `Changes how Auto talks and which specialist new work enters through. Applies to every client of this server. On Claude, the voice changes in a new or reopened chat.` | `Muda como o Auto fala e por qual especialista o trabalho novo entra. Vale para todos os clientes deste servidor. No Claude, a voz muda em um chat novo ou reaberto.` |
| Search title (`msg`)                      | `Auto persona`                                                                                                                                                         | `Personalidade do Auto`                                                                                                                                               |
| Search terms (`msg`)                      | `Auto voice style tone product manager tech lead neutral themis athena`                                                                                                | `Auto voz estilo tom product manager tech lead neutro themis athena`                                                                                                  |

The helper matches the server: the persona is read on every turn, and Claude keeps its prompt for a thread until the thread is new or reopened (`ProviderSessionManager`, "a new or reopened thread takes the persona the server has now").

## States

Review images (rendered from the real components; PR evidence, not committed per AGENTS.md) are named in brackets.

1. **Default, never changed** [`01-default-neutro.png`]. The server never set `autoPersona`; the contract decodes it to `neutral`, so the trigger reads `Neutro`. No reset button, like `Agent feedback` and unlike the client-side Appearance rows.
2. **Product Manager selected** [`02-product-manager.png`]. Trigger reads `Product Manager`.
3. **Tech Lead selected** [`03-tech-lead.png`]. Trigger reads `Tech Lead`.
4. **Open option list** [`04-open-list.png`]. Three items, the current one highlighted, no check indicator (`hideIndicator`, as `Agent feedback`). `custom` is absent in phase 1.
5. **Saving and error**, drawn because the existing pattern has them, in a different shape than a spinner:
   - **Saving: no state of its own.** `useUpdateScopedSettings()` writes optimistically (`pendingScopedWritesAtom`, read by `SettingsScopeContext`): the trigger shows the picked label at once. The row has no spinner or pending label, and none is invented here.
   - **Error** [`05-error-not-saved.png`]: the existing toast, title `Configuração não salva`, description `Não foi possível salvar em <ambiente>: <motivo>`, and the trigger falls back to the value the server still has. A missing write permission is caught earlier: the same toast with the reason, no request sent.
6. **Relation to the `Ahrena Auto` switch.**
   - **Recommended: unchanged** [`06-auto-off-persona-unchanged.png`]. With Auto off the persona row stays visible and enabled, with no extra text. Reasons: the `Ahrena Auto` row itself says existing Auto chats and their delegated work continue when it is turned off, and the persona is read per turn, so it still shapes them; the sibling `Ahrena agent catalog` switch does not disable the `Ahrena Auto` row either, it only says "Requires" in its text; and the row stays a stable search target.
   - **Alternative: disabled** [`06b-alternative-disabled.png`]. Same row greyed and inert while Auto is off. Rejected: it would freeze a setting that still has an effect on chats that are running, and it needs an inert-with-tooltip reason the pattern does not have for a sibling toggle.
   - **Alternative: hidden.** Rejected: the row disappears from search and from the page, and the stored value would look reset.
7. **Search** [`07-search.png`]. Searching `persona` lists `Personalidade do Auto` (section `Labs`, `/settings/labs`, scope `environment-defaults`); picking it scrolls to the row and pulses it, as for its neighbours. This adds one `SETTINGS_SEARCH_ITEMS` entry, id `auto-persona`.

Inherited from `SettingsRow` and not redrawn: inert with a tooltip when the connection lacks write permission or an administrator manages the setting; inert and environment-wide (`Environment-wide setting. Select an environment to change it.`) in a project scope, because `autoPersona` is a server setting; when the selected environments differ, the trigger shows `Misto`, as `Agent feedback` does.

## Flow

```text
Settings > Labs > Beta
  row "Personalidade do Auto" shows Neutro            (state 1, nothing ever set)
    -> open the list                                   (state 4)
    -> pick Tech Lead
         exactly one server settings patch  { autoPersona: "delivery" }
         trigger shows Tech Lead at once               (state 3)
         on failure: toast "Configuração não salva", trigger returns to Neutro   (state 5)
    -> leave and reopen Settings: the row reads the server value, still Tech Lead
  picking the value already selected sends no patch
```

## Design questions for the owner

All answered on 2026-12-18.

1. **Select, placed after `Ahrena Auto`**: approved as drawn.
2. **Auto-off behaviour**: approved the recommended one, row unchanged (design 06). The disabled alternative (06b) and the hidden alternative were not chosen.
3. **pt-BR copy**: approved as drawn, including the helper line, `delivery` labelled `Tech Lead` and `product` labelled `Product Manager`.

## Approval

- Approved by: the design owner (Fernando).
- Date: 2026-12-18 ("gostei!").
- Approved as drawn, no changes asked.
- Chosen: the Select row `Personalidade do Auto` in Settings > Labs > Beta right under `Ahrena Auto`; options `Neutro` (default), `Product Manager`, `Tech Lead`; helper text as in the Copy table; design 06 (row unchanged when `Ahrena Auto` is off), not 06b (disabled).
- End-to-end skeleton: `scripts/scenarios/auto-persona-setting-persists.e2e.ts`, red until the contract layer.
