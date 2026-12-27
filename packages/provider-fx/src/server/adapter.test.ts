import { describe, expect, it } from "@effect/vitest";

import { extractFxSubagentUpdate, fxSubagentOutcome } from "./adapter.ts";

describe("fx subagent replies", () => {
  it.each([0])("recovers incomplete Unicode escapes after %i literal backslashes", (slashes) => {
    for (const digits of ["", "0", "00", "000"]) {
      const prefix = "reply" + "\\".repeat(slashes * 2);
      expect(fxSubagentOutcome('{"ok":true,"result":"' + prefix + "\\u" + digits)).toEqual({
        ok: true,
        result: "reply" + "\\".repeat(slashes) + "…",
      });
    }
  });

  it.each([
    ['{"ok":true,"result":"hello', { ok: true, result: "hello…" }],
    ['{"ok":false,"result":null}', { ok: false, result: null }],
    ['{"unexpected":"body"}', undefined],
  ])("retains existing normalization for %s", (text, expected) => {
    expect(fxSubagentOutcome(text)).toEqual(expected);
  });
});

// The launch is reported after the child started, so it cannot be refused. This only records that
// the update carries no role; the instructions and the child thread are tested in provider-core and
// claudeAcp.
it("#818/AC-8 #818/AC-7 carries no role in an fx spawn's update", () => {
  expect(
    extractFxSubagentUpdate({
      toolCallId: "call-1",
      status: "pending",
      data: { name: "subagent", rawInput: { action: "run", task: "Plan it" } },
    }),
  ).toEqual({
    nativeTaskId: "call-1",
    childSessionId: null,
    prompt: "Plan it",
    title: null,
    model: null,
    status: "running",
    result: null,
  });
});
