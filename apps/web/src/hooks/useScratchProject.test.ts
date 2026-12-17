import type { EnvironmentId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { createScratchProjectActions } from "./useScratchProject";

// The scratch project is opened through the server; the test only needs it to succeed.
vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: (async () => ({
    _tag: "Success",
    value: { environmentId: "local", id: "scratch" },
    // The stub returns only the Success shape this test reads, not the full command result type.
  })) as unknown as (typeof import("@t3tools/client-runtime/state/runtime"))["runAtomCommand"],
}));

const local = "local" as EnvironmentId;
const remote = "remote" as EnvironmentId;
const other = "other" as EnvironmentId;

function scratchEnvironment(environmentId: EnvironmentId, scratchWorkspaceRoot: string | null) {
  return {
    environmentId,
    connection: { phase: "connected" },
    serverConfig: { scratchWorkspaceRoot },
  } as never;
}

function actions(
  primary: EnvironmentId | null,
  localRoot: string | null,
  remoteRoot: string | null = "/remote/scratch",
) {
  const environments = [
    scratchEnvironment(local, localRoot),
    scratchEnvironment(remote, remoteRoot),
    scratchEnvironment(other, "/other/scratch"),
  ];
  return createScratchProjectActions({
    environments: () => environments,
    primaryEnvironmentId: () => primary,
    registry: AtomRegistry.make(),
    handleNewThread: async () => null,
  });
}

describe("scratchEnvironmentId", () => {
  it("prefers the primary environment over the one on screen", () => {
    expect(actions(local, "/local/scratch").scratchEnvironmentId(remote)).toBe(local);
    expect(actions(local, "/local/scratch").scratchEnvironmentId(null)).toBe(local);
  });
});

describe("startScratchThread", () => {
  it("#332/AC-3 hands the draft options to the new thread so it can open as a tab", async () => {
    const handleNewThread = vi.fn(async () => null);
    const scratch = createScratchProjectActions({
      environments: () => [scratchEnvironment(local, "/local/scratch")],
      primaryEnvironmentId: () => local,
      registry: AtomRegistry.make(),
      handleNewThread,
    });
    const onDraftReady = vi.fn();
    await scratch.startScratchThread(local, { onDraftReady });
    expect(handleNewThread).toHaveBeenCalledWith(expect.anything(), { onDraftReady });
  });
});
