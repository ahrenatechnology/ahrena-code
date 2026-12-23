import { describe, expect, it } from "@effect/vitest";
import {
  AHRENA_AUTO_ID,
  ATHENA_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  ThreadId,
} from "@t3tools/contracts";

import {
  delegatedTaskText,
  titleDelegatedTask,
  isSameRoleDelegation,
} from "./delegatedTaskText.ts";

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

describe("titleDelegatedTask", () => {
  it("#510/AC-1 prefers the given title and otherwise names the work from the task's first line", () => {
    expect(titleDelegatedTask({ title: "  Plan  ", task: "Ignored" })).toBe("Plan");
    expect(titleDelegatedTask({ task: "\n  Implement the planned interface\nthen test it" })).toBe(
      "Implement the planned interface",
    );
    const task =
      "Export the quarterly ledger to PDF and PNG so finance can attach both files to the audit request";
    const long = titleDelegatedTask({ task })!;
    const kept = long.slice(0, -1);
    expect(long.length).toBeLessThanOrEqual(72);
    expect(long.endsWith("…")).toBe(true);
    // Cut between words, never inside one.
    expect(task.startsWith(`${kept} `)).toBe(true);
    expect(titleDelegatedTask({ task: "  \n " })).toBeUndefined();
  });

  it("#551/AC-5 names an untitled delegation from its task alone, never from a blank title", () => {
    expect(
      titleDelegatedTask({ title: "   ", task: "Diagnose the WS connection\nthen report" }),
    ).toBe("Diagnose the WS connection");
  });
});
