import { normalizeLineBreaks } from "@pierre/diffs";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentAuthorizationError,
  WorkflowRequestError,
  type WorkflowDefinitionDraftInput,
  type WorkflowDefinitionDraftResult,
  type WorkflowDefinitionProblem,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/** Where the last request of the editor's draft panel stands. */
export type WorkflowDraftPanelState =
  | { readonly kind: "empty" }
  | { readonly kind: "working"; readonly asked: string }
  | {
      readonly kind: "drafted";
      readonly asked: string;
      readonly hasProblems: boolean;
      readonly unsaved: boolean;
      /** The buffer still holds the draft, unsaved, so the text that was sent can come back. */
      readonly restorable: boolean;
    }
  | { readonly kind: "unchanged"; readonly asked: string; readonly hasProblems: boolean }
  | {
      readonly kind: "noFile";
      readonly asked: string;
      readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
    }
  | { readonly kind: "failed"; readonly asked: string; readonly message: string | null }
  | { readonly kind: "notApplied"; readonly asked: string };

export type WorkflowDraftNote = "replaced" | "readBeforeSave" | "unchanged" | "seeProblems";

/** What the panel says about a reply, in reading order. */
export const draftPanelNotes = (state: WorkflowDraftPanelState): Array<WorkflowDraftNote> => {
  if (state.kind !== "drafted" && state.kind !== "unchanged") return [];
  const notes: Array<WorkflowDraftNote> = [];
  if (state.kind === "unchanged") notes.push("unchanged");
  else {
    notes.push("replaced");
    if (state.unsaved) notes.push("readBeforeSave");
  }
  if (state.hasProblems) notes.push("seeProblems");
  return notes;
};

export const canSendDraftRequest = (input: {
  readonly request: string;
  readonly running: boolean;
  readonly offline: boolean;
  readonly deleting: boolean;
}): boolean => input.request.trim() !== "" && !input.running && !input.offline && !input.deleting;

/** Enter without Shift. While an IME composes text, Enter belongs to it. */
export const isDraftSendKey = (
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "keyCode">,
): boolean =>
  event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229;

/** Asks the server for a draft of an open file. */
export type RequestWorkflowDraft = (
  input: WorkflowDefinitionDraftInput,
) => Promise<AtomCommandResult<WorkflowDefinitionDraftResult, unknown>>;

/** What came of one request, judged against the editor as it is when the reply lands. */
export type WorkflowDraftOutcome =
  | { readonly kind: "interrupted" }
  | { readonly kind: "failed"; readonly message: string | null }
  | { readonly kind: "notApplied" }
  | { readonly kind: "noFile"; readonly problems: ReadonlyArray<WorkflowDefinitionProblem> }
  | { readonly kind: "unchanged"; readonly problems: ReadonlyArray<WorkflowDefinitionProblem> }
  | {
      readonly kind: "drafted";
      readonly sent: string;
      readonly applied: string;
      readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
    };

type WorkflowDraftRun =
  | { readonly kind: "empty" }
  | { readonly kind: "working"; readonly asked: string }
  | { readonly kind: "unchanged"; readonly asked: string }
  | { readonly kind: "notApplied"; readonly asked: string }
  | {
      readonly kind: "noFile";
      readonly asked: string;
      readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
    }
  | { readonly kind: "failed"; readonly asked: string; readonly message: string | null }
  | {
      readonly kind: "drafted";
      readonly asked: string;
      readonly sent: string;
      readonly applied: string;
      /** The draft, as it came, has been written to the file. */
      readonly saved: boolean;
    };

/** The panel's memory for one open file. */
export interface WorkflowDraft {
  readonly request: string;
  readonly run: WorkflowDraftRun;
  /** What the last draft left to fix in the editor's text. */
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}

export const EMPTY_WORKFLOW_DRAFT: WorkflowDraft = {
  request: "",
  run: { kind: "empty" },
  problems: [],
};

export const sendDraft = (draft: WorkflowDraft): WorkflowDraft => ({
  ...draft,
  request: "",
  run: { kind: "working", asked: draft.request },
});

const sameText = (a: string, b: string): boolean =>
  normalizeLineBreaks(a) === normalizeLineBreaks(b);

/** The errors the draft RPC declares, whose messages are written for the person who asked. */
const isDeclaredFailure = Schema.is(
  Schema.Union([WorkflowRequestError, EnvironmentAuthorizationError]),
);

/** Reads a reply to the request that sent `sent`, with the editor now holding `buffer`. */
export const readDraftReply = (
  reply: AtomCommandResult<WorkflowDefinitionDraftResult, unknown>,
  editor: { readonly sent: string; readonly buffer: string },
  resolve?: Parameters<typeof atomCommandFailureMessage>[1],
): WorkflowDraftOutcome => {
  if (reply._tag === "Failure") {
    if (isAtomCommandInterrupted(reply)) return { kind: "interrupted" };
    // Anything else, a transport error or a defect, may carry text nobody meant to be read.
    const declared = isDeclaredFailure(squashAtomCommandFailure(reply));
    return { kind: "failed", message: declared ? atomCommandFailureMessage(reply, resolve) : null };
  }
  const { source, problems } = reply.value;
  if (!sameText(editor.buffer, editor.sent)) return { kind: "notApplied" };
  // Putting a blank reply in the editor would erase the person's text.
  if (source.trim() === "") return { kind: "noFile", problems };
  if (sameText(source, editor.sent)) return { kind: "unchanged", problems };
  return { kind: "drafted", sent: editor.sent, applied: source, problems };
};

/** Where the panel goes once the request it is working on has come to something. */
export const settleDraft = (draft: WorkflowDraft, outcome: WorkflowDraftOutcome): WorkflowDraft => {
  if (draft.run.kind !== "working") return draft;
  const { asked } = draft.run;
  // The request stays in the box wherever sending it again is the way on.
  const retry = { ...draft, request: asked };
  switch (outcome.kind) {
    case "interrupted":
      return { ...retry, run: { kind: "empty" } };
    case "failed":
      return { ...retry, run: { kind: "failed", asked, message: outcome.message } };
    case "notApplied":
      return { ...retry, run: { kind: "notApplied", asked } };
    case "noFile":
      return { ...retry, run: { kind: "noFile", asked, problems: outcome.problems } };
    case "unchanged":
      return { ...draft, run: { kind: "unchanged", asked }, problems: outcome.problems };
    case "drafted": {
      const { sent, applied, problems } = outcome;
      return { ...draft, run: { kind: "drafted", asked, sent, applied, saved: false }, problems };
    }
  }
};

/** The panel once the text that was sent is back in the editor. */
export const restoreDraft = (draft: WorkflowDraft): WorkflowDraft => ({
  ...draft,
  run: { kind: "empty" },
  problems: [],
});

/** Another text took the editor, so what the draft left to fix is no longer in it. */
export const dropDraftProblems = (draft: WorkflowDraft): WorkflowDraft =>
  draft.problems.length === 0 ? draft : { ...draft, problems: [] };

/** The server judged the file as saved, so its list replaces the draft's. */
export const savedDraft = (draft: WorkflowDraft, text: string): WorkflowDraft => {
  const { run } = draft;
  const next = dropDraftProblems(draft);
  return run.kind === "drafted" && sameText(run.applied, text)
    ? { ...next, run: { ...run, saved: true } }
    : next;
};

export const draftPanelState = (
  { run, problems }: WorkflowDraft,
  editor: { readonly buffer: string; readonly unsaved: boolean; readonly saving: boolean },
): WorkflowDraftPanelState => {
  const hasProblems = problems.length > 0;
  switch (run.kind) {
    case "drafted":
      return {
        kind: "drafted",
        asked: run.asked,
        hasProblems,
        unsaved: editor.unsaved,
        // Only over the draft itself, so no later edit of the person's can be lost.
        restorable: !run.saved && !editor.saving && sameText(editor.buffer, run.applied),
      };
    case "unchanged":
      return { kind: "unchanged", asked: run.asked, hasProblems };
    default:
      return run;
  }
};
