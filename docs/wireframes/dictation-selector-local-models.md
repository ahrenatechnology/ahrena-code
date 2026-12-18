# Wireframe: local models in the dictation selector (Settings > Voice > Transcription)

Issue: #399 (layer: wireframe), sub-issue of #395. Story criteria served: AC1-AC7 of #395.
Status: **awaiting approval** by the design owner. Nothing in this file is an approval; see [Approval](#approval).

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own: the review images were rendered from the real `SettingsSection`, `SettingsRow`, `Select` (`SelectGroup`, `SelectGroupLabel`, `SelectItem`), `Button` and `Skeleton` components and `index.css` tokens, not drawn by hand. The progress bar is the `ModelCard` markup (`role="progressbar"`, `bg-muted` track, `bg-primary` fill). On-screen copy is English, like the rest of the panel (`gt`/`T`); it goes through the i18n flow in [14_i18n.md](../internals/14_i18n.md) when the components layer lands. Identifiers and this prose are English.

## Where it lives

The `Transcribe with` row in the `Transcription` section of `VoiceSettingsPanel` (`apps/web/src/components/settings/VoiceSettingsPanel.tsx`). Nothing else on the page moves. The row keeps its `Select`; it gains one group of options per environment and a progress/message area under its helper line.

```text
Transcription
┌──────────────────────────────────────────────────────────────────────────────┐
│ Transcribe with                                          [ Apple Speech   v] │
│ Where your speech is turned into text.                                       │
│ ── message area: progress, cancelled or failed (only when there is one) ──   │  NEW
│ [≡ All models]                                                               │  NEW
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

| Where                                  | English source (`gt`)                                                                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Group label, one environment           | `Local models`                                                                                                                                                  |
| Group label, several environments      | `Local models on <environment>`                                                                                                                                 |
| Item name                              | the catalog name (`Whisper Large v3 Turbo`, `Nemotron Streaming 3.5`), not translated                                                                           |
| Item hint, not downloaded              | `<size> · Not downloaded`                                                                                                                                       |
| Item hint, downloaded                  | `<size> · Downloaded`                                                                                                                                           |
| Item hint, the other model downloading | `<size> · Wait for the current download` (item disabled)                                                                                                        |
| Item hint, catalog still loading       | a `Skeleton` bar in place of the hint                                                                                                                           |
| Item hint, host cannot run models      | `Not available on this environment` (item disabled)                                                                                                             |
| Trigger                                | the active model's name, with `CpuIcon`; the environment label as today when the active model is not one of these two                                           |
| Helper, several environments, active   | `<model> runs on <environment>.`                                                                                                                                |
| Progress text                          | existing `<percent>% downloaded` and `Verifying download…`, plus `Downloading <model> (<size>). It becomes your choice when the download finishes.`             |
| Cancel button `aria-label`             | existing `Cancel <model> download`                                                                                                                              |
| Cancelled                              | `Download cancelled. <previous choice> is still selected.` (`Download cancelled. Nothing was changed.` when it was Not set)                                     |
| Failed                                 | `Could not download <model>: <reason>. <previous choice> is still selected.` + button `Try again`; the existing toast `Could not download the model` also fires |
| Unsupported, helper                    | `<environment> can’t transcribe audio locally: <reason>. Apple Speech and cloud providers still work.` (existing sentence, extended)                            |
| Link under the helper                  | `All models` (`aria-label` `Browse all transcription models`)                                                                                                   |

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
10. **Models list** (AC7). The `Models` row below is unchanged and still lists every catalog model. The `All models` link under the helper scrolls to it with `scrollToSettingsTarget("speech-models")`, the mechanism settings search already uses. See design question 1.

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
    -> All models: scroll to the Models row                                      (state 10)
  restart: the same choice is shown; never changed still reads Not set           (AC6)
```

## Other clients (Hit every surface)

- **Web**: this wireframe.
- **Desktop**: wraps the web panel, so it follows. `apps/desktop/src/speech/AppleSpeech.ts` (IPC) supplies Apple Speech and the `On this Mac` group; no separate selector.
- **`apps/mobile-nitro`**: `VoiceScreens.tsx`, `Transcribe on` (`GroupedSection`: `This device` and one row per environment), then `EnvironmentMethodSection` with `LocalModelMethodRow` (one `Local model` row that opens the `VoiceModels` screen) and the cloud row.
- **`apps/mobile`**: `SettingsVoiceRouteScreen.tsx`, `Transcribe on` (`This device` and `EnvironmentChoice`), then `EnvironmentMethodSection` with `LocalModelChoice` in `VoiceModelSection.tsx` (opens `SettingsVoiceModels`).
- Both mobile clients choose a destination first and a method second, with one generic `Local model` row, so Whisper and Nemotron are not named options there either. They need their own wireframe and plan; they are not drawn here.
- **Settings search** (`apps/web/src/components/settings/settingsSearch.ts`): add `whisper nemotron local model download` to the search terms of `voice-transcription-destination`.
- **First-run setup** (`apps/web/src/components/chat/VoiceInputSetup.tsx`) downloads a recommended model from the composer: a separate flow, unchanged.
- **Docs**: `docs/user/voice-input.md` mentions `Transcribe with`; check it when the components layer lands.
- **Providers**: not applicable (speech models, not chat providers).

## Design questions for the owner

1. **Reaching the Models list with Apple Speech chosen (AC7).** The `Models` row is rendered only when the chosen destination is a supported environment (`prepared`), so a Builder on Apple Speech has no `All models` target. Recommended: show the `Models` row whenever a connected environment can run local models, bound to the chosen environment or, when none is chosen, the first supported one. Alternative: keep the row as it is and make `All models` choose that environment, which changes the destination as a side effect. Recommended because a link that moves the Builder to another destination surprises.
2. **`On an environment` group.** Recommended: keep it as is, for the other catalog models the Models list can select. Alternative: drop it and show the environment's active model under `Local models`.
3. **Environment in the trigger.** Recommended: model name only in the trigger, environment in the helper (design 06b), because `MacBook Pro` truncates at the trigger's `max-w-72` next to a model name. Alternative: a muted ` on <environment>` suffix like the cloud choices, with a wider trigger.
4. **Failure and cancel messages are not persisted.** The contract has no failed state (`downloadable`, `downloading`, `verifying`, `installed`); the message lives in the client until the next pick or reload. Recommended: accept this, no contract change. Alternative: a server-side last-error field, which is a contract change.
5. **Catalogs of other environments.** The panel loads a catalog only for the chosen environment (`useVoiceModels(prepared)`). Showing downloaded state for every environment in the open list needs one catalog request per connected environment when the list opens; the wireframe shows a skeleton hint while it loads. Recommended: accept it; it is a state-layer cost.
6. **Sizes.** The app shows MiB (`845 MB`, `716 MB`). Recommended: keep the app's formatter, not the story's decimal figures.

## Approval

Not approved yet. To be filled by the layer on the design owner's answer: who approved, when, as drawn or with which changes, and the choices made on the questions above.

End-to-end skeleton: not written yet; it is written red against the approved wireframe in `scripts/scenarios/` after the approval.
