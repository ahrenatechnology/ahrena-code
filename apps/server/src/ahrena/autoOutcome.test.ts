import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { describe, expect, it } from "vite-plus/test";
import {
  OrchestrationV2TurnItem,
  NodeId,
  MessageId,
  RunId,
  ThreadId,
  ProviderThreadId,
  ProviderDriverKind,
  TurnItemId,
  ProviderTurnId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

import {
  isAutoSpecialistAction,
  autoInteractionAllowsCompletion,
  isAutoLocalWorkspacePreparation,
} from "./autoOutcome.ts";

const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

const item = (toolName: string, input: unknown = {}) =>
  decodeItem({
    id: "item-1",
    threadId: "thread-1",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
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

describe("Auto coordination tool aliases", () => {
  it.each(["read", "list", "send"])(
    "keeps canonical and legacy thread %s calls as coordination",
    (action) => {
      for (const prefix of ["ahrena", "t3"]) {
        const name = `${prefix}_thread_${action}`;
        expect(isAutoSpecialistAction(item(name))).toBe(false);
        expect(isAutoSpecialistAction(item(`mcp__ahrena-code__${name}`))).toBe(false);
        expect(isAutoSpecialistAction(item("tool_call", { name }))).toBe(false);
      }
    },
  );

  it("keeps specialist tools and unknown proxy targets classified as work", () => {
    expect(isAutoSpecialistAction(item("ahrena_project_create"))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", { name: "ahrena_project_create" }))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", {}))).toBe(true);
  });
});

it.each(["consult", "continue", "delegate", "blocked"] as const)(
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

it.each([
  "local",
  "title-only",
  "setup",
  "pending",
  "real-command",
  "wrong-run",
  "wrong-node",
  "wrong-thread",
  "wrong-provider",
  "native-turn",
  "native-item",
  "failed",
  "unfinished",
])("Auto workspace exemption validates %s provenance", (variant) => {
  const driver = ProviderDriverKind.make("codex");
  const run = {
    id: RunId.make("run"),
    threadId: ThreadId.make("thread"),
    rootNodeId: NodeId.make("root"),
    providerThreadId: ProviderThreadId.make("provider"),
  };
  const preparation = decodeItem({
    ...item("task_status"),
    id: derive.turnItemFromProviderItem({
      driver,
      nativeItemId: `workspace-preparation:${run.id}`,
    }),
    threadId: run.threadId,
    runId: run.id,
    nodeId: run.rootNodeId,
    providerThreadId: run.providerThreadId,
    type: "command_execution",
    input: "Preparing workspace",
    title: "Workspace ready",
    workspacePreparation: "local_ready",
    exitCode: 0,
    completedAt: DateTime.makeUnsafe("2026-12-13T00:00:00Z"),
    ...(variant === "title-only" ? { workspacePreparation: undefined } : {}),
    ...(variant === "setup" ? { workspacePreparation: "effects_possible" } : {}),
    ...(variant === "pending" ? { workspacePreparation: "local_pending" } : {}),
    ...(variant === "real-command" ? { id: TurnItemId.make("provider-command") } : {}),
    ...(variant === "wrong-run" ? { runId: RunId.make("other") } : {}),
    ...(variant === "wrong-node" ? { nodeId: NodeId.make("other") } : {}),
    ...(variant === "wrong-thread" ? { threadId: ThreadId.make("other") } : {}),
    ...(variant === "wrong-provider" ? { providerThreadId: ProviderThreadId.make("other") } : {}),
    ...(variant === "native-turn" ? { providerTurnId: ProviderTurnId.make("native") } : {}),
    ...(variant === "native-item"
      ? { nativeItemRef: { driver, nativeId: "native", strength: "strong" } }
      : {}),
    ...(variant === "failed" ? { exitCode: 1 } : {}),
    ...(variant === "unfinished" ? { completedAt: null } : {}),
  });
  expect(isAutoSpecialistAction(preparation)).toBe(true);
  expect(isAutoLocalWorkspacePreparation(preparation, run, driver)).toBe(variant === "local");
});
