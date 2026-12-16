import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture, type ThreadFixtureOverrides } from "./test-fixtures";
import { selectStatusTabThreads } from "./sidebarChatGroups";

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
