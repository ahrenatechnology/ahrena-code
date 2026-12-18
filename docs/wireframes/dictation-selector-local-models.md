# Wireframe: local models in the dictation selector (Settings > Voice > Transcription)

Issue: #399 (layer: wireframe), sub-issue of #395. Story criteria served: AC1-AC7 of #395.
Status: **approved** by the design owner (Fernando) on 2026-12-18, as drawn at 32b2998a, with the decisions in [Approval](#approval). The end-to-end skeleton is written red against it.

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own: the review images were rendered from the real `SettingsSection`, `SettingsRow`, `Select` (`SelectGroup`, `SelectGroupLabel`, `SelectItem`), `Button` and `Skeleton` components and `index.css` tokens, not drawn by hand. The progress bar is the `ModelCard` markup (`role="progressbar"`, `bg-muted` track, `bg-primary` fill). On-screen copy is English, like the rest of the panel (`gt`/`T`); it goes through the i18n flow in [14_i18n.md](../internals/14_i18n.md) when the components layer lands. Identifiers and this prose are English.

## Where it lives

The `Transcribe with` row in the `Transcription` section of `VoiceSettingsPanel` (`apps/web/src/components/settings/VoiceSettingsPanel.tsx`). Nothing else on the page moves. The row keeps its `Select`; it gains one group of options per environment and a progress/message area under its helper line.

```text
Transcription
┌──────────────────────────────────────────────────────────────────────────────┐
│ Transcribe with                                          [ Apple Speech   v] │
│ Where your speech is turned into text.                                       │
│ ── message area: progress, cancelled or failed (only when there is one) ──   │  NEW
│ [≡ All models]   (a button, styled as a link)                                │  NEW
├──────────────────────────────────────────────────────────────────────────────┤
│ Language, Silence filtering, Remove filler words ...                         │
│ Models   (existing row, unchanged)                                           │
└──────────────────────────────────────────────────────────────────────────────┘

Open list (order is new in the middle):
  Off
  On this Mac            Apple Speech
  Local models [on <environment>]     NEW, one group per environment
      Whisper Large v3 Turbo   845 MB · Not downloaded            (download icon)
      Nemotron Streaming 3.5   716 MB · Downloaded                (check icon)
  On an environment      one item per environment   (unchanged)
  Cloud via <environment>                               (unchanged)
```

## Control: the existing Select, two-line items

`Select` + `SelectGroup` + `SelectGroupLabel` + `SelectItem`, as today. An item with a name and a muted `text-xs` hint is the pattern of the `Dictation shortcut` row in the same file. A model item adds one trailing icon (`DownloadIcon` for a pick that will download, `CheckIcon` for one already on disk, none otherwise). The group label reads `Local models` with one environment and `Local models on <environment>` with more than one, because the choice is per environment. Local-model groups sit right after `On this Mac`, so the models are next to Apple Speech (AC1).

Picking a model maps to the existing `environment` destination for that environment plus that environment's `speechModelId` (`selectEnvironmentSpeechModel`, or `downloadEnvironmentSpeechModel` when it is not on disk). No contract change is expected; the contract layer confirms it.

Sizes use the app's own `formatSize` (MiB): Whisper Large v3 Turbo shows `845 MB` and Nemotron Streaming 3.5 shows `716 MB`, not the ~886 MB and ~751 MB of the story, which are decimal megabytes of the same files (`apps/server/src/speech/catalog.json`).

## Copy

| Where                                     | English source (`gt`)                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Group label, one environment              | `Local models`                                                                                                                                                     |
| Group label, several environments         | `Local models on <environment>`                                                                                                                                    |
| Item name                                 | the catalog name (`Whisper Large v3 Turbo`, `Nemotron Streaming 3.5`), not translated                                                                              |
| Item hint, not downloaded                 | `<size> · Not downloaded`                                                                                                                                          |
| Item hint, downloaded                     | `<size> · Downloaded`                                                                                                                                              |
| Item hint, the other model downloading    | `<size> · Wait for the current download` (item disabled)                                                                                                           |
| Item hint, catalog still loading          | a `Skeleton` bar in place of the hint                                                                                                                              |
| Item hint, host cannot run models         | `Not available on this environment` (item disabled)                                                                                                                |
| Trigger                                   | the active model's name, with `CpuIcon`; the environment label as today when the active model is not one of these two                                              |
| Helper, several environments, active      | `<model> runs on <environment>.`                                                                                                                                   |
| Progress text                             | existing `<percent>% downloaded` and `Verifying download…`, plus `Downloading <model> (<size>). It becomes your choice when the download finishes.`                |
| Cancel button `aria-label`                | existing `Cancel <model> download`                                                                                                                                 |
| Cancelled                                 | `Download cancelled. <previous choice> is still selected.` (`Download cancelled. Nothing was changed.` when it was Not set)                                        |
| Failed                                    | `Could not download <model>: <reason>. <previous choice> is still selected.` + button `Try again`; the existing toast `Could not download the model` also fires    |
| Unsupported, helper                       | `<environment> can’t transcribe audio locally: <reason>. Apple Speech and cloud providers still work.` (existing sentence, extended)                               |
| Button under the helper, styled as a link | `All models`: role `button`, because it scrolls in the page and goes nowhere else (`aria-label` `Browse all transcription models`)                                 |
| Model item `aria-label`                   | the catalog name, so the accessible name is the model alone; the hint is the item's description (`aria-describedby` on the hint), so size and state stay reachable |

## States

Review images are named in brackets; they are rendered from the real components and are PR evidence, not committed (AGENTS.md, "Plans and work artifacts").

1. **Default, never changed** [`01-default-not-set`]. The trigger reads `Not set`, as today (no stored choice, `offerFirstRunSetup`); nothing is preselected and nothing is downloaded on its own (AC6). The first dictation still opens Settings at this row.
2. **Open list, one environment** [`02-popup-single-environment`]. Local models right after Apple Speech, each with its size and downloaded state (AC1). Whisper shows the download icon, Nemotron the check.
3. **Open list, several environments** [`03-popup-multiple-environments`]. One group per environment. An environment whose catalog is still loading shows skeleton hints; one that cannot run models shows disabled items with the reason.
4. **Downloading** [`04-downloading`]. The trigger keeps the previous choice (Apple Speech here). The message area shows the progress bar, the percentage, the sentence that the model becomes the choice when it finishes, and a cancel icon button (AC2, AC4). **Verifying** [`04b-verifying`] is the same area with `Verifying download…`.
5. **Open list during a download** [`05-popup-while-downloading`]. The other model is disabled with `Wait for the current download`, because the existing controls allow one download at a time (`controlsDisabled`); Apple Speech, Off, environments and cloud stay selectable. Choosing one of them while a download runs does not cancel it.
6. **Downloaded and active** [`06-active-whisper`, `06b-active-nemotron-multi-env`]. When the download completes the server makes the model the active `speechModelId` (since #392) and the trigger shows it, with no second action (AC2). Picking a model already on disk does the same at once (AC3). After a restart the trigger shows the same model, because the destination is the stored client choice and the model is the environment's stored `speechModelId` (AC6). With several environments the helper says which one runs it.
7. **Cancelled** [`07-cancelled`]. The download stops, the previous choice stays, and a quiet message says so (AC4).
8. **Failed** [`08-failed`]. The previous choice stays, the message area shows the error in `text-destructive` with a `Try again` button (AC4). The existing error toast fires too, as the Models list does today.
9. **Host cannot run local models** [`09-unsupported-popup`, `09b-unsupported-closed`]. Both models are shown disabled with the reason; Apple Speech and the cloud providers stay selectable (AC5). The reason is the server's `SpeechUnsupportedPlatformError` text (`voice transcription is not available on <platform>-<arch>`), shown in the helper for the chosen environment.
10. **Models list** (AC7, decided in question 1). The `Models` row still lists every catalog model. It is shown whenever any connected environment can run a local model, including when Apple Speech, Off or Not set is chosen; it is bound to the chosen environment or, when none is chosen, to the first supported one. Showing it never changes the transcription destination. The `All models` button under the helper (styled as a link) scrolls to it with `scrollToSettingsTarget("speech-models")`, the mechanism settings search already uses, so the button always has a destination, and it moves focus to that row. When no connected environment can run a local model, the button is not shown.

Inherited from `SettingsRow` and not redrawn: inert with a tooltip when the connection lacks write permission; the `Manage key` icon button beside the trigger for cloud choices.

## Flow

```text
Settings > Voice > Transcription > Transcribe with
  trigger shows Not set / Apple Speech / ...            (state 1)
    -> open the list                                    (states 2, 3)
    -> pick a model already downloaded                  (AC3)
         destination = environment, speechModelId = model
         trigger shows the model at once                (state 6)
    -> pick a model not downloaded                      (AC2)
         download starts; trigger keeps the previous choice; progress + cancel   (state 4)
           complete  -> server makes it the active model; trigger shows it       (state 6)
           cancel    -> previous choice kept; quiet message                      (state 7)
           fail      -> previous choice kept; error + Try again (+ toast)        (state 8)
    -> pick a disabled item: nothing happens (items are inert)                   (states 5, 9)
    -> All models (button): scroll to the Models row and focus it, shown whenever an environment can
       run local models, whatever destination is chosen; the destination is
       never switched by this button                                              (state 10)
  restart: the same choice is shown; never changed still reads Not set           (AC6)
```

## Other clients (Hit every surface)

- **Web**: this wireframe.
- **Desktop**: wraps the web panel, so it follows. `apps/desktop/src/speech/AppleSpeech.ts` (IPC) supplies Apple Speech and the `On this Mac` group; no separate selector.
- **`apps/mobile-nitro`**: `VoiceScreens.tsx`, `Transcribe on` (`GroupedSection`: `This device` and one row per environment), then `EnvironmentMethodSection` with `LocalModelMethodRow` (one `Local model` row that opens the `VoiceModels` screen) and the cloud row.
- **`apps/mobile`**: `SettingsVoiceRouteScreen.tsx`, `Transcribe on` (`This device` and `EnvironmentChoice`), then `EnvironmentMethodSection` with `LocalModelChoice` in `VoiceModelSection.tsx` (opens `SettingsVoiceModels`).
- Both mobile clients choose a destination first and a method second, with one generic `Local model` row, so Whisper and Nemotron are not named options there either. **Out of scope for #395**: the owner will open a separate issue, with its own wireframe and plan. They are not drawn here and no layer of #395 touches `apps/mobile` or `apps/mobile-nitro`.
- **Settings search** (`apps/web/src/components/settings/settingsSearch.ts`): in scope, for the components or state layer: add `whisper nemotron local model download` to the search terms of `voice-transcription-destination`.
- **First-run setup** (`apps/web/src/components/chat/VoiceInputSetup.tsx`) downloads a recommended model from the composer: a separate flow, unchanged.
- **Docs**: in scope, for a later layer: update `docs/user/voice-input.md`, which mentions `Transcribe with`, to say that Whisper Large v3 Turbo and Nemotron Streaming 3.5 are picked there and download on first pick.
- **Providers**: not applicable (speech models, not chat providers).

## Design questions for the owner

1. **Reaching the Models list with Apple Speech chosen (AC7).** The `Models` row is rendered only when the chosen destination is a supported environment (`prepared`), so a Builder on Apple Speech has no `All models` target. Recommended: show the `Models` row whenever a connected environment can run local models, bound to the chosen environment or, when none is chosen, the first supported one. Alternative: keep the row as it is and make `All models` choose that environment, which changes the destination as a side effect. Recommended because a link that moves the Builder to another destination surprises.
2. **`On an environment` group.** Recommended: keep it as is, for the other catalog models the Models list can select. Alternative: drop it and show the environment's active model under `Local models`.
3. **Environment in the trigger.** Recommended: model name only in the trigger, environment in the helper (design 06b), because `MacBook Pro` truncates at the trigger's `max-w-72` next to a model name. Alternative: a muted ` on <environment>` suffix like the cloud choices, with a wider trigger.
4. **Failure and cancel messages are not persisted.** The contract has no failed state (`downloadable`, `downloading`, `verifying`, `installed`); the message lives in the client until the next pick or reload. Recommended: accept this, no contract change. Alternative: a server-side last-error field, which is a contract change.
5. **Catalogs of other environments.** The panel loads a catalog only for the chosen environment (`useVoiceModels(prepared)`). Showing downloaded state for every environment in the open list needs one catalog request per connected environment when the list opens; the wireframe shows a skeleton hint while it loads. Recommended: accept it; it is a state-layer cost.
6. **Sizes.** The app shows MiB (`845 MB`, `716 MB`). Recommended: keep the app's formatter, not the story's decimal figures.

## Approval

Approved by the design owner (Fernando) on 2026-12-18, as drawn at commit `32b2998a`, without changes to the drawing. Decisions on the questions above:

1. **Models list reach (blocking)**: adopt the recommendation. The full `Models` list is shown whenever any connected environment can run a local model, so `All models` always has a destination. The transcription destination is never switched without the Builder choosing it. Folded into state 10 and the flow.
2. **`On an environment` group**: keep it.
3. **Environment in the trigger**: the trigger shows the model name only; the environment is named in the helper.
4. **Failure and cancel messages**: client-only, not persisted; no contract change.
5. **Catalogs of other environments**: the per-environment downloaded-state cost lives in the state layer.
6. **Sizes**: keep the app's `formatSize` (`845 MB`, `716 MB`).

Also in scope for later layers: the settings search terms in `settingsSearch.ts` and `docs/user/voice-input.md` (see Other clients). `apps/mobile` and `apps/mobile-nitro` are out of scope for #395.

## End-to-end skeleton

`scripts/scenarios/dictation-selector-lists-local-models.e2e.ts`, written red against this wireframe. It stubs the `/api/voice/*` routes with a stateful catalog (Whisper not downloaded, Nemotron downloaded) so no real model is fetched, and walks states 1, 2, 6, 4, 7, 8, 10 and 9. It covers:

| Criterion | Covered by the scenario                                                                                                          | Not covered                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| AC1       | both models listed with size and downloaded state, in a `Local models` group                                                     | "right after Apple Speech": Apple Speech is a desktop IPC feature, absent in a browser; the component layer's stories cover the order |
| AC2       | download starts, progress shows, trigger keeps the previous choice, completion switches the trigger with no second action        | the real file transfer (stubbed: the scenario flips the stub to installed)                                                            |
| AC3       | pick a downloaded model, trigger shows it at once                                                                                | none                                                                                                                                  |
| AC4       | cancel and failure keep the previous choice, message shown, Try again on failure                                                 | none                                                                                                                                  |
| AC5       | both items disabled; the reason shown in the helper once the list is closed                                                      | "Apple Speech and cloud stay selectable": no Apple Speech in a browser; the component layer covers it                                 |
| AC6       | choice shown after a reload; `Not set` for a Builder who never changed it                                                        | persistence across a process restart (a reload reads the same stored choice)                                                          |
| AC7       | the `Models` row is shown with nothing chosen and the trigger still reads `Not set` (decision 1); `All models` moves focus to it | none                                                                                                                                  |
