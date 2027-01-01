import {
  FRAMEWORK_REVISION,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  deriveSubagentTreeRows as derive,
  frameworkAgentOf,
  isFinishedAgentStatus,
  splitAgentTitle,
  splitSubagentTreeRows,
  type SubagentTreeRow,
  type SubagentTreeStatus,
} from "./subagentTree.ts";
import { subagentRequest } from "./threadShell.ts";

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
  lineage: {
    ...v2ThreadShell.lineage,
    parentThreadId: v2ThreadShell.id,
    relationshipToParent: "subagent",
  },
  ...fields,
});

const deriveSubagentTreeRows = (
  parent: Parameters<typeof derive>[0],
  children: ReadonlyArray<OrchestrationV2ThreadShell>,
) => derive(parent, children, subagentRequest);

describe("deriveSubagentTreeRows", () => {
  it("#1384/AC-6 shows live, asking and finished children, finished ones from any request", () => {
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
        pendingBackgroundTasks: [{ kind: "command", taskId: "shell", awaited: true }],
      }),
      child("delivered", 12, { status: "completed", latestRunCompletedAt: at(14) }),
      child("failed", 13, { status: "failed", latestRunCompletedAt: at(15) }),
      child("queued-blocked", 14, {
        status: "queued",
        activityRunStatus: "running",
        blockedOnThreadWait: true,
      }),
      child("stopped", 15, { status: "interrupted", latestRunCompletedAt: at(16) }),
      child("cancelled", 16, { status: "cancelled", latestRunCompletedAt: at(16) }),
    ]);
    expect(rows.map((row) => [row.threadId, row.status, row.since])).toEqual([
      ["old", "done", "2026-06-20T00:05:00.000Z"],
      ["question", "input", null],
      ["asks", "approval", null],
      ["background", "waiting", "2026-06-20T00:05:00.000Z"],
      ["working", "working", "2026-06-20T00:12:00.000Z"],
      ["delivered", "done", "2026-06-20T00:14:00.000Z"],
      ["failed", "failed", "2026-06-20T00:15:00.000Z"],
      ["queued-blocked", "waiting", null],
      ["stopped", "failed", "2026-06-20T00:16:00.000Z"],
      ["cancelled", "failed", "2026-06-20T00:16:00.000Z"],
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
          description: "Iris: camada estado",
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
      child("native", 11, { title: "Iris: camada estado", status: "idle", latestRunId: null }),
    ]);
    expect(rows.map((row) => [row.threadId, row.title, row.agentId, row.status])).toEqual([
      ["native", "camada estado", "ahrena-engineering-frontend:iris", "working"],
      ["omitted", "revisa camada estado", "ahrena-engineering-code-review:argos", "working"],
    ]);
  });

  it("treats a child as working from the latest run when the server omits its activity run", () => {
    const legacy = { ...child("legacy", 1, { status: "running" }) };
    delete (legacy as { activityRunStatus?: unknown }).activityRunStatus;
    expect(deriveSubagentTreeRows(v2ThreadShell, [legacy])[0]?.status).toBe("working");
  });

  it("#334/AC-1 reads a request from the shared subagent rule, not the raw pending request", () => {
    const parent = { ...v2ThreadShell, latestUserAuthoredMessageAt: at(10) };
    const finished = { status: "completed", latestRunCompletedAt: at(5) } as const;
    const rows = deriveSubagentTreeRows(parent, [
      child("plan", 1, { ...finished, interactionMode: "plan", hasActionableProposedPlan: true }),
      child("login", 2, {
        ...finished,
        pendingBackgroundTasks: [
          { kind: "command", taskId: "login", awaited: true, needsUserAction: true },
        ],
      }),
      child("refresh", 3, {
        status: "waiting",
        activityRunStatus: "waiting",
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("refresh"),
          kind: "auth_refresh",
          createdAt: at(13),
        },
      }),
      child("left-over", 4, {
        ...finished,
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("left-over"),
          kind: "command",
          createdAt: at(4),
        },
      }),
    ]);
    expect(rows.map((row) => [row.threadId, row.status])).toEqual([
      ["plan", "input"],
      ["login", "input"],
      ["refresh", "working"],
      ["left-over", "done"],
    ]);
  });

  it("#334/AC-2 keeps a finished child in play only for the work that holds its completion", () => {
    const parent = { ...v2ThreadShell, latestUserAuthoredMessageAt: at(10) };
    const finished = { status: "completed", latestRunCompletedAt: at(5) } as const;
    const rows = deriveSubagentTreeRows(parent, [
      child("dev-server", 1, {
        ...finished,
        pendingBackgroundTasks: [{ kind: "command", taskId: "dev" }],
      }),
      child("awaited", 2, {
        ...finished,
        pendingBackgroundTasks: [{ kind: "command", taskId: "build", awaited: true }],
      }),
      child("blocked", 3, {
        status: "running",
        activityRunStatus: "running",
        blockedOnThreadWait: true,
      }),
      child("busy", 4, { status: "running", activityRunStatus: "running" }),
      child("failed-awaiting", 5, {
        status: "failed",
        latestRunCompletedAt: at(5),
        pendingBackgroundTasks: [{ kind: "command", taskId: "build", awaited: true }],
      }),
      child("queued-awaiting", 6, {
        status: "queued",
        pendingBackgroundTasks: [{ kind: "command", taskId: "build", awaited: true }],
      }),
    ]);
    expect(rows.map((row) => [row.threadId, row.status])).toEqual([
      ["dev-server", "done"],
      ["awaited", "waiting"],
      ["blocked", "waiting"],
      ["busy", "working"],
      ["failed-awaiting", "failed"],
      ["queued-awaiting", "waiting"],
    ]);
  });
});

describe("#1384/AC-6 deriveSubagentTreeRows keeps the thread's whole finished history", () => {
  it("#1384/AC-6 keeps children that finished before the latest user message", () => {
    const parent = { ...v2ThreadShell, latestUserAuthoredMessageAt: at(10) };
    const rows = deriveSubagentTreeRows(parent, [
      child("earlier-done", 1, { status: "completed", latestRunCompletedAt: at(5) }),
      child("earlier-failed", 2, { status: "failed", latestRunCompletedAt: at(6) }),
      child("never-ran", 3, { status: "idle", latestRunCompletedAt: null }),
    ]);
    expect(rows.map((row) => [row.threadId, row.status])).toEqual([
      ["earlier-done", "done"],
      ["earlier-failed", "failed"],
      ["never-ran", "done"],
    ]);
    expect(splitSubagentTreeRows(rows).previous).toHaveLength(3);
  });
});

describe("splitSubagentTreeRows", () => {
  const row = (key: string, status: SubagentTreeStatus): SubagentTreeRow => ({
    key,
    threadId: ThreadId.make(key),
    title: key,
    agentId: null,
    providerInstanceId: null,
    status,
    since: null,
  });

  it("#1384/AC-1 keeps working and waiting-on-person children active and folds finished ones", () => {
    const rows = [
      row("working", "working"),
      row("done", "done"),
      row("waiting", "waiting"),
      row("failed", "failed"),
      row("approval", "approval"),
      row("input", "input"),
    ];
    const { active, previous } = splitSubagentTreeRows(rows);
    expect(active.map((entry) => entry.key)).toEqual(["working", "waiting", "approval", "input"]);
    expect(previous.map((entry) => entry.key)).toEqual(["done", "failed"]);
  });

  it("#1384/AC-5 leaves nothing active when every child has finished", () => {
    const { active, previous } = splitSubagentTreeRows([row("a", "done"), row("b", "failed")]);
    expect(active).toEqual([]);
    expect(previous).toHaveLength(2);
  });

  it("#1384/AC-4 splits by Lineage's finished rule", () => {
    for (const status of ["completed", "failed", "error", "cancelled", "interrupted", "idle"]) {
      expect(isFinishedAgentStatus(status), status).toBe(true);
    }
    for (const status of ["running", "pending", "waiting", null, undefined]) {
      expect(isFinishedAgentStatus(status), String(status)).toBe(false);
    }
    const statuses: ReadonlyArray<SubagentTreeStatus> = [
      "working",
      "waiting",
      "approval",
      "input",
      "failed",
      "done",
    ];
    for (const status of statuses) {
      const { previous } = splitSubagentTreeRows([row(status, status)]);
      expect(previous.length === 1, status).toBe(isFinishedAgentStatus(status));
    }
  });
});

describe("splitAgentTitle", () => {
  const athena = "ahrena-engineering-development:athena" as const;

  it.each([
    "Athena: Link the AWS account",
    "athena · Link the AWS account",
    "ATHENA:Link the AWS account",
  ])("#1069/AC-1 drops the selected agent's own name from %s", (title) => {
    expect(splitAgentTitle(title, athena)).toEqual({
      title: "Link the AWS account",
      agentId: athena,
    });
  });

  it("#1069/AC-1 drops the selected agent's name from a sidebar row", () => {
    const parent = { ...v2ThreadShell, latestUserAuthoredMessageAt: at(10) };
    const rows = deriveSubagentTreeRows(parent, [
      child("athena", 11, {
        title: "Athena: Link the AWS account",
        agentSelection: { id: athena, revision: FRAMEWORK_REVISION },
        status: "running",
        activityRunStatus: "running",
      }),
      child("athena-done", 12, {
        title: "Athena: Link the AWS account",
        agentSelection: { id: athena, revision: FRAMEWORK_REVISION },
        status: "completed",
        latestRunCompletedAt: at(13),
      }),
    ]);
    expect(rows.map((row) => [row.threadId, row.title, row.agentId])).toEqual([
      ["athena", "Link the AWS account", athena],
      ["athena-done", "Link the AWS account", athena],
    ]);
  });

  it.each(["Apollo: Link the AWS account", "Link the AWS account", "Plan: Link the AWS account"])(
    "#1069/AC-2 leaves %s unchanged when it does not name the selected agent",
    (title) => {
      expect(splitAgentTitle(title, athena)).toEqual({ title, agentId: athena });
    },
  );

  it("#1069/AC-3 still infers the agent from its name in the title", () => {
    expect(splitAgentTitle("Athena · Link the AWS account", null)).toEqual({
      title: "Link the AWS account",
      agentId: athena,
    });
    expect(splitAgentTitle("Plan: Link the AWS account", null)).toEqual({
      title: "Plan: Link the AWS account",
      agentId: null,
    });
  });
});

describe("frameworkAgentOf", () => {
  it("#1079/AC-1 names a framework agent the way its rows show it", () => {
    expect(frameworkAgentOf("ahrena-engineering-development:athena")).toEqual({
      name: "athena",
      label: "Athena",
    });
  });

  it("#1079/AC-2 names nothing for an id that is not a framework agent", () => {
    expect(frameworkAgentOf(null)).toBeNull();
    expect(frameworkAgentOf("someone-else:helper")).toBeNull();
  });
});
