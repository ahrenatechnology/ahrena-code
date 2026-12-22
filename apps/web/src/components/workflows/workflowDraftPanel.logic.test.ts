import {
  EnvironmentAuthorizationError,
  WorkflowRequestError,
  type WorkflowDefinitionDraftResult,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  canSendDraftRequest,
  draftPanelNotes,
  draftPanelState,
  dropDraftProblems,
  EMPTY_WORKFLOW_DRAFT,
  isDraftSendKey,
  readDraftReply,
  restoreDraft,
  savedDraft,
  sendDraft,
  settleDraft,
  type WorkflowDraft,
  type WorkflowDraftOutcome,
  type WorkflowDraftPanelState,
} from "./workflowDraftPanel.logic";

describe("draftPanelNotes", () => {
  const asked = "Open a release PR every Friday.";
  const drafted = { kind: "drafted", asked, restorable: true } as const;

  it.each<[string, WorkflowDraftPanelState, ReadonlyArray<string>]>([
    [
      "an unsaved draft asks to be read",
      { ...drafted, unsaved: true, hasProblems: false },
      ["replaced", "readBeforeSave"],
    ],
    [
      "a saved draft no longer does",
      { ...drafted, unsaved: false, hasProblems: false },
      ["replaced"],
    ],
    [
      "problems point above the code",
      { ...drafted, unsaved: true, hasProblems: true },
      ["replaced", "readBeforeSave", "seeProblems"],
    ],
    [
      "the same text back changed nothing",
      { kind: "unchanged", asked, hasProblems: false },
      ["unchanged"],
    ],
    [
      "the same text back can still have problems",
      { kind: "unchanged", asked, hasProblems: true },
      ["unchanged", "seeProblems"],
    ],
    ["a reply that was not applied claims nothing", { kind: "notApplied", asked }, []],
  ])("%s", (_, state, notes) => {
    expect(draftPanelNotes(state)).toEqual(notes);
  });
});

describe("canSendDraftRequest", () => {
  const ready = { request: "Do it.", running: false, offline: false, deleting: false };

  it("sends a written request when nothing is in the way", () => {
    expect(canSendDraftRequest(ready)).toBe(true);
  });

  it.each([
    ["a blank request", { request: " \n " }],
    ["a request already running", { running: true }],
    ["an environment that is away", { offline: true }],
    ["a delete in progress", { deleting: true }],
  ])("holds back %s", (_, change) => {
    expect(canSendDraftRequest({ ...ready, ...change })).toBe(false);
  });
});

describe("isDraftSendKey", () => {
  const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };

  it("is Enter", () => {
    expect(isDraftSendKey(enter)).toBe(true);
  });

  it.each([
    ["Shift+Enter, which breaks the line", { shiftKey: true }],
    ["Enter while composing text", { isComposing: true }],
    ["the Enter an IME reports as 229", { keyCode: 229 }],
    ["any other key", { key: "a" }],
  ])("is not %s", (_, change) => {
    expect(isDraftSendKey({ ...enter, ...change })).toBe(false);
  });
});

const REQUEST = "Open a release PR every Friday.";
const SENT = "const release = 1;\n";
const DRAFTED = "const weekly = 2;\n";
const PROBLEM = { line: 1, message: 'Expected ";".' };
const working = sendDraft({ ...EMPTY_WORKFLOW_DRAFT, request: REQUEST });
const drafted = settleDraft(working, {
  kind: "drafted",
  sent: SENT,
  applied: DRAFTED,
  problems: [PROBLEM],
});
const applied = { buffer: DRAFTED, unsaved: true, saving: false };

describe("readDraftReply", () => {
  const replied = (result: WorkflowDefinitionDraftResult) => AsyncResult.success(result);
  const failed = (error: unknown) =>
    AsyncResult.failure<WorkflowDefinitionDraftResult, unknown>(Cause.fail(error));

  it.each<[string, Parameters<typeof readDraftReply>[0], string, WorkflowDraftOutcome]>([
    [
      "another text is a draft",
      replied({ source: DRAFTED, problems: [PROBLEM] }),
      SENT,
      { kind: "drafted", sent: SENT, applied: DRAFTED, problems: [PROBLEM] },
    ],
    [
      "the text that was sent, whatever its line breaks, changed nothing",
      replied({ source: "const release = 1;\r\n", problems: [] }),
      SENT,
      { kind: "unchanged", problems: [] },
    ],
    [
      "a blank source is not a file",
      replied({ source: " \n ", problems: [PROBLEM] }),
      SENT,
      { kind: "noFile", problems: [PROBLEM] },
    ],
    [
      "a reply to text that is gone is not applied",
      replied({ source: DRAFTED, problems: [] }),
      "changed on disk\n",
      { kind: "notApplied" },
    ],
    [
      "the server's refusal is shown in its words",
      failed(new WorkflowRequestError({ message: "Could not draft the workflow." })),
      SENT,
      { kind: "failed", message: "Could not draft the workflow." },
    ],
    [
      "a refused scope is shown in its words",
      failed(
        new EnvironmentAuthorizationError({
          message: "Missing scope.",
          requiredScope: "orchestration:operate",
        }),
      ),
      SENT,
      { kind: "failed", message: "Missing scope." },
    ],
    [
      "a failure the contract does not declare shows none of its text",
      failed(new Error("socket ws://10.0.0.4:3773 closed: upstream body")),
      SENT,
      { kind: "failed", message: null },
    ],
    [
      "an interrupted command is no failure",
      AsyncResult.failure<WorkflowDefinitionDraftResult, unknown>(Cause.interrupt()),
      SENT,
      { kind: "interrupted" },
    ],
  ])("%s", (_, reply, buffer, outcome) => {
    expect(readDraftReply(reply, { sent: SENT, buffer })).toEqual(outcome);
  });
});

describe("the draft of a file", () => {
  it("empties the box while the request is out", () => {
    expect(working.request).toBe("");
    expect(draftPanelState(working, applied)).toEqual({ kind: "working", asked: REQUEST });
  });

  it.each<[string, WorkflowDraftOutcome, string]>([
    ["a failure", { kind: "failed", message: null }, "failed"],
    ["a reply with no file", { kind: "noFile", problems: [] }, "noFile"],
    ["a reply that was not applied", { kind: "notApplied" }, "notApplied"],
    ["an interrupted command", { kind: "interrupted" }, "empty"],
  ])("keeps the request and the earlier problems after %s", (_, outcome, kind) => {
    const again = settleDraft(sendDraft({ ...drafted, request: REQUEST }), outcome);
    expect(again.request).toBe(REQUEST);
    expect(again.problems).toEqual([PROBLEM]);
    expect(again.run.kind).toBe(kind);
  });

  it.each<[string, WorkflowDraft, Parameters<typeof draftPanelState>[1], boolean]>([
    ["while the editor holds the draft", drafted, applied, true],
    ["when the draft is the file on disk again", drafted, { ...applied, unsaved: false }, true],
    ["not over a hand edit", drafted, { ...applied, buffer: `x${DRAFTED}` }, false],
    ["not while a save is out", drafted, { ...applied, saving: true }, false],
    ["not once the draft is saved", savedDraft(drafted, DRAFTED), applied, false],
    ["after a save of other text, undone", savedDraft(drafted, `x${DRAFTED}`), applied, true],
  ])("offers the earlier text back %s", (_, draft, editor, restorable) => {
    expect(draftPanelState(draft, editor)).toMatchObject({ kind: "drafted", restorable });
  });

  it("forgets the draft and its problems on restore", () => {
    const restored = restoreDraft({ ...drafted, request: "Next." });
    expect(restored).toEqual({ ...EMPTY_WORKFLOW_DRAFT, request: "Next." });
  });

  it.each([
    ["a save", savedDraft(drafted, DRAFTED)],
    ["another text taking the editor", dropDraftProblems(drafted)],
  ])("drops its problems after %s", (_, draft) => {
    expect(draft.problems).toEqual([]);
    expect(draftPanelState(draft, applied)).toMatchObject({ hasProblems: false });
  });
});
