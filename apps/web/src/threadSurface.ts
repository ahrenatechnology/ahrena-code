import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";

/**
 * A thread shown as a right panel tab beside the panel's own: a side chat or a subagent. Which one
 * is the thread's own lineage, so the surface only names it, and its environment when that is not
 * the panel's.
 */
export type ThreadSurface = {
  id: `thread:${string}`;
  kind: "thread";
  threadId: ThreadId;
  /** Set only for a thread of another environment this client is connected to directly. */
  environmentId?: EnvironmentId;
};

export const threadSurface = (threadId: ThreadId, environmentId?: EnvironmentId): ThreadSurface =>
  environmentId === undefined
    ? { id: `thread:${threadId}`, kind: "thread", threadId }
    : {
        id: `thread:${encodeURIComponent(environmentId)}:${threadId}`,
        kind: "thread",
        threadId,
        environmentId,
      };

/** The thread a tab in the panel of a thread on `panelEnvironmentId` shows. */
export const threadSurfaceRef = (
  panelEnvironmentId: EnvironmentId,
  surface: Pick<ThreadSurface, "threadId" | "environmentId">,
): ScopedThreadRef => scopeThreadRef(surface.environmentId ?? panelEnvironmentId, surface.threadId);

/**
 * A saved thread surface with its id rebuilt, or null when it names no thread. Builds before
 * subagents opened here saved it as `side-chat`.
 */
export function decodeThreadSurface(surface: object): ThreadSurface | null {
  const { kind, threadId, environmentId } = surface as Record<string, unknown>;
  if ((kind !== "thread" && kind !== "side-chat") || typeof threadId !== "string") return null;
  if (threadId === "") return null;
  return threadSurface(
    ThreadId.make(threadId),
    typeof environmentId === "string" && environmentId !== ""
      ? EnvironmentId.make(environmentId)
      : undefined,
  );
}
