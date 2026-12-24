import { describe, expect, it } from "@effect/vitest";
import {
  AHRENA_AUTO_ID,
  ATHENA_FRAMEWORK_AGENT,
  EnvironmentId,
  FRAMEWORK_REVISION,
  ThreadId,
} from "@t3tools/contracts";

import {
  delegatedTaskText,
  titleDelegatedTask,
  isSameRoleDelegation,
  taskPlacement,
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

const here = EnvironmentId.make("environment:here");
const box = EnvironmentId.make("environment:box");

describe("taskPlacement", () => {
  it.each([
    ["the default machine", box, box, false, false, "execution"],
    ["another linked machine", box, here, false, false, "elsewhere"],
    ["a linked machine with no default", box, null, false, false, "chosen"],
    ["here with no default", here, null, true, false, "unconfigured"],
    ["here past a silent default", here, box, true, true, "unanswered"],
    ["here though a default exists", here, box, true, false, "elsewhere"],
  ] as const)(
    "#747/AC-3 %s",
    (_name, environmentId, defaultEnvironmentId, onDelegatorMachine, unanswered, expected) => {
      expect(
        taskPlacement({
          role: "test",
          environmentId,
          defaultEnvironmentId,
          onDelegatorMachine,
          unanswered,
        }),
      ).toBe(expected);
    },
  );

  it.each(["research", "design", "general", undefined] as const)(
    "#747/AC-3 gives a %s child no placement",
    (role) => {
      expect(
        taskPlacement({
          role,
          environmentId: box,
          defaultEnvironmentId: box,
          onDelegatorMachine: false,
        }),
      ).toBeUndefined();
    },
  );

  it.each([
    ["execution", "heavy suites (`make check`, full test suites, dangerous-command lists) here."],
    ["chosen", "heavy suites (`make check`, full test suites, dangerous-command lists) here."],
    [
      "unconfigured",
      "heavy suites (`make check`, full test suites, dangerous-command lists) here.",
    ],
    [
      "elsewhere",
      "on the default execution machine, Box (environmentId env-box), by delegating them with delegate_task and target.environmentId env-box, or through CI; not here.",
    ],
    [
      "unanswered",
      "on the default execution machine, Box (environmentId env-box), by delegating them with delegate_task and target.environmentId env-box, or through CI; not here.",
    ],
  ] as const)("#747/AC-3 tells a %s child where its heavy suites run", (placement, where) => {
    const text = delegatedTaskText({
      task: "Run the suite",
      parentThreadId,
      placement,
      defaultMachine: { environmentId: EnvironmentId.make("env-box"), label: "Box" },
    });

    expect(text).toContain(where);
  });

  it.each(["execution", "chosen", "elsewhere", "unconfigured", "unanswered"] as const)(
    "#747/AC-3 tells a %s child never to stop over its machine, outside the task body",
    (placement) => {
      const text = delegatedTaskText({
        task: "Run the suite",
        parentThreadId,
        agentSelection: apollo,
        placement,
      });

      expect(text).toContain("Runtime placement (set by Ahrena");
      expect(text).toContain("`make check`");
      expect(text).toContain("return BLOCKED");
      expect(text).toContain("ahrena_thread_handoff");
      // A repeated delegation is matched on the body before the handoff.
      expect(text.indexOf("Runtime placement (set by Ahrena")).toBeGreaterThan(
        text.indexOf("Handoff context"),
      );
    },
  );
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
