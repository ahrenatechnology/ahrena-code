import type { WorkflowDefinitionProblem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useId, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  canSendDraftRequest,
  draftPanelNotes,
  isDraftSendKey,
  type WorkflowDraftNote,
  type WorkflowDraftPanelState,
} from "./workflowDraftPanel.logic";
import { WorkflowProblemList } from "./WorkflowProblemList";

/** What a draft left to fix in the text it put in the editor, shown above the code. */
export function WorkflowDraftProblems({
  problems,
}: {
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}): ReactNode {
  const gt = useGT();
  if (problems.length === 0) return null;
  return (
    <WorkflowProblemList
      title={gt`The draft has problems. Nothing was saved.`}
      problems={problems}
    />
  );
}

/** How the last request went: what was asked, and what came of it. */
function DraftOutcome({
  state,
  onRestore,
}: {
  readonly state: Exclude<WorkflowDraftPanelState, { readonly kind: "empty" }>;
  readonly onRestore: (() => void) | undefined;
}) {
  const gt = useGT();
  const notes: Record<WorkflowDraftNote, string> = {
    replaced: gt`The draft replaced the editor's text.`,
    readBeforeSave: gt`Read the file before you save.`,
    unchanged: gt`The draft changed nothing in the file.`,
    seeProblems: gt`See the problems above the code.`,
  };
  const said = draftPanelNotes(state);
  return (
    <div className="flex flex-col gap-2">
      <div>
        <p className="font-medium">{gt`You asked`}</p>
        <p className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">{state.asked}</p>
      </div>
      {state.kind === "working" ? (
        <div role="status" className="flex items-center gap-2 text-muted-foreground">
          <Spinner aria-hidden role="presentation" size="sm" />
          {gt`Writing the draft…`}
        </div>
      ) : null}
      {said.length === 0 ? null : (
        <div>
          {said.map((note) => (
            <p key={note}>{notes[note]}</p>
          ))}
        </div>
      )}
      {state.kind === "drafted" && state.restorable ? (
        <div>
          <Button size="xs" variant="outline" onClick={onRestore}>
            {gt`Restore the previous text`}
          </Button>
        </div>
      ) : null}
      {state.kind === "noFile" ? (
        <WorkflowProblemList
          title={gt`The model did not return a file. The editor's text is unchanged.`}
          problems={state.problems}
        />
      ) : null}
      {state.kind === "failed" ? (
        // The reference in the server's message is there to be copied.
        <div className="select-text">
          <WorkflowProblemList
            title={gt`Could not write the draft`}
            problems={state.message === null ? [] : [{ message: state.message }]}
          />
        </div>
      ) : null}
      {state.kind === "notApplied" ? (
        <WorkflowProblemList
          title={gt`The file changed while the draft was being written. The draft was not applied. Send it again.`}
          problems={[]}
        />
      ) : null}
    </div>
  );
}

/**
 * The column beside the workflow editor where a person asks for changes to the open file. It has
 * no way to save: that stays with the editor.
 */
export function WorkflowDraftPanel({
  state,
  request,
  onRequestChange,
  onSend,
  onRestore,
  allowed,
  offline,
  deleting,
}: {
  readonly state: WorkflowDraftPanelState;
  readonly request: string;
  readonly onRequestChange: (request: string) => void;
  /** Absent while there is nothing to send a request to. */
  readonly onSend?: (() => void) | undefined;
  readonly onRestore?: (() => void) | undefined;
  /** Whether this person may change the server's workflows. */
  readonly allowed: boolean;
  readonly offline: boolean;
  readonly deleting: boolean;
}): ReactNode {
  const gt = useGT();
  const titleId = useId();
  const running = state.kind === "working";
  const sendable =
    onSend !== undefined && canSendDraftRequest({ request, running, offline, deleting });
  const send = () => {
    if (sendable) onSend();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isDraftSendKey(event.nativeEvent)) return;
    event.preventDefault();
    if (!event.repeat) send();
  };
  return (
    <section
      aria-labelledby={titleId}
      className="flex max-h-1/2 shrink-0 flex-col gap-3 overflow-y-auto border-t p-3 text-xs md:max-h-none md:w-80 md:border-t-0 md:border-l"
    >
      <h2 id={titleId} className="text-sm font-medium">
        {gt`Ask for changes`}
      </h2>
      {!allowed ? (
        <p className="text-muted-foreground">
          {gt`You do not have permission to change this server's workflows.`}
        </p>
      ) : (
        <>
          {state.kind === "empty" ? (
            <p className="text-muted-foreground">
              {gt`Describe what the workflow should do. The reply replaces the editor's text, and nothing is saved until you save.`}
            </p>
          ) : (
            <DraftOutcome state={state} onRestore={onRestore} />
          )}
          <form
            className="flex flex-col items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            <Textarea
              size="sm"
              aria-label={gt`Request`}
              placeholder={gt`What should this file do?`}
              value={request}
              disabled={running}
              onChange={(event) => onRequestChange(event.target.value)}
              onKeyDown={onKeyDown}
            />
            <Button size="sm" type="submit" disabled={!sendable}>
              {gt({ context: "verb, send the request" })`Send`}
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
