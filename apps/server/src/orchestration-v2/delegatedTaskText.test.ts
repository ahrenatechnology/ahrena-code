import { describe, expect, it } from "@effect/vitest";
import {
  AHRENA_AUTO_ID,
  ATHENA_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  ThreadId,
} from "@t3tools/contracts";

import { delegatedTaskText, isSameRoleDelegation } from "./delegatedTaskText.ts";

const parentThreadId = ThreadId.make("thread:parent");
const apollo = {
  id: "ahrena-engineering-backend:apollo",
  revision: FRAMEWORK_REVISION,
} as const;
const auto = { id: AHRENA_AUTO_ID, revision: FRAMEWORK_REVISION } as const;

describe("delegatedTaskText", () => {
  it("points a local role child at its parent thread", () => {
    const text = delegatedTaskText({
      task: "Review the diff",
      parentThreadId,
      agentSelection: apollo,
      handoff: "Look at the api layer",
    });

    expect(text).toContain("Review the diff");
    expect(text).toContain("Look at the api layer");
    expect(text).toContain(`Parent conversation: ${parentThreadId}`);
    expect(text).toContain("ahrena_thread_read");
  });

  it("tells a child whose parent is in another environment that it cannot read the parent", () => {
    const text = delegatedTaskText({
      task: "Review the diff",
      parentThreadId,
      agentSelection: apollo,
      parentInOtherEnvironment: true,
    });

    expect(text).toContain("on another machine and cannot be read from here");
    expect(text).not.toContain("ahrena_thread_read");
    expect(text).not.toContain(parentThreadId);
  });

  it("adds the lane objective, reason and expected outcome as a suffix", () => {
    const text = delegatedTaskText({
      task: "Review the diff",
      parentThreadId,
      lane: {
        objective: "Check security",
        reason: "Distinct concern",
        expectedOutcome: "Findings",
      },
    });

    expect(text).toBe(
      "Review the diff\n\nDistinct lane objective: Check security\nReason: Distinct concern\nExpected outcome: Findings\nReturn the result to the parent. This is not a continuation handoff.",
    );
  });
});

describe("isSameRoleDelegation", () => {
  it.each([
    ["an Auto parent", auto, apollo, false],
    ["a parent with no role", null, apollo, false],
    ["the same role named", apollo, apollo, true],
    ["the parent's role inherited", apollo, undefined, true],
    ["another role", apollo, ATHENA_FRAMEWORK_AGENT, false],
  ] as const)("%s", (_name, parent, requested, expected) => {
    expect(isSameRoleDelegation(parent, requested)).toBe(expected);
  });
});
