import type { WorkflowDefinitionProblem } from "@t3tools/contracts";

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
  | { readonly kind: "failed"; readonly asked: string; readonly message: string }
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
