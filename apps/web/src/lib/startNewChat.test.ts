import { EnvironmentId, ProjectId, type ScopedProjectRef } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { DraftId } from "../composerDraftStore";
import type { ChatThreadActionContext } from "./chatThreadActions";
import { scopedGroupsForNewChat, startNewChat, type StartNewChatInput } from "./startNewChat";

const environmentId = EnvironmentId.make("local");
const refA: ScopedProjectRef = { environmentId, projectId: ProjectId.make("project-a") };
const refB: ScopedProjectRef = { environmentId, projectId: ProjectId.make("project-b") };
const draftId = "draft-1" as DraftId;

function setup(overrides: Partial<StartNewChatInput> & Partial<ChatThreadActionContext> = {}) {
  const opened: DraftId[] = [];
  const handleNewThread = vi.fn<ChatThreadActionContext["handleNewThread"]>(
    async (_ref, options) => {
      options?.onDraftReady?.(draftId);
    },
  );
  const openPicker = vi.fn();
  const context: ChatThreadActionContext = {
    activeDraftThread: overrides.activeDraftThread ?? null,
    activeThread: overrides.activeThread,
    defaultProjectRef: overrides.defaultProjectRef ?? null,
    handleNewThread,
  };
  const started = startNewChat({
    shiftKey: false,
    scopedProjectGroups: [],
    scopeGroupCount: 2,
    projectGroupCount: 2,
    context,
    openPicker,
    onDraftReady: (id) => opened.push(id),
    ...overrides,
  });
  return { handleNewThread, openPicker, opened, started };
}

describe("startNewChat from the workspace tab bar", () => {
  it("#332/AC-1 opens the project picker when there is no default project", async () => {
    const { handleNewThread, openPicker, started } = setup();
    await started;
    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(handleNewThread).not.toHaveBeenCalled();
  });

  it("#332/AC-1 falls back to the picker when the context has no project to start in", async () => {
    const { handleNewThread, openPicker, started } = setup({
      scopeGroupCount: 1,
      projectGroupCount: 1,
    });
    await started;
    expect(handleNewThread).not.toHaveBeenCalled();
    expect(openPicker).toHaveBeenCalledTimes(1);
  });

  it("#332/AC-2 starts in the viewed thread's project with one open project", async () => {
    const { handleNewThread, openPicker, started } = setup({
      activeThread: { environmentId, projectId: refA.projectId },
      defaultProjectRef: refB,
      scopeGroupCount: 1,
    });
    await started;
    expect(handleNewThread).toHaveBeenCalledWith(refA, expect.any(Object));
    expect(openPicker).not.toHaveBeenCalled();
  });

  it("#332/AC-2 starts in the only scoped project, widened by nothing else", async () => {
    const { handleNewThread, started } = setup({
      scopedProjectGroups: [{ environmentId, id: refA.projectId, memberProjectRefs: [refA] }],
    });
    await started;
    expect(handleNewThread).toHaveBeenCalledWith(refA, expect.any(Object));
  });

  it("#332/AC-3 hands the draft to the caller so it opens as a workspace tab", async () => {
    const { opened, started } = setup({
      activeThread: { environmentId, projectId: refA.projectId },
      scopeGroupCount: 1,
    });
    await started;
    expect(opened).toEqual([draftId]);
  });
});

describe("scopedGroupsForNewChat", () => {
  const groupA = { memberProjectRefs: [refA] };

  it("#332/AC-2 keeps the sidebar project filter for the tab bar", () => {
    expect(
      scopedGroupsForNewChat({
        boringSidebarEnabled: false,
        chosenProjectGroups: [groupA],
        viewed: refA,
      }),
    ).toEqual([groupA]);
    expect(
      scopedGroupsForNewChat({
        boringSidebarEnabled: false,
        chosenProjectGroups: [groupA],
        viewed: null,
      }),
    ).toEqual([groupA]);
  });

  it("#332/AC-2 ignores the filter in the folder sidebar", () => {
    expect(
      scopedGroupsForNewChat({
        boringSidebarEnabled: true,
        chosenProjectGroups: [groupA],
        viewed: refA,
      }),
    ).toEqual([]);
  });

  it("#332/AC-2 widens the filter when the viewed project is outside it", () => {
    expect(
      scopedGroupsForNewChat({
        boringSidebarEnabled: false,
        chosenProjectGroups: [groupA],
        viewed: refB,
      }),
    ).toEqual([]);
  });
});
