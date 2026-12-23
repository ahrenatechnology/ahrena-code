import { RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  formatSubagentDisplayTitle,
  heavyRunQueue,
  heavyRunQueueLabel,
  subagentCardDetail,
  subagentCardPreview,
  subagentDetailPreview,
} from "./subagentDisplay.js";

describe("formatSubagentDisplayTitle", () => {
  it.each([
    ["Subagent: Review the diff", "Review the diff"],
    ["/root/code_reviewer", "Code Reviewer"],
    // Stored before delegations were named after their work.
    ["Ahrena Auto → athena: Auto exports PDF and PNG (#501)", "Auto exports PDF and PNG (#501)"],
    ["Ari → themis: Validate acceptance", "Validate acceptance"],
    ["Ahrena Auto → athena: tech-lead", "Tech lead"],
    ["Plan the A → B migration", "Plan the A → B migration"],
  ])("reads %j as %j", (stored, shown) => {
    expect(formatSubagentDisplayTitle(stored)).toBe(shown);
  });
});

describe("subagentDetailPreview", () => {
  it("prefers progress for live work and results for settled work", () => {
    const details = { progress: "Reading files", result: "Found two\n  problems" };
    expect(subagentDetailPreview({ ...details, status: "running" })).toBe("Reading files");
    expect(subagentDetailPreview({ ...details, status: "completed" })).toBe("Found two problems");
    expect(
      subagentDetailPreview({ status: "failed", progress: "Last progress", result: " " }),
    ).toBe("Last progress");
    expect(subagentDetailPreview({ status: "pending" })).toBeNull();
  });

  it("cuts long previews without splitting a grapheme", () => {
    const preview = (prefix: string, grapheme: string) =>
      subagentDetailPreview({
        status: "running",
        progress: `${prefix}${grapheme}${"x".repeat(9)}`,
      });
    expect(preview("a".repeat(278), "🇺🇸")).toBe(`${"a".repeat(278)}…`);
    expect(preview("a".repeat(276), "👩‍💻")).toBe(`${"a".repeat(276)}…`);
    expect(preview("a".repeat(279), "e\u0301")).toBe(`${"a".repeat(279)}…`);
  });
});

describe("subagent card text", () => {
  it("drops Markdown syntax and keeps the words", () => {
    const result =
      "Summary.\n\n## Follow-up\n**Result:** fixed *all* of `snake_case`\n- see [docs](https://a.dev)";
    const text = "Summary. Follow-up Result: fixed all of snake_case see docs";
    expect(subagentCardDetail(result)).toBe(text);
    expect(subagentCardPreview({ status: "completed", result })).toBe(text);
    expect(subagentCardPreview({ status: "running", progress: "_Reading_ files" })).toBe(
      "Reading files",
    );
  });

  it("keeps characters that are not Markdown syntax", () => {
    for (const literal of [
      "The parser treats # as a comment marker.",
      "Issue #12: 2 * 3 * 4 = 24 and a*b*c",
      "Matched src/**/*.ts and test/**/*.ts, then *.ts,*.js",
      "Renamed my_var_name in __init__.py and _private_ones",
    ]) {
      expect(subagentCardDetail(literal)).toBe(literal);
      expect(subagentCardPreview({ status: "completed", result: literal })).toBe(literal);
    }
    expect(subagentCardDetail("**Added** `__init__.py` under `src/**/*.ts`")).toBe(
      "Added __init__.py under src/**/*.ts",
    );
  });

  it("hides the placeholder a child task ends with", () => {
    const result = "Child task ended with status completed";
    expect(subagentCardDetail(result)).toBeNull();
    expect(subagentCardPreview({ status: "completed", result })).toBeNull();
  });
});

describe("heavyRunQueue (#612/AC-1)", () => {
  const waitingThere = { status: "queued", activityRunStatus: null, latestRunId: null } as const;

  it.each(["pending", "running", "waiting"])(
    "reads a %s task with a position as queued",
    (status) => {
      expect(heavyRunQueue({ status, slotQueuePosition: 2 })).toEqual({ position: 2 });
    },
  );

  it.each(["completed", "failed", "cancelled", "interrupted", "idle"])(
    "ignores a position left on a %s task",
    (status) => {
      expect(heavyRunQueue({ status, slotQueuePosition: 2 })).toBeNull();
    },
  );

  it("is not queued while its run has a slot", () => {
    expect(heavyRunQueue({ status: "running" })).toBeNull();
    // A local task reports its own position; a queued child run alone is another kind of wait.
    expect(heavyRunQueue({ status: "running" }, waitingThere)).toBeNull();
  });

  it("reads a task on another machine as queued, without a position", () => {
    const task = { status: "running", remoteChild: {} };
    expect(heavyRunQueue(task, waitingThere)).toEqual({ position: null });
    expect(heavyRunQueue(task, { ...waitingThere, status: "running" })).toBeNull();
    expect(heavyRunQueue(task, { ...waitingThere, activityRunStatus: "running" })).toBeNull();
    expect(heavyRunQueue(task, null)).toBeNull();
    expect(heavyRunQueue({ ...task, status: "completed" }, waitingThere)).toBeNull();
    // A queued run held there, as after Stop, is never the shell's latest run.
    expect(heavyRunQueue(task, { ...waitingThere, status: "idle" })).toBeNull();
    expect(heavyRunQueue(task, { ...waitingThere, status: "interrupted" })).toBeNull();
  });

  it("ignores a queued run there that is not the one carrying the task", () => {
    const task = { status: "running", remoteChild: { runId: "run-task" } };
    const shell = { ...waitingThere, latestRunId: RunId.make("run-later") };
    expect(heavyRunQueue(task, shell)).toBeNull();
    expect(heavyRunQueue(task, { ...shell, latestRunId: RunId.make("run-task") })).toEqual({
      position: null,
    });
  });

  it("words the queue with its position when there is one", () => {
    expect(heavyRunQueueLabel({ position: 2 })).toBe(
      "Queued: waiting for a free slot on this machine (position 2)",
    );
    expect(heavyRunQueueLabel({ position: null })).toBe(
      "Queued: waiting for a free slot on this machine",
    );
  });
});
