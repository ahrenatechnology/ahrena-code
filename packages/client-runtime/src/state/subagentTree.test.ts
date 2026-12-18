import { RuntimeRequestId, ThreadId, type OrchestrationV2ThreadShell } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { deriveSubagentTreeRows } from "./subagentTree.ts";

const at = (minute: number) =>
  DateTime.makeUnsafe(`2026-06-20T00:${String(minute).padStart(2, "0")}:00.000Z`);

const child = (
  name: string,
  createdMinute: number,
  fields: Partial<OrchestrationV2ThreadShell>,
): OrchestrationV2ThreadShell => ({
  ...v2ThreadShell,
  id: ThreadId.make(name),
  title: name,
  createdAt: at(createdMinute),
  activityRunStatus: null,
  ...fields,
});

describe("deriveSubagentTreeRows", () => {
  it("shows live and asking children always, finished ones only for the current request", () => {
    const parent = { ...v2ThreadShell, latestUserAuthoredMessageAt: at(10) };
    const rows = deriveSubagentTreeRows(parent, [
      child("old", 1, { status: "completed", latestRunCompletedAt: at(5) }),
      child("working", 11, {
        status: "running",
        activityRunStatus: "running",
        activityRunStartedAt: at(12),
      }),
      child("question", 2, {
        status: "waiting",
        activityRunStatus: "waiting",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("question"),
          kind: "user_input",
          createdAt: at(13),
        },
      }),
      child("asks", 3, {
        status: "waiting",
        activityRunStatus: "waiting",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("request"),
          kind: "command",
          createdAt: at(13),
        },
      }),
      child("background", 4, {
        status: "completed",
        latestRunCompletedAt: at(5),
        pendingBackgroundTasks: [{ kind: "command", taskId: "shell" }],
      }),
      child("delivered", 12, { status: "completed", latestRunCompletedAt: at(14) }),
      child("failed", 13, { status: "failed", latestRunCompletedAt: at(15) }),
    ]);
    expect(rows.map((row) => [row.threadId, row.status, row.since])).toEqual([
      ["question", "input", null],
      ["asks", "approval", null],
      ["background", "waiting", "2026-06-20T00:05:00.000Z"],
      ["working", "working", "2026-06-20T00:12:00.000Z"],
      ["delivered", "done", "2026-06-20T00:14:00.000Z"],
      ["failed", "failed", "2026-06-20T00:15:00.000Z"],
    ]);
  });

  it("shows provider-native subagents the parent still runs, with the agent named in the title", () => {
    const parent = {
      ...v2ThreadShell,
      latestUserAuthoredMessageAt: at(10),
      pendingBackgroundTasks: [
        {
          kind: "subagent" as const,
          taskId: "native",
          description: "Aglaia: camada estado",
          childThreadId: ThreadId.make("native"),
        },
        {
          kind: "subagent" as const,
          taskId: "omitted",
          description: "Argos: revisa camada estado",
          childThreadId: ThreadId.make("omitted"),
        },
      ],
    };
    const rows = deriveSubagentTreeRows(parent, [
      child("native", 11, { title: "Aglaia: camada estado", status: "idle", latestRunId: null }),
    ]);
    expect(rows.map((row) => [row.threadId, row.title, row.agentId, row.status])).toEqual([
      ["native", "camada estado", "ahrena-engineering-frontend:aglaia", "working"],
      ["omitted", "revisa camada estado", "ahrena-engineering-code-review:argos", "working"],
    ]);
  });

  it("treats a child as working from the latest run when the server omits its activity run", () => {
    const legacy = { ...child("legacy", 1, { status: "running" }) };
    delete (legacy as { activityRunStatus?: unknown }).activityRunStatus;
    expect(deriveSubagentTreeRows(v2ThreadShell, [legacy])[0]?.status).toBe("working");
  });
});
