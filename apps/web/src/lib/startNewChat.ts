import type { ScopedProjectRef } from "@t3tools/contracts";
import {
  resolveScopedNewThreadProjectRef,
  shouldCreateNewThreadInCurrentProject,
} from "../components/Sidebar.logic";
import type { DraftId } from "../composerDraftStore";
import { startNewThreadFromContext, type ChatThreadActionContext } from "./chatThreadActions";

export interface StartNewChatInput {
  readonly shiftKey: boolean;
  /** Projects the surface is filtered to; empty when it has no filter (or must always ask). */
  readonly scopedProjectGroups: readonly {
    readonly environmentId: string;
    readonly id: string;
    readonly memberProjectRefs: readonly ScopedProjectRef[];
  }[];
  /** Open (not archived) project groups. */
  readonly scopeGroupCount: number;
  readonly projectGroupCount: number;
  readonly context: ChatThreadActionContext;
  /** Opens the `new-thread-in` project picker. */
  readonly openPicker: () => void;
  /** Called with the draft the chat lands on, whether it starts here or after the picker. */
  readonly onDraftReady?: (draftId: DraftId) => void;
  /** Called once when a chat is about to start or the picker is about to open. */
  readonly beforeStart?: () => void;
}

/**
 * The one "New chat" decision, shared by the sidebar and the workspace tab bar: a scoped
 * project, else the viewed or default project, else the project picker.
 */
export async function startNewChat(input: StartNewChatInput): Promise<void> {
  const { context, onDraftReady } = input;
  const handleNewThread: ChatThreadActionContext["handleNewThread"] = onDraftReady
    ? (projectRef, options) => context.handleNewThread(projectRef, { ...options, onDraftReady })
    : context.handleNewThread;
  input.beforeStart?.();
  const scopedProjectRef = resolveScopedNewThreadProjectRef({
    shiftKey: input.shiftKey,
    scopedProjectGroups: input.scopedProjectGroups,
    viewed: context.activeThread ?? context.activeDraftThread,
  });
  if (scopedProjectRef) {
    await handleNewThread(scopedProjectRef);
    return;
  }
  if (
    shouldCreateNewThreadInCurrentProject(
      input.shiftKey,
      input.scopeGroupCount,
      input.projectGroupCount,
    )
  ) {
    // With no current or open project, such as when every project is archived, pick one.
    const started = await startNewThreadFromContext({ ...context, handleNewThread });
    if (!started) input.openPicker();
    return;
  }
  input.openPicker();
}
