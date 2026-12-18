import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { describe, expect, it } from "vite-plus/test";
import {
  OrchestrationV2TurnItem,
  NodeId,
  MessageId,
  RunId,
  ThreadId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

import {
  AUTO_ANSWER_REFUSAL,
  autoAnswerGuardFor,
  isAutoSpecialistAction,
  makeAutoAnswerGuard,
  autoInteractionAllowsCompletion,
  autoInteractionPermitsCoordinatorWork,
} from "./autoOutcome.ts";

const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

const driver = ProviderDriverKind.make("codex");

// The coordinator's provider stamps a native reference on every item it produces.
const providerRef = { driver, nativeId: "native-item", strength: "strong" } as const;

const item = (toolName: string, input: unknown = {}) =>
  decodeItem({
    id: "item-1",
    threadId: "thread-1",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: providerRef,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-11T00:00:00Z"),
    type: "dynamic_tool",
    toolName,
    input,
  });

describe("Auto coordination tools", () => {
  it.each([
    "orchestrator_capabilities",
    "task_status",
    "delegate_task",
    "task_cancel",
    "send_to_user",
    "create_threads",
    "ahrena_thread_launch",
    "ahrena_thread_read",
    "ahrena_thread_list",
    "ahrena_thread_send",
    "ahrena_thread_wait",
    "ahrena_background_wait",
    "t3_thread_read",
    "t3_thread_send",
  ])("keeps the app's own %s tool as coordination in every provider's naming", (name) => {
    for (const toolName of [
      name,
      `mcp__ahrena-code__${name}`,
      `mcp__t3-code__${name}`,
      `ahrena-code-direct.${name}`,
    ])
      expect(isAutoSpecialistAction(item(toolName)), toolName).toBe(false);
    expect(isAutoSpecialistAction(item("tool_call", { name }))).toBe(false);
  });

  it.each(["tool_search", "ToolSearch", "mcp__ahrena-code__tool_search"])(
    "keeps tool search %s as coordination",
    (name) => {
      expect(isAutoSpecialistAction(item(name))).toBe(false);
    },
  );

  it("counts a tool of an external server, even one named like an app tool, as work", () => {
    expect(isAutoSpecialistAction(item("mcp__slack__search"))).toBe(true);
    expect(isAutoSpecialistAction(item("mcp__linear__delegate_task"))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", { name: "mcp__slack__search" }))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", {}))).toBe(true);
    expect(isAutoSpecialistAction(item("brand_new_third_party_tool"))).toBe(true);
  });
});

describe("Auto turn item provenance", () => {
  const command = (overrides: Record<string, unknown>) =>
    decodeItem({
      ...item("task_status"),
      type: "command_execution",
      input: "pnpm test",
      exitCode: 0,
      ...overrides,
    });

  it.each(["command_execution", "file_change", "file_search", "web_search"] as const)(
    "counts a %s the coordinator's provider produced as specialist work",
    (type) => {
      const base = { ...item("task_status"), type };
      const produced =
        type === "command_execution"
          ? { input: "ls" }
          : type === "file_change"
            ? { fileName: "billing.ts" }
            : { query: "billing" };
      expect(isAutoSpecialistAction(decodeItem({ ...base, ...produced }))).toBe(true);
    },
  );

  it.each([undefined, "local_pending", "local_ready", "effects_possible"] as const)(
    "never counts a server-owned workspace preparation (%s)",
    (workspacePreparation) => {
      const runId = RunId.make("run");
      const preparation = command({
        id: derive.turnItemFromProviderItem({
          driver,
          nativeItemId: `workspace-preparation:${runId}`,
        }),
        threadId: ThreadId.make("thread"),
        runId,
        nodeId: NodeId.make("root"),
        nativeItemRef: null,
        title: "Workspace ready",
        input: "Preparing workspace",
        ...(workspacePreparation === undefined ? {} : { workspacePreparation }),
      });
      expect(isAutoSpecialistAction(preparation)).toBe(false);
    },
  );

  it("does not let a provider-produced command borrow the preparation marker", () => {
    expect(
      isAutoSpecialistAction(
        command({ title: "Workspace ready", workspacePreparation: "local_ready" }),
      ),
    ).toBe(true);
  });

  it("never counts a server-owned tool item, whatever its name", () => {
    expect(
      isAutoSpecialistAction(decodeItem({ ...item("slack_search"), nativeItemRef: null })),
    ).toBe(false);
  });
});

it.each(["answer", "consult", "continue", "delegate", "blocked"] as const)(
  "preserves the durable %s decision after a status observation",
  (action) => {
    const interaction = {
      taskId: NodeId.make("task"),
      kind: "status" as const,
      runtimeDecision: {
        requestId: MessageId.make("request"),
        action,
        context: "Accepted by runtime",
      },
    };
    expect(autoInteractionAllowsCompletion(interaction)).toBe(true);
    expect(autoInteractionAllowsCompletion(interaction, false)).toBe(
      action === "delegate" || action === "continue",
    );
  },
);

it.each(["answer", "consult", "continue", "delegate", "blocked"] as const)(
  "lets the coordinator's own tool actions stand under an answer or an accepted specialist task (%s)",
  (action) => {
    const interaction = {
      taskId: NodeId.make("task"),
      kind: "status" as const,
      runtimeDecision: {
        requestId: MessageId.make("request"),
        action,
        context: "Accepted by runtime",
      },
    };
    expect(autoInteractionPermitsCoordinatorWork(interaction, "request")).toBe(
      action === "answer" || action === "delegate" || action === "continue",
    );
    expect(autoInteractionPermitsCoordinatorWork(interaction, "another-request")).toBe(false);
  },
);

describe("Auto answer turn guard", () => {
  // A lookup under `answer` must not become a send, reply or write.
  it.each([
    "mcp__claude_ai_Slack__slack_send_message",
    "mcp__claude_ai_Gmail__create_draft",
    "mcp__claude_ai_Gmail__reply_to_thread",
    "mcp__github__create_issue",
    "mcp__github__add_issue_comment",
    "mcp__github__updateIssue",
    "mcp__claude_ai_Notion__notion-update-page",
    "mcp__claude_ai_Google_Drive__delete_file",
    "mcp__claude_ai_Slack__slack_post_message",
  ])("#232/AC-1 refuses the connector write %s and points at delegate_task", (name) => {
    const reason = makeAutoAnswerGuard()(name, {});
    expect(reason).toBe(AUTO_ANSWER_REFUSAL);
    expect(reason).toContain("delegate_task");
  });

  it.each([
    "mcp__claude_ai_Slack__slack_search_public",
    "mcp__claude_ai_Gmail__get_thread",
    "mcp__claude_ai_Gmail__list_drafts",
    "mcp__github__list_issues",
    "mcp__claude_ai_Notion__notion-fetch",
    "mcp__ahrena-code__delegate_task",
    "mcp__ahrena-code__ahrena_thread_send",
    "mcp__ahrena-code__tool_call",
    "ToolSearch",
    "Bash",
    "Read",
  ])("allows %s", (name) => {
    expect(makeAutoAnswerGuard()(name, { command: "ls" })).toBeNull();
  });

  it("#232/AC-1 allows the first single-file write and refuses a second distinct file", () => {
    const guard = makeAutoAnswerGuard();
    expect(guard("Write", { file_path: "/w/a.md" })).toBeNull();
    expect(guard("Edit", { file_path: "/w/a.md" })).toBeNull();
    expect(guard("Write", { file_path: "/w/b.md" })).toBe(AUTO_ANSWER_REFUSAL);
    expect(guard("NotebookEdit", { notebook_path: "/w/n.ipynb" })).toBe(AUTO_ANSWER_REFUSAL);
    // A new turn gets a new guard, so its first write is allowed again.
    expect(makeAutoAnswerGuard()("Write", { file_path: "/w/b.md" })).toBeNull();
  });
});

describe("Auto answer turn guard selection", () => {
  const interaction = (action: "answer" | "delegate" | "continue" | "consult" | "blocked") => ({
    taskId: NodeId.make("task"),
    kind: "result" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
    },
  });

  it("guards only the turn whose own request the runtime recorded as an answer", () => {
    expect(autoAnswerGuardFor(interaction("answer"), "message-1")).toBeTypeOf("function");
    expect(autoAnswerGuardFor(interaction("answer"), "message-2")).toBeUndefined();
    expect(autoAnswerGuardFor(undefined, "message-1")).toBeUndefined();
    for (const action of ["delegate", "continue", "consult", "blocked"] as const)
      expect(autoAnswerGuardFor(interaction(action), "message-1"), action).toBeUndefined();
  });
});
