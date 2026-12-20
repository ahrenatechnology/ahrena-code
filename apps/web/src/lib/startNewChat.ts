import type { ScopedProjectRef } from "@t3tools/contracts";
import {
  resolveScopedNewThreadProjectRef,
  shouldCreateNewThreadInCurrentProject,
} from "../components/Sidebar.logic";
import type { DraftId } from "../composerDraftStore";
import { startNewThreadFromContext, type ChatThreadActionContext } from "./chatThreadActions";

export interface StartNewChatInput {
  readonly shiftKey: boolean;
  /** An environment filter restricts automatic targets to the visible groups. */
  readonly hasEnvironmentFilter?: boolean;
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
    input.shiftKey ||
    shouldCreateNewThreadInCurrentProject(
      input.hasEnvironmentFilter ?? false,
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

/**
 * The project groups a surface without its own route reveal scopes New chat to. The folder
 * sidebar never scopes. The sidebar widens its scope when the open thread is outside it; this
 * mirrors that, so a viewed project outside the filter keeps New chat in the viewed project.
 */
export function scopedGroupsForNewChat<
  TGroup extends { readonly memberProjectRefs: readonly ScopedProjectRef[] },
>(input: {
  readonly boringSidebarEnabled: boolean;
  readonly chosenProjectGroups: readonly TGroup[];
  readonly viewed:
    | { readonly environmentId: string; readonly projectId: string }
    | null
    | undefined;
}): readonly TGroup[] {
  const { viewed } = input;
  if (input.boringSidebarEnabled) return [];
  if (
    viewed &&
    !input.chosenProjectGroups.some((group) =>
      group.memberProjectRefs.some(
        (ref) => ref.environmentId === viewed.environmentId && ref.projectId === viewed.projectId,
      ),
    )
  ) {
    return [];
  }
  return input.chosenProjectGroups;
}
