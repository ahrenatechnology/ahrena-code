# Wireframe: Auto display name (Settings > Labs > Beta, and every surface that shows Auto)

Issue: #460 (layer: wireframe), sub-issue of #458. Criteria served: #460/AC-1 to AC-4 visually, and #460/AC-6 (the owner approves before any UI code).
Status: **approved** by the design owner (Fernando) on 2026-12-20, as drawn, all 8 design questions decided as recommended. See [Approval](#approval).

#460/AC-1 to AC-4 served: a `Nome do Auto` field below the `Ahrena Auto` toggle that saves to the server setting and is read again after a restart (AC-1); a cleared field makes every surface show `Ahrena Auto` (AC-2); the composer's agent control, the agent shelf and the sidebar coordinator show the resolved name (AC-3); Settings search finds the field (AC-4).

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own. The review images were rendered in Chromium (Playwright, through the web app's browser test setup) from the app's own `SettingsSection`, `SettingsRow`, `AutoPersonaRow`, `DraftInput`, `InputGroup`, `Switch`, `ComposerControl`, `ThreadCoordinator`, `ChatStateIndicator` and toast components and the `index.css` tokens, in pt-BR, not drawn by hand. Where a component cannot show the new name yet (the surfaces still hardcode `Ahrena Auto`), the image reuses that component's own markup and classes with the name swapped; this is said under each image. The text face is the render machine's fallback for the app's system font stack. The images are PR evidence in `.github/pr-assets/460-auto-display-name/` (gitignored) and are not committed (AGENTS.md). UI text is pt-BR (what the person reads); identifiers and this prose are English.

## Where it lives

`Settings > Labs` (`LabsSettingsPanel`, section `Beta`). One new row, `Nome do Auto`, goes **right after the `Personalidade do Auto` row**, which itself sits right after `Ahrena Auto`, and before `Handoffs de continuação`. In code it is mounted next to `ScopedAutoPersonaRow` inside `AhrenaLabsSettings`, as a sibling of the persona row. The #460 text says "below the Ahrena Auto toggle": the name row is the second row below it. Nothing else in the panel moves.

```text
Beta
┌──────────────────────────────────────────────────────────────────────────────┐
│ Catálogo de agentes Ahrena                                          [ on  ●] │
├──────────────────────────────────────────────────────────────────────────────┤
│ Ahrena Auto                                                         [ on  ●] │
├──────────────────────────────────────────────────────────────────────────────┤
│ Personalidade do Auto                                           [ Neutro  v] │
├──────────────────────────────────────────────────────────────────────────────┤
│ Nome do Auto                                          [ Ahrena Auto         ] │   NEW
│ O nome com que o Auto aparece no compositor, na prateleira de agentes e na   │
│ barra lateral. Deixe vazio para usar Ahrena Auto. Até 40 caracteres. Vale    │
│ para todos os clientes deste servidor.                                       │
├──────────────────────────────────────────────────────────────────────────────┤
│ Handoffs de continuação                                             [ on  ●] │
└──────────────────────────────────────────────────────────────────────────────┘
```

Where the name shows (the three surfaces of #460/AC-3; the text of each is the only thing that changes, no layout moves):

```text
Composer controls     [ ▥ Agentes · Jarvis ]                     ComposerControl, span max-w-32 truncate
Agent shelf           card title, "Agente selecionado" title, prompt source line   AgentShelf, AgentPromptDialog
Sidebar thread row    [bot] Jarvis                               ThreadCoordinator, span truncate
```

## Control: `DraftInput` in a `SettingsRow`, the pattern of `Add project base directory`

A server-scoped free-text value in Settings is a `DraftInput` (`components/ui/draft-input.tsx`, over `Input`) in a `SettingsRow`, as the `Add project base directory` row in `SettingsPanels.tsx` does. The row reuses it as is: `size="sm"`, `className="w-full sm:w-72"`, `spellCheck={false}`, `aria-label`, the commit on blur and on Enter from `useCommitOnBlur` (no request per keystroke). The counter below needs the field inside an `InputGroup` with an inline-end `InputGroupAddon`, as the agent shelf search field already does. The row is `serverScoped` with `settingKeys={["autoDisplayName"]}` and `{...useSearchableSetting()("auto-display-name")}`, like `ScopedAutoPersonaRow`, and writes through `useUpdateScopedSettings()`.

Why a text field and not a Select: the name is free text. Why commit on blur and not a Save button: every other Settings row saves when the control settles, and `DraftInput` is the existing way to do that for text. Why no reset button: `Agent feedback` and the persona row have none, and here clearing the field is the reset (state 4).

Rules the field follows:

- **Placeholder is the fallback.** Empty, the field shows `Ahrena Auto` as a placeholder (muted), so the person sees what every surface will say. It is not a value: nothing is stored.
- **Trim.** `"  Jarvis  "` is stored as `Jarvis`. `useCommitOnBlur` hands `onCommit` the raw text, so the row's `onCommit` trims it and sends the trimmed value; the field then snaps back to the trimmed text. A value that is empty or only spaces is a clear.
- **Bound: 40.** The input has `maxLength={40}`, from the contract's exported constant: typing and pasting stop at 40 characters, so a longer name can never be committed. The cap counts raw characters, so spaces around the name count until the commit trims them. From 32 characters on, a counter `n/40` shows inside the field on the right, muted, so the stop is not a silent surprise (image 04).
- **No request when nothing changed.** `useCommitOnBlur` already skips a commit whose raw text equals the value; the row's `onCommit` must also compare the trimmed text with the server's value, because `"  Jarvis  "` over a stored `Jarvis` differs raw but is the same name. Equal means no patch (as the persona Select does when the same option is picked).
- **Width.** The field keeps `sm:w-72`, as `Add project base directory` has. A name near 40 characters does not fit at that width: the text scrolls inside the field and the counter stays visible (image 04). See design question 7.
- **Escape** is not drawn: `useCommitOnBlur` has no revert key, and this row does not add one.

## Copy

| Where                                         | English source (`gt`)                                                                                                                                                   | pt-BR                                                                                                                                                                                         |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Row title, search title (`msg`), `aria-label` | `Auto name`                                                                                                                                                             | `Nome do Auto`                                                                                                                                                                                |
| Helper line under the title (description)     | `The name Auto shows in the composer, the agent shelf and the sidebar. Leave it empty to use Ahrena Auto. Up to 40 characters. Applies to every client of this server.` | `O nome com que o Auto aparece no compositor, na prateleira de agentes e na barra lateral. Deixe vazio para usar Ahrena Auto. Até 40 caracteres. Vale para todos os clientes deste servidor.` |
| Placeholder, empty                            | `Ahrena Auto` (the existing key; the product name stays in every language)                                                                                              | `Ahrena Auto`                                                                                                                                                                                 |
| Placeholder, environments disagree            | `Mixed` (existing key)                                                                                                                                                  | `Misto`                                                                                                                                                                                       |
| Counter                                       | `${{ count }}/40`, not translated text                                                                                                                                  | `n/40`                                                                                                                                                                                        |
| Search terms (`msg`)                          | `Auto name rename call assistant coordinator display label`                                                                                                             | `Auto nome renomear chamar assistente coordenador rótulo`                                                                                                                                     |
| Save failure toast                            | existing: title `Setting not saved`, description `Could not save on ${label}: ${message}`                                                                               | existing: `Configuração não salva`, `Não foi possível salvar em <ambiente>: <motivo>`                                                                                                         |

The English `Ahrena Auto` and `Mixed` keys already exist in the catalogs (pt-BR `Ahrena Auto` and `Misto`), and the app's own pt-BR word for the shelf is `prateleira` (`Prateleira de agentes`, `Abrir prateleira de agentes`), which the helper line follows. Only `Auto name`, the helper line and the search terms are new keys (`vp run i18n:generate`, then pt-BR by hand, per `14_i18n.md`). The feature name (the `Ahrena Auto` toggle label) and its disabled messages stay unchanged, per #460. The row title says `Nome do Auto`, as #460 names it, matching the row `Personalidade do Auto` next to it.

## States of the field

Review images are named in brackets, all in `.github/pr-assets/460-auto-display-name/` (gitignored PR evidence). Image 03 shows the focused field with the typed text, the spaces included; the spaces are invisible by nature.

1. **Empty, never set** [`01-empty-fallback.png`]. The server never set `autoDisplayName`, so the field is empty and shows the muted placeholder `Ahrena Auto`. Every surface says `Ahrena Auto` (see [Surfaces](#surfaces)).
2. **Filled, `Jarvis`** [`02-filled-jarvis.png`]. The field shows `Jarvis` as a value (full-strength text). Same after a restart: the row reads the server value.
3. **Typing** [`03-focused-typing.png`]. Focused, `  Jarvis  ` with the spaces. Nothing is sent while typing. On blur or Enter the value is trimmed to `Jarvis`, one patch `{ autoDisplayName: "Jarvis" }` is sent, and the field shows `Jarvis`.
4. **Cleared**. The person deletes the text (or leaves only spaces) and blurs: one patch `{ autoDisplayName: "" }`, the field is empty again and shows the placeholder, which is state 1 (same image). Every surface goes back to `Ahrena Auto`.
5. **At the limit** [`04-at-limit-40.png`]. Input stops at 40 characters; paste is cut at 40. The counter `n/40` shows inside the field from 32 characters. The image shows a 39-character name; at 40 the counter reads `40/40` and further typing is ignored. At the field's `sm:w-72` the 39-character name is already wider than the field and scrolls, with the counter kept at the right edge. There is no error message and no red state: the value never becomes invalid, so there is nothing to refuse after the fact.
6. **Saving: no state of its own.** `useUpdateScopedSettings()` writes optimistically (`pendingScopedWritesAtom`, read by `SettingsScopeContext`), so the field already shows the committed text. The row has no spinner or pending label, and none is invented here, as in the persona wireframe.
7. **Error** [`05-error-not-saved.png`]. The existing error toast, title `Configuração não salva`, description `Não foi possível salvar em <ambiente>: <motivo>`. The draft was cleared on blur, so the field falls back to the value the server still has (for a first save, empty with the placeholder). When the connection has no write permission the same toast comes with the reason and no request is sent. The image shows the real toast, rendered next to the section as it appears at the window's top right.
8. **`Ahrena Auto` is off** [`06-auto-off-name-unchanged.png`]. **Recommended: unchanged**, the same decision as the persona row (approved 2026-12-18): the field stays visible and enabled with no extra text. Reasons: the `Ahrena Auto` row says existing Auto chats and their delegated work continue when it is turned off, and those chats still show the name in the sidebar and the shelf; the row stays a stable search target; and the stored name must not look reset. The alternatives (greyed and inert, or hidden) are rejected for the reasons the persona wireframe gave.
9. **No write permission, or an administrator manages the setting** [`08-no-write-permission.png`]. Inherited from `SettingsRow` and not redesigned: the control is inert at 50% opacity with a tooltip (`This connection lacks permission to change settings on …` or `Managed by …`). The image is the real inert state of the row, with the tooltip shown on hover.
10. **Environments disagree** [`07-mixed.png`]. With several environments selected and different names, the field is empty with the placeholder `Misto`, as `Add project base directory` does. Committing a value writes it to all selected environments.
11. **Project scope.** Inherited and not redrawn: `autoDisplayName` is a server setting, not a project-scoped one, so in a project scope the row is inert with `Environment-wide setting. Select an environment to change it.`

## Surfaces

Every surface shows the **resolved name**: the trimmed `autoDisplayName` of the environment that owns the chat, or `Ahrena Auto` when it is empty. Each surface reads it from its own environment's settings (the shelf already does this with `useEnvironmentSettings(environmentId, …)`), so with two environments the sidebar can show `Jarvis` on one thread and `Ahrena Auto` on another; this follows from the setting being per server (design question 4).

Below, "default" is what the code shows today.

### Composer agent control (`AgentShelf` trigger, in `ComposerControlsBar`) [`10-composer-trigger.png`]

Today the trigger reads `Agentes · Ahrena Auto` for an Auto chat. The first word is `Agentes` for Auto, not `Auto`: the branch `currentId === AHRENA_AUTO_ID && currentAgent ? "Auto" : "Agents"` is never true because `ahrena:auto` is not in `FRAMEWORK_AGENTS`. This wireframe keeps that as it is and changes only the second span. `nameOf(id, autoName)` already takes the Auto name as a parameter; the trigger and the aside title pass the literal `gt\`Ahrena Auto\`` today, and the card title and the prompt source line are literals.

| State           | Trigger                                                              |
| --------------- | -------------------------------------------------------------------- |
| Default         | `▥ Agentes · Ahrena Auto`                                            |
| `Jarvis`        | `▥ Agentes · Jarvis`                                                 |
| Long name (30+) | the second span is `max-w-32 truncate`: `▥ Agentes · Coordenadora …` |
| Compact (`xs`)  | same text at the compact size                                        |

The `aria-label` `Open agent shelf` does not carry the name and does not change. The image renders the real `ComposerControl` with the trigger's own icon and spans, one row per state, with the name swapped; annotations above each row are not part of the app.

### Agent shelf, dialog (`AgentShelf`) [`11-shelf-card-aside.png`]

Three places in the dialog say `Ahrena Auto` today and all three take the resolved name:

| Place                                                                                                                               | Today                                         | With `Jarvis`                            |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------- |
| The Auto card title (`<strong>`)                                                                                                    | `Ahrena Auto`                                 | `Jarvis`                                 |
| Title of the `Agente selecionado` aside (`<h3>`) when Auto is picked                                                                | `Ahrena Auto`                                 | `Jarvis`                                 |
| Prompt source line in the `Agent prompt` dialog (`AgentPromptDialog` `source`, now the literal `Ahrena Auto · global instructions`) | `Ahrena Auto · global instructions · 116a84a` | `Jarvis · global instructions · 116a84a` |

The card text under the title (`Escolhe e delega ao agente certo a cada etapa…`), the `Ahrena · compatibilidade` card and the disabled messages (`Novas seleções do Auto estão desativadas em Configurações → Labs …`) stay as they are: they name the feature, not the coordinator. Neither the card title nor the aside title truncates today; they wrap, and with the 40-character cap they stay inside the card (the image shows `Jarvis` and a 39-character name). No truncation is added. The card text and the other cards in the image are the app's own strings and data. The image frames the shelf in a plain bordered panel in place of the dialog, with the card grid and aside markup of `AgentShelf`; the source line is placed under the aside only so the three texts can be compared in one picture; in the app it is the line inside the `Agent prompt` dialog. The dialog title `Agent prompt · auto` and the prompt file name `auto` are internal ids and do not change.

### Sidebar thread row (`ThreadCoordinator`, via `SidebarThreadRow`) [`12-sidebar-coordinator.png`]

Today an Auto chat shows a bot icon and `Ahrena Auto` (the `Auto · <specialist>` label in the code is never reached for Auto, for the same reason as above). The text span is `truncate` inside a `min-w-0` row, so a long name is cut with an ellipsis and the status on the right keeps its place.

| State     | Row                                                    |
| --------- | ------------------------------------------------------ |
| Default   | `[bot] Ahrena Auto`                                    |
| `Jarvis`  | `[bot] Jarvis`                                         |
| Long name | `[bot] Assistente de Opera…` (truncated, status stays) |

`ThreadCoordinator` renders only in the sidebar's chat-groups view (`SidebarThreadRow` shows it when `organizationStatus`, which `Sidebar` sets from `chatGroupsEnabled`); the other view shows no coordinator and is unchanged. The `aria-label` `Coordinating agent: ${name}` (pt-BR `Agente coordenador: ${name}`) carries the resolved name. Rows of chats coordinated by a specialist (`Athena`, …) are not Auto and do not change. The first row of the image is the real `ThreadCoordinator` and `ChatStateIndicator` in a card with the row's own classes; the other two reuse the coordinator's markup with the name swapped. The thread title is sample text.

### Delegation titles

`Jarvis → <specialist>: <task>` is a title the server writes (#459). The web shows it as received, as it shows every server-authored title; nothing is drawn or changed in the web for it.

## Search

Searching `nome do auto` (or `renomear`, `rename`) lists `Nome do Auto` (section `Labs`, `/settings/labs`, scope `environment-defaults`). Picking it scrolls to the row and pulses it, as for its neighbours. This adds one `SETTINGS_SEARCH_ITEMS` entry, id `auto-display-name`, title `msg("Auto name")`, placed after `auto-persona`. The row spreads `searchable("auto-display-name")` for its `id` and `title`.

## Flow

```text
Settings > Labs > Beta
  row "Nome do Auto" empty, placeholder "Ahrena Auto"            (state 1)
    -> type "  Jarvis  ", blur or Enter                          (state 3)
         exactly one server settings patch  { autoDisplayName: "Jarvis" }
         field shows "Jarvis" at once                            (state 2)
         on failure: toast "Configuração não salva", field returns to the server value  (state 7)
    -> composer control reads "Agentes · Jarvis"; shelf, prompt source line and sidebar row read "Jarvis"
    -> restart the app: the row reads the server value, still "Jarvis"; surfaces read "Jarvis"
    -> clear the field (or only spaces), blur
         one patch { autoDisplayName: "" }, field empty with placeholder      (state 4)
         every surface reads "Ahrena Auto" again
  typing past 40 characters is not accepted                       (state 5)
  blur with the same trimmed value sends no patch
```

## Contract (confirmed by #459, merged in #464)

The server Plan is on `main`. The web layer needs the following from it, and `packages/contracts/src/settings.ts` provides it, except the one export in A3.

- **A1. Confirmed.** The key is `autoDisplayName` on `ServerSettings` (a `TrimmedString`), optional on `ServerSettingsPatch`, patched through the existing server settings patch and read through `useScopedSettings` like `autoPersona`. Writing it needs only the settings scope, the same as `frameworkAutoEnabled`, so the row's no-permission state (image 08) is the inherited one.
- **A2. Confirmed.** Unset decodes to `""` (decoding default). "Cleared" is sent as `""`, not `null`.
- **A3. Confirmed, with one change in this PR.** `resolveAutoDisplayName(settings)` returns the trimmed name or `DEFAULT_AUTO_DISPLAY_NAME` (`Ahrena Auto`), and both are exported. Every web surface calls the resolver instead of repeating the rule; the web does not own the fallback text. `AUTO_DISPLAY_NAME_MAX_LENGTH` (40) is not exported. The code layer exports it, a one-line change in `packages/contracts`, so the field's `maxLength` and counter use the contract's constant. Not done in this layer.
- **A4. Confirmed.** The contract trims and rejects more than 40 characters on decode, for the settings and for the patch. The web trims and caps first so the field and the server agree on what is stored, and a patch can never carry a 41st character.
- **A5. Confirmed.** The resolver takes one settings object, so each surface passes the settings of the environment that owns the chat.
- **A6. Older servers.** #464 added no capability flag for the name. The web reads settings through the contract schema, which defaults a missing key to empty, so an older server reads as never set and every surface says `Ahrena Auto`. Saving to an older server has no signal; this matches the persona row, which has no gate either. See design question 8.

## Design questions for the owner

1. **Placeholder vs. value for the default.** Drawn: the empty field shows `Ahrena Auto` as a placeholder, so nothing is stored for the default. Alternative: pre-fill `Ahrena Auto` as real text. Recommended: placeholder, because a pre-filled value cannot tell "never set" from "set to the default" and clearing would then be the same as setting it. **Decided 2026-12-20: placeholder.**
2. **The 40-character stop.** Drawn: `maxLength` plus a counter from 32 characters. Alternatives: the cap with no counter (simpler, silent), or accept any length and show an inline error past 40 (matches "not accepted" literally, adds an invalid state). Recommended: cap plus counter. **Decided 2026-12-20: `maxLength` 40 with the `n/40` counter shown from 32 characters.**
3. **Prompt source line.** #460 lists it among the surfaces, so it is drawn as `Jarvis · global instructions`. The prompt text below it still says `You are Ahrena Auto` (model-facing, out of scope in #458), so the line and the text can disagree. Alternatives: keep the line fixed as `Ahrena Auto · global instructions`, or show `Jarvis (Ahrena Auto) · global instructions`. Recommended: as drawn, because the line labels the agent the person sees, not the file; settle it if the mismatch bothers you. **Decided 2026-12-20: `<name> · global instructions`, prompt text unchanged.**
4. **Name per environment.** With several environments connected, the sidebar and shelf show each chat's own environment's name. Alternative: one name for all. Recommended: per environment, which is what a server setting gives with no extra machinery; the field already says `Vale para todos os clientes deste servidor`. **Decided 2026-12-20: per environment.**
5. **`Ahrena Auto` off.** Drawn as unchanged (state 8), as approved for the persona row. Say if you want the greyed alternative. **Decided 2026-12-20: the row stays editable with Auto off (state 8, unchanged).**
6. **pt-BR copy.** Title `Nome do Auto`, the helper line and the search terms in the Copy table. The helper line says `prateleira de agentes`, the app's own pt-BR word for the shelf, not `estante`. **Decided 2026-12-20: the pt-BR copy of the Copy table.**
7. **Field width for long names.** At `sm:w-72` a name near 40 characters scrolls inside the field (image 04). Alternatives: widen this row's field (about `sm:w-96`) so 40 characters show whole, at the cost of a different width from the neighbouring rows. Recommended: keep `w-72`, because the full name is visible on the surfaces and the counter shows the limit. **Decided 2026-12-20: `sm:w-72`.**
8. **Older servers.** The row stays editable against a server that does not know `autoDisplayName`, as the persona row does. Alternative: gate the row on a capability flag, which #464 did not add. Recommended: no gate in this layer; add one only with a flag on the server. **Decided 2026-12-20: no older-server gate in this layer.**

## Approval

- Approved by: Fernando, the design owner.
- Date: 2026-12-20.
- Chosen: approved as drawn at a840063327 (before the rebase onto main); all 8 design questions decided as recommended (see each question above).
- End-to-end skeleton: `scripts/scenarios/auto-display-name-persists.e2e.ts`, red until the contract and web layers are in.
