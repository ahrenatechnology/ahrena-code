import { EnvironmentId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "./test-fixtures";
import {
  chatStatus,
  groupChats,
  PINNED_CHAT_GROUP_ID,
  recentChats,
  selectStatusTabThreads,
} from "./sidebarChatGroups";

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

  it("keeps pinned chats, which a status tab lists with the rest", () => {
    const result = selectStatusTabThreads([pinned, plain], 0, { matchesAgent: null });
    expect(ids(result.threads)).toEqual(ids([pinned, plain]));
  });

  it("keeps only chats that match the active agent filter", () => {
    const result = selectStatusTabThreads([plain, claude], 0, {
      matchesAgent: (thread) => thread.id === claude.id,
    });
    expect(ids(result.threads)).toEqual(ids([claude]));
  });

  it("keeps the unloaded settled extra when loaded settled chats are removed", () => {
    const settledClaude = shell("settled-claude", { settledOverride: "settled" });
    const settledPlain = shell("settled-plain", { settledOverride: "settled" });
    const result = selectStatusTabThreads([settledClaude, settledPlain], 5, {
      matchesAgent: (thread) => thread.id === settledClaude.id,
    });
    expect(ids(result.threads)).toEqual(ids([settledClaude]));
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

describe("a pinned parent whose child works", () => {
  const now = "2026-01-02T00:00:00.000Z";
  const parent = shell("parent", {
    pinnedAt: "2026-01-01T00:00:00.000Z",
    remoteWorking: true,
  });
  const group = { id: "infra", name: "Infra", collapsed: false, threadKeys: [] as string[] };
  const placed = (entries: ReturnType<typeof groupChats>) =>
    entries.flatMap((entry) => entry.threads.map((thread) => [entry.group.id, thread.id] as const));

  it("#552/AC-2 reads as working", () => {
    expect(chatStatus(parent, now)).toBe("working");
  });

  it("#552/AC-2 is listed under Working while the pinned strip hides the Pinned group", () => {
    const entries = groupChats([group], [parent], "working", now, false, false, [], true);
    expect(placed(entries)).toEqual([["", parent.id]]);
  });

  it("#552/AC-2 keeps the Pinned group for the unfiltered list", () => {
    const entries = groupChats([group], [parent], "all", now, false, false, [], true);
    expect(placed(entries)).toEqual([[PINNED_CHAT_GROUP_ID, parent.id]]);
  });

  it("#552/AC-2 keeps pinned chats in the Pinned group while that section is shown", () => {
    const entries = groupChats([group], [parent], "working", now, false, false, [], false);
    expect(placed(entries)).toEqual([[PINNED_CHAT_GROUP_ID, parent.id]]);
  });

  it("#552/AC-2 counts the pinned parent in the Working tab", () => {
    const { threads } = selectStatusTabThreads([parent, shell("plain")], 0, {
      matchesAgent: null,
    });
    expect(threads.filter((thread) => chatStatus(thread, now) === "working")).toEqual([parent]);
  });
});

describe("recentChats", () => {
  const now = "2026-12-10T12:00:00.000Z";
  const threads = [
    shell("old", { updatedAt: "2026-12-01T00:00:00.000Z" }),
    shell("new", { updatedAt: "2026-12-09T00:00:00.000Z" }),
    shell("pinned", { updatedAt: "2026-11-01T00:00:00.000Z", pinnedAt: now }),
    shell("mid", { updatedAt: "2026-12-05T00:00:00.000Z" }),
  ];
  const listed = (...args: Parameters<typeof recentChats>) =>
    recentChats(...args).map((entry) => ids(entry.threads));

  it("#1054/AC-2 lists every chat once by last update, pinned first", () => {
    expect(listed(threads, "all", now)).toEqual([["pinned", "new", "mid", "old"]]);
  });

  it("#1054/AC-2 leaves pinned chats to the tab strip, except under a status filter", () => {
    expect(listed(threads, "all", now, true)).toEqual([["new", "mid", "old"]]);
    expect(listed(threads, "idle", now, true)).toEqual([["new", "mid", "old", "pinned"]]);
  });

  it("#1054/AC-4 applies the status filter, with no entry when nothing matches", () => {
    const settled = shell("settled", { settledOverride: "settled" });
    expect(listed([...threads, settled], "settled", now)).toEqual([["settled"]]);
    expect(listed(threads, "problem", now)).toEqual([]);
  });
});
