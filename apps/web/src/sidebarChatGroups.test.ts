import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "./test-fixtures";
import { chatStatus, selectStatusTabThreads } from "./sidebarChatGroups";

function shell(id: string, overrides: ThreadFixtureOverrides = {}): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("remote"),
    id: ThreadId.make(id),
    ...overrides,
  });
}

const ids = (threads: readonly EnvironmentThreadShell[]) => threads.map((thread) => thread.id);

describe("selectStatusTabThreads", () => {
  const pinned = shell("pinned", { pinnedAt: "2026-01-01T00:00:00.000Z" });
  const plain = shell("plain");
  const claude = shell("claude");

  it("drops pinned chats when the pinned section is hidden", () => {
    const result = selectStatusTabThreads([pinned, plain], 0, {
      hidePinned: true,
      matchesAgent: null,
    });
    expect(ids(result.threads)).toEqual(ids([plain]));
  });

  it("keeps pinned chats when the pinned section is shown", () => {
    const result = selectStatusTabThreads([pinned, plain], 0, {
      hidePinned: false,
      matchesAgent: null,
    });
    expect(ids(result.threads)).toEqual(ids([pinned, plain]));
  });

  it("keeps only chats that match the active agent filter", () => {
    const result = selectStatusTabThreads([plain, claude], 0, {
      hidePinned: false,
      matchesAgent: (thread) => thread.id === claude.id,
    });
    expect(ids(result.threads)).toEqual(ids([claude]));
  });

  it("keeps the unloaded settled extra when loaded settled chats are removed", () => {
    const settledPinned = shell("settled-pinned", {
      pinnedAt: "2026-01-01T00:00:00.000Z",
      settledOverride: "settled",
    });
    const settled = shell("settled", { settledOverride: "settled" });
    const result = selectStatusTabThreads([settledPinned, settled], 5, {
      hidePinned: true,
      matchesAgent: null,
    });
    expect(ids(result.threads)).toEqual(ids([settled]));
    expect(result.settledCount).toBe(4);
  });
});

describe("chatStatus for a final message that asks the user", () => {
  const now = "2026-01-02T00:00:00.000Z";
  const completedRun = (status: "completed" | "failed" | "interrupted" | "cancelled") => ({
    runId: RunId.make("run-asking"),
    status,
    requestedAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
    assistantMessageId: null,
  });

  it("#393/AC-1 files a chat whose completed run asks under attention", () => {
    const asking = shell("asking", {
      latestRun: completedRun("completed"),
      runtime: null,
      latestRunAsksUser: true,
    });
    expect(chatStatus(asking, now)).toBe("attention");
  });

  it("#393/AC-2 moves the chat back once the user answers and a run starts", () => {
    const answered = shell("answered", {
      latestRun: { ...completedRun("completed"), completedAt: null },
      latestRunAsksUser: false,
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-asking"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
    });
    expect(chatStatus(answered, now)).toBe("working");
  });

  it.each(["failed", "interrupted", "cancelled"] as const)(
    "#393/AC-3 keeps a %s run out of attention",
    (status) => {
      const ended = shell("ended", {
        latestRun: completedRun(status),
        runtime: null,
        latestRunAsksUser: true,
      });
      expect(chatStatus(ended, now)).not.toBe("attention");
    },
  );

  it("#393/AC-1 lets a snooze hold a chat that only asks in its reply text", () => {
    const snoozed = shell("snoozed-asking", {
      latestRun: completedRun("completed"),
      runtime: null,
      latestRunAsksUser: true,
      snoozedUntil: "2026-01-03T00:00:00.000Z",
      snoozedAt: "2026-01-01T12:00:00.000Z",
    });
    expect(chatStatus(snoozed, now)).toBe("snoozed");
  });

  it("#393/AC-1 lets a chat the user settled stay settled", () => {
    const settled = shell("settled-asking", {
      latestRun: completedRun("completed"),
      runtime: null,
      latestRunAsksUser: true,
      settledOverride: "settled",
    });
    expect(chatStatus(settled, now)).toBe("settled");
  });

  it("#393/AC-4 keeps a pending approval in attention even when snoozed", () => {
    const approval = shell("approval", {
      latestRun: completedRun("completed"),
      runtime: null,
      hasPendingApprovals: true,
      snoozedUntil: "2026-01-03T00:00:00.000Z",
      snoozedAt: "2026-01-01T12:00:00.000Z",
    });
    expect(chatStatus(approval, now)).toBe("attention");
  });

  it("#393/AC-3 keeps a final message that does not ask out of attention", () => {
    const plain = shell("plain-ended", {
      latestRun: completedRun("completed"),
      runtime: null,
      latestRunAsksUser: false,
    });
    expect(chatStatus(plain, now)).toBe("idle");
  });
});
