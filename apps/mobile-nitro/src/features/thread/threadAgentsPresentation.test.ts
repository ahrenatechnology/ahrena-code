import { describe, expect, it } from "vite-plus/test";
import {
  nextWorkflowSelection,
  orderAgentsSheetRows,
  resolveSubagentRowPresentation,
  type WorkflowRailItem,
} from "./threadAgentsPresentation.ts";

const item = (key: string, tone: WorkflowRailItem["tone"]): WorkflowRailItem => ({
  key,
  title: `Phase ${key}`,
  members: [{ id: `m-${key}` } as WorkflowRailItem["members"][number]],
  completedCount: tone === "completed" ? 1 : 0,
  tone,
});

describe("orderAgentsSheetRows", () => {
  it("lists active agents before finished ones while preserving relative order", () => {
    const rows = [
      { id: "done-1", status: "completed" as const },
      { id: "run-1", status: "running" as const },
      { id: "fail-1", status: "failed" as const },
      { id: "wait-1", status: "waiting" as const },
      { id: "pend-1", status: "pending" as const },
      { id: "done-2", status: "completed" as const },
    ];
    expect(orderAgentsSheetRows(rows).map((row) => row.id)).toEqual([
      "run-1",
      "wait-1",
      "pend-1",
      "done-1",
      "fail-1",
      "done-2",
    ]);
  });
});

describe("a task delegated to a linked machine", () => {
  const remoteTask = {
    title: "Run the suite",
    prompt: "",
    status: "running" as const,
    result: null,
    childThreadId: null,
    remoteChild: {
      environmentId: "environment-linked" as never,
      threadId: "thread-there" as never,
      runId: "run-task" as never,
      label: "Workstation",
    },
  };
  const queuedThere = {
    status: "queued" as const,
    activityRunStatus: null,
    latestRunId: "run-task" as never,
  };
  const label = (status: "running" | "completed" | "failed" | "cancelled") =>
    resolveSubagentRowPresentation({ ...remoteTask, status }, false, undefined, queuedThere)
      .statusLabel;

  it("reads queued while its run there waits for a slot", () => {
    expect(label("running")).toBe("Queued: waiting for a free slot on this machine");
  });

  it("reads its end state once settled, even if the thread there still reads queued", () => {
    expect([label("completed"), label("failed"), label("cancelled")]).toEqual([
      "Completed",
      "Failed",
      "Cancelled",
    ]);
  });
});

describe("nextWorkflowSelection", () => {
  it("opens working, then failed, then last phase and toggles cleanly", () => {
    const running = [item("0", "completed"), item("1", "working"), item("2", "queued")];
    expect(nextWorkflowSelection(running, null)).toBe("1");
    expect(nextWorkflowSelection(running, "1")).toBeNull();
    expect(nextWorkflowSelection(running, null, "0")).toBe("0");
    expect(nextWorkflowSelection(running, "0", "0")).toBeNull();

    const failed = [item("0", "failed"), item("1", "completed")];
    expect(nextWorkflowSelection(failed, null)).toBe("0");

    const done = [item("0", "completed"), item("1", "completed")];
    expect(nextWorkflowSelection(done, null)).toBe("1");
    expect(nextWorkflowSelection([], null)).toBeNull();
  });
});
