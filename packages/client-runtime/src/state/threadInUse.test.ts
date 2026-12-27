import {
  MessageId,
  NodeId,
  PROVIDER_THREAD_IN_USE_FAILURE_CODE,
  RunId,
  TurnItemId,
  type OrchestrationV2ProviderThreadHolder,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { v2Projection } from "./orchestrationV2TestFixtures.ts";
import { deriveThreadRuntime } from "./threadExecution.ts";
import { describeThreadInUse, deriveThreadInUse, threadInUseRetryTurn } from "./threadInUse.ts";

const now = DateTime.makeUnsafe("2026-07-28T10:00:00.000Z");

const holder = (
  clientKind: OrchestrationV2ProviderThreadHolder["clientKind"],
  overrides: Partial<OrchestrationV2ProviderThreadHolder> = {},
): OrchestrationV2ProviderThreadHolder => ({
  clientKind,
  pid: null,
  processName: null,
  since: null,
  ...overrides,
});

function failedProjection(input: {
  readonly code?: string;
  readonly threadHolder?: OrchestrationV2ProviderThreadHolder;
  readonly notification?: boolean;
  readonly withoutMessage?: boolean;
  readonly text?: string;
}) {
  const run = {
    id: RunId.make("run-1"),
    threadId: v2Projection.thread.id,
    ordinal: 1,
    providerInstanceId: v2Projection.thread.providerInstanceId,
    modelSelection: v2Projection.thread.modelSelection,
    providerThreadId: null,
    userMessageId: MessageId.make("message-1"),
    rootNodeId: NodeId.make("root"),
    activeAttemptId: null,
    status: "failed" as const,
    requestedAt: now,
    startedAt: now,
    completedAt: now,
    checkpointId: null,
    contextHandoffId: null,
  };
  const item = {
    id: TurnItemId.make("error-1"),
    threadId: v2Projection.thread.id,
    runId: run.id,
    nodeId: run.rootNodeId,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    type: "error" as const,
    status: "failed" as const,
    title: "Provider turn failed to start",
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    failure: {
      class: "provider_error" as const,
      message: "This conversation is open in another Codex client",
      code: input.code ?? PROVIDER_THREAD_IN_USE_FAILURE_CODE,
      retryable: null,
      ...(input.threadHolder ? { threadHolder: input.threadHolder } : {}),
    },
  };
  const message = {
    createdBy: "user" as const,
    creationSource: "web" as const,
    id: run.userMessageId,
    threadId: v2Projection.thread.id,
    runId: run.id,
    nodeId: run.rootNodeId,
    role: "user" as const,
    text: input.text ?? "Fix the bug",
    attachments: [],
    streaming: false,
    createdAt: now,
    updatedAt: now,
    ...(input.notification
      ? {
          notification: {
            source: { kind: "system" as const },
            outcome: "updated" as const,
            summary: "Resumed thread",
          },
        }
      : {}),
  };
  return {
    ...v2Projection,
    runs: [run],
    turnItems: [item],
    messages: input.withoutMessage ? [] : [message],
  };
}

const derive = (input: Parameters<typeof failedProjection>[0], canOperate = true) => {
  const projection = failedProjection(input);
  return deriveThreadInUse(projection, deriveThreadRuntime(projection), canOperate);
};

describe("deriveThreadInUse", () => {
  it("#814/AC-1 reads the holder of a thread another client is writing to", () => {
    const threadHolder = holder("chatgpt_app", { since: "2026-07-28T09:00:00.000Z" });
    expect(derive({ threadHolder })?.holder).toEqual(threadHolder);
    expect(derive({})?.holder).toBeNull();
    expect(derive({ code: "other_failure", threadHolder })).toBeNull();
  });

  it("#814/AC-3 retries the failed turn's own message", () => {
    expect(derive({})?.retry).toEqual({
      text: "Fix the bug",
      attachments: [],
      modelSelection: v2Projection.thread.modelSelection,
    });
    expect(derive({ withoutMessage: true })?.retry).toBeNull();
  });

  it("#814/AC-3 resends a system wake's own text, and offers nothing for a run without one", () => {
    const wake = "Delegated task 7 asked a question and is still working.";
    expect(derive({ notification: true, text: wake })?.retry?.text).toBe(wake);
    expect(derive({ notification: true, text: "" })?.retry).toBeNull();
    expect(derive({ text: " " })?.retry).toBeNull();
  });

  it("#814/AC-3 offers no retry without the permission to operate the thread", () => {
    const threadHolder = holder("chatgpt_app");
    expect(derive({ threadHolder }, false)).toEqual({ holder: threadHolder, retry: null });
  });

  it("#814/AC-3 resumes by starting a new turn now, with the thread's saved modes", () => {
    const retry = derive({})!.retry!;
    expect(
      threadInUseRetryTurn(v2Projection.thread, retry, MessageId.make("message-2")),
    ).toMatchObject({
      threadId: v2Projection.thread.id,
      message: { messageId: "message-2", role: "user", text: "Fix the bug" },
      runtimeMode: v2Projection.thread.runtimeMode,
      interactionMode: v2Projection.thread.interactionMode,
      dispatchMode: "start",
    });
  });
});

describe("describeThreadInUse", () => {
  it.each([
    ["ahrena_code", "An earlier Ahrena Code session", "Resume here"],
    ["chatgpt_app", "An external client, the ChatGPT desktop app", "Try again"],
    ["unknown", "Another Codex process", "Try again"],
  ] as const)("#814/AC-1 #814/AC-3 names %s and since when", (clientKind, name, action) => {
    const timed = describeThreadInUse(holder(clientKind), "10:15", mSource, true);
    expect(timed.details[0]).toContain(name);
    expect(timed.details[0]).toContain("since about 10:15");
    expect(timed.actionLabel).toBe(action);
    expect(describeThreadInUse(holder(clientKind), null, mSource, true).details[0]).not.toContain(
      "since",
    );
  });

  it("#814/AC-3 says when Resume here takes an earlier session back, only if it is offered", () => {
    const threadHolder = holder("ahrena_code");
    expect(describeThreadInUse(threadHolder, null, mSource, true).details[1]).toBe(
      "Use Resume here to continue in this session once that session has finished.",
    );
    expect(describeThreadInUse(threadHolder, null, mSource, false).details[1]).toBe(
      "You can continue here once that session has finished.",
    );
  });

  it("#814/AC-3 tells the person to quit the app, since its engine comes back", () => {
    const copy = describeThreadInUse(holder("chatgpt_app"), null, mSource, true);
    expect(copy.title).toBe("Quit the ChatGPT app");
    expect(copy.details[1]).toContain("starts it again");
  });

  it("#814/AC-1 names the process of a client it cannot quit for the person", () => {
    const copy = describeThreadInUse(
      holder("codex_cli", { processName: "codex", pid: 42 }),
      null,
      mSource,
      true,
    );
    expect(copy.details[1]).toBe("Process codex (pid 42).");
    expect(describeThreadInUse(null, null, mSource, true).details).toEqual([
      "Another Codex process is holding this conversation.",
    ]);
  });
});
