import { describe, expect, it } from "vite-plus/test";

import {
  canSendDraftRequest,
  draftPanelNotes,
  isDraftSendKey,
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
