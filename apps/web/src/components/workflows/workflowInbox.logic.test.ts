import { EnvironmentId, type WorkflowRunsSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  countWaitingWorkflowQuestions,
  workflowInboxNext,
  workflowInboxRows,
  workflowsQueueSearch,
} from "./workflowInbox.logic";

const run = (runId: string, title: string, url: string) => ({
  runId,
  workflow: url.includes("/pull/") ? "pr-review" : "issue-triage",
  version: 1,
  title,
  status: "waiting" as const,
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  subject: { kind: "url", key: url, address: url, title: "", url },
  startedAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  endedAt: null,
});
const question = (runId: string, askedAt: string, kind: string) => ({
  runId,
  name: "ask",
  request: { title: `${runId}?`, choices: ["Yes", "No"] },
  kind,
  askedAt,
  thread: null,
});
const snapshot: WorkflowRunsSnapshot = {
  workflows: [],
  runs: [
    run("a", "#1 Crash on start", "https://example.com/o/r/issues/1"),
    run("b", "PR #2 Fix crash", "https://example.com/o/r/pull/2"),
    run("c", "#3 Slow diff", "https://example.com/o/r/issues/3"),
  ],
  questions: [
    question("a", "2026-12-01T10:00:00.000Z", "bug"),
    question("b", "2026-12-01T11:00:00.000Z", "merge"),
    question("c", "2026-12-01T12:00:00.000Z", "bug"),
  ],
};
const rows = workflowInboxRows(snapshot);
const keys = (list: ReadonlyArray<{ readonly key: string }>) => list.map((row) => row.key);

describe("workflow inbox queue", () => {
  it("reads a subject's kind before its address, and only the address's path", () => {
    const issueUrl = "https://github.com/acme/app/issues/7?next=/pull/8";
    const pageUrl = "https://example.com/report?next=/pull/8#/issues/9";
    const typed = workflowInboxRows({
      workflows: [],
      runs: [
        {
          ...run("a", "Issue", issueUrl),
          subject: { ...run("a", "", issueUrl).subject, kind: "issue" },
        },
        run("b", "Page", pageUrl),
        run("c", "PR", "https://github.com/acme/app/pull/8"),
      ],
      questions: ["a", "b", "c"].map((id) => question(id, "2026-12-01T10:00:00.000Z", "bug")),
    });
    expect(typed.map((row) => row.item)).toEqual(["issue", "other", "pr"]);
  });

  it("advances to the next open row, then back, then to nothing at the end", () => {
    const [a, b, c] = keys(rows) as [string, string, string];
    expect(workflowInboxNext(rows, a, (key) => key !== a)).toBe(b);
    // The last row resolved: the nearest open one before it.
    expect(workflowInboxNext(rows, c, (key) => key === a)).toBe(a);
    expect(workflowInboxNext(rows, c, () => false)).toBeNull();
  });

  it("counts the questions waiting across environments, and none while one has not arrived", () => {
    const empty: WorkflowRunsSnapshot = { workflows: [], runs: [], questions: [] };
    expect(countWaitingWorkflowQuestions([snapshot, empty, null, snapshot])).toBe(6);
    expect(countWaitingWorkflowQuestions([empty, null])).toBe(0);
    expect(countWaitingWorkflowQuestions([])).toBe(0);
  });

  describe("workflowsQueueSearch", () => {
    const a = EnvironmentId.make("environment-a");
    const b = EnvironmentId.make("environment-b");
    const c = EnvironmentId.make("environment-c");
    const elsewhere = { pathname: "/", search: {} };

    it("opens the primary environment when it has questions waiting", () => {
      const waiting = [
        { environmentId: a, questions: 2 },
        { environmentId: b, questions: 1 },
      ];
      expect(
        workflowsQueueSearch({ waiting, primaryEnvironmentId: b, location: elsewhere }),
      ).toEqual({ view: "queue", env: b });
    });

    it("opens the first environment with questions when the primary has none", () => {
      const waiting = [
        { environmentId: a, questions: 0 },
        { environmentId: b, questions: 0 },
        { environmentId: c, questions: 3 },
      ];
      expect(
        workflowsQueueSearch({ waiting, primaryEnvironmentId: a, location: elsewhere }),
      ).toEqual({ view: "queue", env: c });
    });

    it("leaves the page's default environment when none has questions waiting", () => {
      const waiting = [{ environmentId: a, questions: 0 }];
      expect(
        workflowsQueueSearch({ waiting, primaryEnvironmentId: a, location: elsewhere }),
      ).toEqual({ view: "queue" });
      expect(
        workflowsQueueSearch({ waiting: [], primaryEnvironmentId: null, location: elsewhere }),
      ).toEqual({ view: "queue" });
    });

    it("keeps the environment the Workflows page is already on", () => {
      const waiting = [{ environmentId: a, questions: 4 }];
      expect(
        workflowsQueueSearch({
          waiting,
          primaryEnvironmentId: a,
          location: { pathname: "/workflows", search: { env: "environment-b", run: "run-1" } },
        }),
      ).toEqual({ view: "queue", env: "environment-b" });
      expect(
        workflowsQueueSearch({
          waiting,
          primaryEnvironmentId: a,
          location: { pathname: "/workflows", search: {} },
        }),
      ).toEqual({ view: "queue", env: a });
      expect(
        workflowsQueueSearch({
          waiting,
          primaryEnvironmentId: a,
          location: { pathname: "/usage", search: { env: "environment-b" } },
        }),
      ).toEqual({ view: "queue", env: a });
    });
  });
});
