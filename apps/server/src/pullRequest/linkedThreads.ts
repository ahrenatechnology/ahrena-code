import { linkedSessionPullRequestOf } from "../issue/linkedThreads.ts";
import {
  normalizeThreadPullRequestKey,
  threadPullRequestKeyOf,
  threadPullRequestKeysEqual,
} from "../sourceControl/threadPullRequests.ts";
import {
  PullRequestLinkedThreadsResult,
  type IssueLinkedSessionPullRequest,
  type ThreadPullRequestLink,
  PullRequestOperationError,
  threadIssueKeyOf,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type ThreadId,
  type ThreadPullRequestKey,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeLinkedThreads = Schema.decodeUnknownEffect(PullRequestLinkedThreadsResult);

export const listLinkedPullRequestThreads = Effect.fn("listLinkedPullRequestThreads")(
  function* (input: ThreadPullRequestKey) {
    const key = normalizeThreadPullRequestKey(input);
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      id: string;
      projectId: string;
      title: string;
      archivedAt: string | null;
      settled: number;
      host: string;
      repository: string;
      number: number;
      url: string;
    }>`
      SELECT t.thread_id AS id, t.project_id AS "projectId", t.title,
        t.archived_at AS "archivedAt",
        (json_extract(t.payload_json, '$.settledAt') IS NOT NULL
          OR json_extract(t.payload_json, '$.settledOverride') IS 'settled') AS settled,
        json_extract(link.value, '$.host') AS host,
        json_extract(link.value, '$.repository') AS repository,
        json_extract(link.value, '$.number') AS number,
        json_extract(link.value, '$.url') AS url,
        t.updated_at AS "updatedAt"
      FROM orchestration_v2_projection_threads AS t
      JOIN json_each(t.payload_json, '$.pullRequests') AS link
      WHERE t.deleted_at IS NULL
        AND (CASE WHEN json_valid(t.payload_json)
             THEN json_type(t.payload_json, '$.pullRequests[0]')
             END) IS NOT NULL
        AND CASE
          WHEN json_extract(link.value, '$.number') = ${key.number}
            AND json_extract(link.value, '$.source') != 'stack-dismissed'
          THEN json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          ELSE 0
        END
      ORDER BY "updatedAt" DESC, id ASC
    `.pipe(NodeSqliteClient.readOnly);
    // Links stored before a forge's key canonicalization widened can name one pull request twice.
    const matching = new Map(
      rows.filter((row) => threadPullRequestKeysEqual(row, key)).map((row) => [row.id, row]),
    );
    const threads = [...matching.values()].map(({ id, projectId, title, archivedAt, settled }) => ({
      id,
      projectId,
      title,
      archivedAt,
      settled: settled === 1,
    }));
    return yield* decodeLinkedThreads({ threads });
  },
  Effect.mapError(
    (cause) =>
      new PullRequestOperationError({
        operation: "linkedThreads",
        detail: "Could not load linked threads.",
        cause,
      }),
  ),
);

/** What the linked-threads answers show of a thread, kept to tell whether an event changes them. */
interface TrackedThread {
  readonly issueKeys: ReadonlyArray<string>;
  /** Every link, dismissed ones too, so an update that revives one is seen. */
  readonly pullRequests: ReadonlyArray<{
    readonly source: ThreadPullRequestLink["source"];
    readonly listed: IssueLinkedSessionPullRequest;
  }>;
  readonly rest: string;
}

// Mirrors the rows and filters of `listLinkedPullRequestThreads` and `listLinkedIssueThreads`.
function trackedThreadOf(thread: OrchestrationV2AppThread): TrackedThread | null {
  if (thread.deletedAt !== null || thread.lineage.sideChat === true) return null;
  const settled = thread.settledAt !== null || thread.settledOverride === "settled";
  return {
    issueKeys: (thread.issues ?? []).map(threadIssueKeyOf),
    pullRequests: (thread.pullRequests ?? []).map((link) => ({
      source: link.source,
      listed: linkedSessionPullRequestOf(link),
    })),
    rest: JSON.stringify([thread.title, thread.projectId, thread.archivedAt !== null, settled]),
  };
}

/** `null` when no answer lists the thread. */
function linkedThreadsView(tracked: TrackedThread | null): string | null {
  if (tracked === null) return null;
  const visible = tracked.pullRequests.filter(({ source }) => source !== "stack-dismissed");
  const keys = [
    ...visible.map(({ listed }) => threadPullRequestKeyOf(listed)),
    ...tracked.issueKeys,
  ].toSorted();
  if (keys.length === 0) return null;
  return JSON.stringify([keys, tracked.rest, visible.map(({ listed }) => listed)]);
}

function withLinkUpdate(tracked: TrackedThread, updated: ThreadPullRequestLink): TrackedThread {
  // Mirrors applyThreadPullRequestLinkUpdate: one link per key, replaced in place.
  let replaced = false;
  return {
    ...tracked,
    pullRequests: tracked.pullRequests.flatMap((entry) => {
      if (!threadPullRequestKeysEqual(entry.listed, updated)) return [entry];
      if (replaced) return [];
      replaced = true;
      return [{ source: updated.source, listed: linkedSessionPullRequestOf(updated) }];
    }),
  };
}

/**
 * Tells how a domain event changed `pullRequests.linkedThreads` and `issues.linkedThreads`
 * answers, so readers can refresh on change instead of polling. `reordered` means activity on a linked thread, or on one whose links
 * are unknown since a restart, which can reorder answers. A thread's first full event after a
 * restart counts as a change, since its earlier links are unknown.
 */
export function makeLinkedThreadsChangeDetector() {
  // A thread no answer lists is kept as `null`.
  const tracked = new Map<ThreadId, TrackedThread | null>();
  // Last activity of each thread with visible links.
  const activeAt = new Map<ThreadId, number>();
  // The parent of each subagent thread seen, so a subagent's activity reaches the thread it works for.
  const subagentParent = new Map<ThreadId, ThreadId>();
  // The nearest ancestor along the subagent chain that an answer lists, or `unseen` when the walk
  // reaches one not seen since startup, which may be listed already.
  const listedAncestor = (threadId: ThreadId): ThreadId | "unseen" | null => {
    const seen = new Set<ThreadId>([threadId]);
    for (
      let parent = subagentParent.get(threadId);
      parent !== undefined && !seen.has(parent);
      parent = subagentParent.get(parent)
    ) {
      seen.add(parent);
      if (!tracked.has(parent)) return "unseen";
      if ((tracked.get(parent) ?? null) !== null) return parent;
    }
    return null;
  };
  const active = (threadId: ThreadId, at: DateTime.Utc): boolean => {
    const previous = activeAt.get(threadId);
    if (previous === undefined) return false;
    const millis = DateTime.toEpochMillis(at);
    if (millis <= previous) return false;
    activeAt.set(threadId, millis);
    return true;
  };
  return (event: OrchestrationV2DomainEvent): "changed" | "reordered" | null => {
    // The projection stamps every non-thread event as the thread's activity. A thread not seen
    // since startup may be linked already, since history is not replayed.
    if (!event.type.startsWith("thread.")) {
      // A listed thread reads as running or waiting while a subagent of it, at any depth, does.
      const ancestor =
        (tracked.get(event.threadId) ?? null) === null ? listedAncestor(event.threadId) : null;
      if (ancestor === "unseen") return "reordered";
      if (ancestor !== null) return active(ancestor, event.occurredAt) ? "reordered" : null;
      if (!tracked.has(event.threadId)) return "reordered";
      return active(event.threadId, event.occurredAt) ? "reordered" : null;
    }
    if (event.type === "thread.pull-request-link-updated") {
      // The event carries the link alone, so the thread's other fields come from what was kept.
      const updated = event.payload;
      if (!tracked.has(event.threadId)) return "reordered";
      const before = tracked.get(event.threadId) ?? null;
      // A thread nothing lists keeps no links, so a visible update may revive a dismissed one.
      if (before === null) return updated.source === "stack-dismissed" ? null : "changed";
      const after = withLinkUpdate(before, updated);
      const view = linkedThreadsView(after);
      if (view === linkedThreadsView(before)) return null;
      tracked.set(event.threadId, view === null ? null : after);
      return "changed";
    }
    if (!("lineage" in event.payload)) return null;
    const thread = event.payload;
    const next = trackedThreadOf(thread);
    const view = linkedThreadsView(next);
    const known = tracked.has(event.threadId) || event.type === "thread.created";
    const previous = linkedThreadsView(tracked.get(event.threadId) ?? null);
    const ancestor = view === null ? listedAncestor(event.threadId) : null;
    if (event.type === "thread.deleted") tracked.delete(event.threadId);
    else tracked.set(event.threadId, view === null ? null : next);
    if (event.type !== "thread.deleted" && thread.lineage.relationshipToParent === "subagent") {
      if (thread.lineage.parentThreadId !== null) {
        subagentParent.set(event.threadId, thread.lineage.parentThreadId);
      }
    } else {
      subagentParent.delete(event.threadId);
    }
    if (view === null) activeAt.delete(event.threadId);
    if (!known || view !== previous) {
      if (view !== null) activeAt.set(event.threadId, DateTime.toEpochMillis(thread.updatedAt));
      return "changed";
    }
    if (ancestor === "unseen") return "reordered";
    return active(ancestor ?? event.threadId, thread.updatedAt) ? "reordered" : null;
  };
}
