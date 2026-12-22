# Wireframe: chat panel beside the workflow definition editor

Issue: #577 (layer: wireframe), sub-issue of #118. Criteria served: #577/AC-1 to AC-4.
Status: **approved** on 2026-12-22 by the tech lead, under the design owner's delegation.

This wireframe fixes structure, states and flow. Colour, type and motion stay the app's own. UI text is pt-BR (see [Copy](#copy)); identifiers and this prose are English. File names, ids and messages in the drawings are examples.

## Behaviour

```gherkin
Scenario: draft a workflow from a request in the editor's chat panel
  Given the workflow definition editor is open on a file, new or existing, with a chat panel on its right side
  When the person writes a request in the panel and sends it
  Then the panel shows it is working and the send is disabled until the reply
  And the returned source replaces the editor buffer as an unsaved edit
  And the returned problems are shown in the editor's existing problem list and markers
  And nothing is saved until the person saves with the existing save button or save chord

Scenario: a draft request fails
  Given the workflow definition editor with a chat panel and an editor buffer
  When the person sends a request and the draft fails
  Then the panel shows the error and the send is enabled again
  And the editor buffer is left exactly as it was
```

## Where it lives

The panel is a column on the right of the open file, inside `WorkflowDefinitionEditor`'s file surface. The list of files (no file open) has no buffer, so it has no panel.

```text
+ Workflows / Definitions / release.ts        [Code|Graph]  status  [Delete] [Save] +
| page banners (not connected, files do not fit together): full width, as today     |
+---------------------------------------------------------+-------------------------+
| editor's own banners (stale on disk, problem lists)     | Pedir alterações        |
|                                                         |                         |
| code editor (or graph)                                  | last request and result |
|                                                         |                         |
|                                                         | [ request textarea    ] |
|                                                         |                [Enviar] |
+---------------------------------------------------------+-------------------------+
```

- Fixed width, separated by a left border. No resize handle and no hide button.
- Below the `md` breakpoint the panel stacks under the editor, full width.
- The header does not change. Save and the save chord stay the only ways to save. **The panel has no save, apply or apply-and-save action.** The chord pressed with the focus in the textarea is the same editor chord as today.

## States of the panel

`Enviar` is enabled only when the request is not blank, no request is running, the environment is connected and no delete is in progress. Enter sends; Shift+Enter breaks the line; Enter while composing text (IME) does nothing.

### 1. Empty: existing file

```text
| Pedir alterações                                                |
| Descreva o que o workflow deve fazer. A resposta substitui o    |
| texto do editor, e nada é salvo até você salvar.                |
|                                                                 |
| [ O que este arquivo deve fazer?                              ] |
|                                                  [Enviar] (off) |
```

The buffer is the file. The header shows no status until the person edits.

### 2. Empty: new file

Same panel. The buffer is the new-file template, which the header already shows as `Alterações não salvas`. The request is sent with that template as the source.

### 3. Working

```text
| Pedir alterações                                                |
| Você pediu                                                      |
|   Abra um PR de release toda sexta.                             |
| (spinner) Escrevendo o rascunho…                                |
|                                                                 |
| [                                                     ] (off)   |
|                                                  [Enviar] (off) |
```

- The editor is **read-only** until the reply, so typing cannot be overwritten. Save keeps its current rules.
- No cancel.
- Leaving the file drops the reply. The existing leave-without-saving question still applies to a dirty buffer.

### 4. Drafted, no problems

```text
  [Code|Graph]   Alterações não salvas   [Delete] [Save] (on)
+-----------------------------------------+---------------------------------------+
| 1  const { workflow, agent } = Ahrena;  | Você pediu                            |
| 2  ...the returned source...            |   Abra um PR de release toda sexta.   |
|                                         | O rascunho substituiu o texto do      |
|                                         | editor. Leia o arquivo antes de       |
|                                         | salvar.                               |
|                                         | [Restaurar o texto anterior]          |
|                                         | [                                   ] |
|                                         |                        [Enviar] (off) |
+-----------------------------------------+---------------------------------------+
```

- The unsaved edit shows where unsaved edits show today: the header's `Alterações não salvas`, the enabled Save button and the leave-without-saving question.
- `Leia o arquivo antes de salvar.` shows only while the buffer is unsaved.
- The view switches to `Code` if it was on `Graph`: the graph draws the file on disk, not the draft, so the person would not see what changed.
- Earlier problems and save failures are cleared.
- Only the last request and its result are shown. The RPC takes no history, so a transcript would suggest a memory the model does not have. A new request sends the editor's current text, including the previous draft and any hand edits.

If the returned source equals the text that was sent, the buffer is not touched, there is no restore button, and the result line is `O rascunho não mudou nada no arquivo.` Returned problems are still shown, as in state 5.

### 5. Drafted, with problems

```text
+-----------------------------------------+---------------------------------------+
| ! O rascunho tem problemas. Nada foi    | Você pediu                            |
|   salvo.                                |   Abra um PR de release toda sexta.   |
|   Linha 4: Expected ";".                | O rascunho substituiu o texto do      |
|-----------------------------------------| editor. Leia o arquivo antes de       |
| 1  ...the returned source...            | salvar.                               |
| 4  ~~~~~~~~~~ (marker)                  | Veja os problemas acima do código.    |
|                                         | [Restaurar o texto anterior]          |
+-----------------------------------------+---------------------------------------+
```

Same as state 4, with the problems in the existing `WorkflowProblemList` under a title of its own (today's titles speak of a save that was asked for) and as the existing line markers. Problem messages are the server's, in English. Saving stays allowed: the save path judges the file, as today.

### 6. No usable file in the reply

The server can answer with a blank `source` and a problem such as `The model's reply was not a usable file.` Replacing the buffer with it would erase the person's text, so **a blank source never replaces the buffer**.

```text
| Você pediu                                                      |
|   Abra um PR de release toda sexta.                             |
| ! O modelo não devolveu um arquivo. O texto do editor não mudou.|
|   The model's reply was not a usable file.                      |
| [ Abra um PR de release toda sexta.                           ] |
|                                                   [Enviar] (on) |
```

The problems are listed in the panel, not over the code, because they are not about the buffer. The editor's list and markers stay as they were.

### 7. Failed request

```text
| Você pediu                                                      |
|   Abra um PR de release toda sexta.                             |
| ! Não foi possível escrever o rascunho                          |
|   Could not draft the workflow. Reference: 0b6c…e1.             |
| [ Abra um PR de release toda sexta.                           ] |
|                                                   [Enviar] (on) |
```

- Buffer, unsaved state, problem list, markers and view stay exactly as they were. The editor is editable again.
- The request stays in the textarea, so retry is `Enviar`.
- The second line is the failure as `atomCommandFailureMessage` gives it, so the same slot covers a refused permission or workflows turned off. Server text stays English (`docs/internals/14_i18n.md`); the reference id is selectable.
- An interrupted command shows no error and returns to the empty state with the request kept.

### 8. The buffer changed while the request ran

With the editor read-only, this happens only when the file changes on disk under a clean buffer (the editor follows it), or the person picks `Load the file and drop my changes`. The reply was built on text that is gone, so it is **not applied**.

```text
| ! O arquivo mudou enquanto o rascunho era escrito. O rascunho   |
|   não foi aplicado. Envie de novo.                              |
| [ Abra um PR de release toda sexta.                           ] |
|                                                   [Enviar] (on) |
```

### 9. Not connected

The page's existing banner says so. The panel keeps what it shows and what is typed; `Enviar` is off until the environment is back.

### 10. No permission

Drafting takes the same scope as saving. The editor is already read-only, with `Somente leitura` in the header and no Save.

```text
| Pedir alterações                                                |
| Você não tem permissão para alterar os workflows deste servidor.|
```

No textarea and no button.

## Flow

```text
empty --send--> working --source differs------> drafted (4, or 5 with problems)
                        --source equals sent--> drafted, nothing changed
                        --blank source--------> no usable file (6)
                        --failure-------------> failed (7)
                        --buffer changed------> not applied (8)
drafted / 6 / 7 / 8 --send--> working
drafted --restore--> empty, buffer back to the text that was sent
drafted --save (header or chord)--> today's save states
```

## Unsaved edits and the way back

The draft is sent with the editor's current text, unsaved edits included, and the reply replaces the whole buffer without asking first. The way back is `Restaurar o texto anterior`: it puts back the text that was sent and clears the draft's problems and markers. It shows only while the buffer still equals the draft and the draft has not been saved, so it can never discard later hand edits. This design does not count on the editor's own undo surviving a replaced buffer.

## Copy

English source goes through `gt` / `<T>`; pt-BR goes in the catalog after `vp run i18n:generate`.

| Where           | English source                                                                                                     | pt-BR                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Panel title     | `Ask for changes`                                                                                                  | `Pedir alterações`                                                                                              |
| Empty text      | `Describe what the workflow should do. The reply replaces the editor's text, and nothing is saved until you save.` | `Descreva o que o workflow deve fazer. A resposta substitui o texto do editor, e nada é salvo até você salvar.` |
| Textarea name   | `Request`                                                                                                          | `Pedido`                                                                                                        |
| Placeholder     | `What should this file do?`                                                                                        | `O que este arquivo deve fazer?`                                                                                |
| Send button     | `Send` (context: `verb, send the request`)                                                                         | `Enviar`                                                                                                        |
| Request heading | `You asked`                                                                                                        | `Você pediu`                                                                                                    |
| Working         | `Writing the draft…`                                                                                               | `Escrevendo o rascunho…`                                                                                        |
| Applied         | `The draft replaced the editor's text.`                                                                            | `O rascunho substituiu o texto do editor.`                                                                      |
| While unsaved   | `Read the file before you save.`                                                                                   | `Leia o arquivo antes de salvar.`                                                                               |
| Has problems    | `See the problems above the code.`                                                                                 | `Veja os problemas acima do código.`                                                                            |
| Problem list    | `The draft has problems. Nothing was saved.`                                                                       | `O rascunho tem problemas. Nada foi salvo.`                                                                     |
| Nothing changed | `The draft changed nothing in the file.`                                                                           | `O rascunho não mudou nada no arquivo.`                                                                         |
| Restore         | `Restore the previous text`                                                                                        | `Restaurar o texto anterior`                                                                                    |
| No usable file  | `The model did not return a file. The editor's text is unchanged.`                                                 | `O modelo não devolveu um arquivo. O texto do editor não mudou.`                                                |
| Failure title   | `Could not write the draft`                                                                                        | `Não foi possível escrever o rascunho`                                                                          |
| Not applied     | `The file changed while the draft was being written. The draft was not applied. Send it again.`                    | `O arquivo mudou enquanto o rascunho era escrito. O rascunho não foi aplicado. Envie de novo.`                  |
| No permission   | `You do not have permission to change this server's workflows.`                                                    | `Você não tem permissão para alterar os workflows deste servidor.`                                              |

The header strings (`Save`, `Unsaved changes`, `Read-only`) already exist.

## Components

`Textarea`, `Button` and `Spinner` from `apps/web/src/components/ui`, with their own look; `WorkflowProblemList` for the draft's problems, a failure and an unusable reply. The working line is a `role="status"`.

## Assumptions

- The web command for `workflows.draftDefinition` and its permission atom are added by a later layer, shaped like `saveWorkflowDefinition`. No wire type is added or changed.
- "Blank source" means empty after trimming. A non-blank reply with problems (a code fence, say) is applied and shown with them.
- The panel's state belongs to the open file and is lost on leaving it.
- Web and desktop share this screen. The mobile clients are out of scope (#118).

## Tests

Browser tests, planned at `apps/web/src/components/workflows/WorkflowDefinitionEditor.browser.test.tsx`, rendered with `render()` from `apps/web/test/render.tsx`.

## Approval

Approved as drawn on 2026-12-22 by the tech lead (Athena), under the design owner's delegation, at commit 7762e5931e.

- Q1: keep the buffer when the reply's `source` is blank, and show the problem in the panel (state 6).
- Q2: keep `Restaurar o texto anterior` as drawn, only while the draft is unedited and unsaved.
- Q3: the editor is read-only while a request runs, with no cancel.
- Q4: without the permission the panel stays visible, with an explanation and no input (state 10).
- Q5: pt-BR title, and the server message with its reference id as it arrives.
- Q6: no diff view in this slice (noted on #118).
