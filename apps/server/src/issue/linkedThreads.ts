import {
  IssueLinkedThreadsResult,
  type IssueLinkedSessionPullRequest,
  type IssueLinkedSessionState,
  IssueOperationError,
  OrchestrationV2RunStatus,
  RunId,
  threadIssueKeysEqual,
  ThreadPullRequestLink,
  type ThreadIssueKey,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  deriveBlockedOnThreadWait,
  type ThreadWaitTurnItem,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeShellRunSql } from "../orchestration-v2/shellRunSql.ts";
import { visibleThreadPullRequests } from "../sourceControl/threadPullRequests.ts";
import { linkedSessionState, orderLinkedSessions, type SubagentWork } from "./startDevelopment.ts";

const decodeLinkedThreads = Schema.decodeUnknownEffect(IssueLinkedThreadsResult);
const decodePullRequests = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(ThreadPullRequestLink)),
);
const isRunStatus = Schema.is(OrchestrationV2RunStatus);

/** The part of a pull request link an issue view lists. */
export const linkedSessionPullRequestOf = (
  link: ThreadPullRequestLink,
): IssueLinkedSessionPullRequest => ({
  host: link.host,
  repository: link.repository,
  number: link.number,
  url: link.url,
  snapshot:
    link.snapshot === null ? null : { state: link.snapshot.state, title: link.snapshot.title },
});

/** A status the read model does not know reads as a failure, as the thread shell does. */
const runStatusOf = (status: string | null): OrchestrationV2RunStatus | null =>
  status === null ? null : isRunStatus(status) ? status : "failed";

/**
 * What the subagents of each thread do, at any depth, as the thread list reads it: a live run or a
 * native subagent marks every ancestor working; one asking the person (a request, secret or link
 * card, a wait only they end, an open plan) marks it waiting once nothing runs.
 */
const readSubagentWork = Effect.fn("readSubagentWork")(function* (
  threadIds: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { isIdleCompactionMessage, isSilentShellRun, presentedShellRunId } = makeShellRunSql(sql);
  // The expressions match the active shell index, so the relationship is read without parsing payloads.
  const subagents = yield* sql<{ id: string; parentId: string | null }>`
    SELECT t.thread_id AS id,
      CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.lineage.parentThreadId') END AS "parentId"
    FROM orchestration_v2_projection_threads AS t
    WHERE t.deleted_at IS NULL
      AND t.archived_at IS NULL
      AND CASE WHEN json_valid(t.payload_json) THEN json_extract(t.payload_json, '$.lineage.relationshipToParent') END = 'subagent'
    ORDER BY t.updated_at
  `.pipe(NodeSqliteClient.readOnly);
  const childrenOf = new Map<string, Array<string>>();
  for (const { id, parentId } of subagents) {
    if (parentId !== null) childrenOf.set(parentId, [...(childrenOf.get(parentId) ?? []), id]);
  }
  const descendantsOf = (threadId: string) => {
    const seen = new Set<string>([threadId]);
    const queue = [threadId];
    for (const next of queue) {
      for (const child of childrenOf.get(next) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        queue.push(child);
      }
    }
    seen.delete(threadId);
    return [...seen];
  };
  const descendants = new Map(threadIds.map((id) => [id, descendantsOf(id)] as const));
  const read = [...new Set([...threadIds, ...[...descendants.values()].flat()])];
  // Mirrors deriveRunningSubagentCount: an open subagent item or a provider thread's pending
  // subagent task, unless the run was rolled back.
  const rows = yield* sql<{
    id: string;
    latestRunStatus: string | null;
    presentedRunId: string | null;
    asking: number;
    waitsOnPerson: number;
    nativeSubagent: number;
  }>`
    SELECT t.thread_id AS id,
      presented.status AS "latestRunStatus",
      presented.run_id AS "presentedRunId",
      -- What the thread shell shows as a pending request while the run lives: a runtime request
      -- a person answers (not auth_refresh), a secret card, or a link card the person has not moved past.
      (
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests AS request
          WHERE request.thread_id = t.thread_id AND request.status = 'pending'
            AND request.kind <> 'auth_refresh'
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS card
          WHERE card.thread_id = t.thread_id AND card.status = 'waiting'
            AND card.node_id IS NOT NULL
            AND CASE card.type
              WHEN 'secret_request' THEN card.run_id IN (
                SELECT live.run_id FROM orchestration_v2_projection_runs AS live
                WHERE live.thread_id = t.thread_id
                  AND live.status IN ('preparing', 'starting', 'running', 'waiting')
                  AND NOT ${isSilentShellRun("live")}
              )
              WHEN 'link_request' THEN NOT EXISTS (
                -- linkCardStillAsks: a later completed run or a message from the person moves past it.
                SELECT 1 FROM orchestration_v2_projection_runs AS later
                WHERE later.thread_id = t.thread_id AND later.status = 'completed'
                  AND later.requested_at > COALESCE(json_extract(card.payload_json, '$.startedAt'), card.updated_at)
                  AND NOT ${isSilentShellRun("later")}
              ) AND NOT EXISTS (
                SELECT 1 FROM orchestration_v2_projection_messages AS message
                WHERE message.thread_id = t.thread_id AND message.role = 'user'
                  AND json_extract(message.payload_json, '$.createdBy') = 'user'
                  AND json_extract(message.payload_json, '$.scheduledTaskId') IS NULL
                  AND NOT ${isIdleCompactionMessage("message")}
                  AND message.updated_at > COALESCE(json_extract(card.payload_json, '$.startedAt'), card.updated_at)
              )
              ELSE 0
            END
        )
      ) AS asking,
      -- What outlives the run: a wait only the person can end, or an open plan proposal.
      (
        (
          presented.status IN ('cancelled', 'completed', 'failed', 'interrupted', 'waiting')
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs AS active
            WHERE active.thread_id = t.thread_id
              AND active.status IN ('preparing', 'starting', 'running')
              AND NOT ${isSilentShellRun("active")}
          )
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_provider_threads AS provider,
              json_each(provider.payload_json, '$.pendingBackgroundTasks') AS task
            WHERE provider.thread_id = t.thread_id
              AND (t.active_provider_thread_id IS NULL
                OR provider.provider_thread_id = t.active_provider_thread_id)
              AND json_extract(task.value, '$.needsUserAction') = 1
              AND length(coalesce(json_extract(task.value, '$.taskId'), '')) > 0
          )
        ) OR (
          t.interaction_mode = 'plan'
          AND EXISTS (
            SELECT 1 FROM orchestration_v2_projection_plans AS proposal
            WHERE proposal.thread_id = t.thread_id
              AND proposal.kind = 'proposed_plan' AND proposal.status = 'active'
          )
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs AS live
            WHERE live.thread_id = t.thread_id
              AND live.status IN ('preparing', 'starting', 'running', 'waiting')
              AND NOT ${isSilentShellRun("live")}
          )
        )
      ) AS "waitsOnPerson",
      (presented.status IS NOT 'rolled_back' AND (
        EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items AS item
          LEFT JOIN orchestration_v2_projection_runs AS item_run ON item_run.run_id = item.run_id
          WHERE item.thread_id = t.thread_id AND item.type = 'subagent'
            AND item.status NOT IN ('completed', 'interrupted', 'failed', 'cancelled')
            AND (item.run_id IS NULL OR item_run.status <> 'rolled_back')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_provider_threads AS provider,
            json_each(provider.payload_json, '$.pendingBackgroundTasks') AS task
          WHERE provider.thread_id = t.thread_id
            AND (t.active_provider_thread_id IS NULL
              OR provider.provider_thread_id = t.active_provider_thread_id)
            AND json_extract(task.value, '$.kind') = 'subagent'
            AND length(coalesce(json_extract(task.value, '$.taskId'), '')) > 0
        )
      )) AS "nativeSubagent"
    FROM orchestration_v2_projection_threads AS t
    LEFT JOIN orchestration_v2_projection_runs AS presented
      ON presented.run_id = ${presentedShellRunId(sql.literal("t.thread_id"))}
    WHERE ${sql.in("t.thread_id", read)}
  `.pipe(NodeSqliteClient.readOnly);
  const byId = new Map(rows.map((row) => [row.id, row] as const));
  // The open work of each running run, as the shell reads it to tell a run blocked on another thread.
  const runningRunIds = rows.flatMap((row) =>
    row.latestRunStatus === "running" && row.presentedRunId !== null ? [row.presentedRunId] : [],
  );
  const openItems = yield* sql<{
    runId: string;
    type: ThreadWaitTurnItem["type"];
    status: ThreadWaitTurnItem["status"];
    origin: string | null;
    toolName: string | null;
    mode: string | null;
  }>`
    SELECT item.run_id AS "runId", item.type, item.status,
      json_extract(item.payload_json, '$.origin') AS origin,
      CASE WHEN item.type = 'dynamic_tool' THEN json_extract(item.payload_json, '$.toolName') END AS "toolName",
      CASE WHEN item.type = 'dynamic_tool' THEN json_extract(item.payload_json, '$.input.mode') END AS mode
    FROM orchestration_v2_projection_turn_items AS item
    WHERE ${sql.in("item.run_id", runningRunIds)}
      AND item.status IN ('running', 'waiting')
      AND item.type IN ('command_execution', 'dynamic_tool', 'subagent', 'file_change',
        'file_search', 'web_search', 'compaction')
  `.pipe(NodeSqliteClient.readOnly);
  const blockedOnThreadWait = (row: { readonly presentedRunId: string | null }): boolean =>
    row.presentedRunId !== null &&
    deriveBlockedOnThreadWait({
      activeRun: { id: RunId.make(row.presentedRunId), status: "running" },
      turnItems: openItems
        .filter((item) => item.runId === row.presentedRunId)
        .map((item) => ({
          runId: RunId.make(item.runId),
          type: item.type,
          status: item.status,
          ...(item.origin === null ? {} : { origin: item.origin }),
          ...(item.toolName === null ? {} : { toolName: item.toolName }),
          input: { mode: item.mode },
        })),
    });
  /** The linked thread itself: only its native subagents count, its own run is its own state. */
  const nativeWorkOf = (threadId: string): SubagentWork =>
    byId.get(threadId)?.nativeSubagent === 1 ? "running" : "none";
  /** A subagent below the linked thread: its native subagents, its own run, and what it asks. */
  const descendantWorkOf = (threadId: string): SubagentWork => {
    const row = byId.get(threadId);
    if (row === undefined) return "none";
    if (nativeWorkOf(threadId) === "running") return "running";
    const own = linkedSessionState({
      latestRunStatus: runStatusOf(row.latestRunStatus),
      subagentWork: "none",
    });
    if (own === "waiting" || (own === "running" && row.asking === 1) || row.waitsOnPerson === 1) {
      return "waiting";
    }
    // A run blocked waiting on another thread does no work of its own, but it still asks above;
    // the threads below it count.
    if (blockedOnThreadWait(row)) return "none";
    return own === "running" ? "running" : "none";
  };
  return new Map(
    threadIds.map((threadId) => {
      const works = [
        nativeWorkOf(threadId),
        ...(descendants.get(threadId) ?? []).map(descendantWorkOf),
      ];
      const work: SubagentWork = works.includes("running")
        ? "running"
        : works.includes("waiting")
          ? "waiting"
          : "none";
      return [threadId, work] as const;
    }),
  );
});

/**
 * The threads each issue is linked to, in one read, aligned with `keys`. Each carries the run the
 * thread's shell presents and the pull requests an issue view lists. Unlike the shell, a queued run
 * behind a usage-limit failure reads as running here, which is what starting development should
 * reuse.
 */
export const readLinkedIssueThreadsByKey = Effect.fn("readLinkedIssueThreadsByKey")(function* (
  keys: ReadonlyArray<ThreadIssueKey>,
) {
  if (keys.length === 0) return [];
  const wanted = [...new Set(keys.map((key) => key.key.trim().toLowerCase()))];
  const sql = yield* SqlClient.SqlClient;
  const { presentedShellRunId } = makeShellRunSql(sql);
  // The CASE stops SQLite hoisting the side-chat check out of the link loop,
  // where it would re-parse every thread's payload, not just matching ones.
  const rows = yield* sql<{
    id: string;
    projectId: string;
    title: string;
    archivedAt: string | null;
    settled: number;
    tracker: ThreadIssueKey["tracker"];
    host: string;
    scope: string;
    key: string;
    updatedAt: string;
    latestRunStatus: string | null;
    pullRequestsJson: string | null;
  }>`
      SELECT t.thread_id AS id, t.project_id AS "projectId", t.title,
        t.archived_at AS "archivedAt",
        (json_extract(t.payload_json, '$.settledAt') IS NOT NULL
          OR json_extract(t.payload_json, '$.settledOverride') IS 'settled') AS settled,
        json_extract(link.value, '$.tracker') AS tracker,
        json_extract(link.value, '$.host') AS host,
        json_extract(link.value, '$.scope') AS scope,
        json_extract(link.value, '$.key') AS key,
        t.updated_at AS "updatedAt",
        (
          SELECT presented.status FROM orchestration_v2_projection_runs AS presented
          WHERE presented.run_id = ${presentedShellRunId(sql.literal("t.thread_id"))}
        ) AS "latestRunStatus",
        json_extract(t.payload_json, '$.pullRequests') AS "pullRequestsJson"
      FROM orchestration_v2_projection_threads AS t
      JOIN json_each(t.payload_json, '$.issues') AS link
      WHERE t.deleted_at IS NULL
        AND (CASE WHEN json_valid(t.payload_json)
             THEN json_type(t.payload_json, '$.issues[0]')
             END) IS NOT NULL
        AND CASE WHEN lower(json_extract(link.value, '$.key')) IN ${sql.in(wanted)}
          THEN json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          ELSE 0
        END
      ORDER BY "updatedAt" DESC, id ASC
    `.pipe(NodeSqliteClient.readOnly);
  const rowsByKey = new Map<string, Array<(typeof rows)[number]>>();
  for (const row of rows) {
    const bucket = row.key.toLowerCase();
    const bucketed = rowsByKey.get(bucket);
    if (bucketed === undefined) rowsByKey.set(bucket, [row]);
    else bucketed.push(row);
  }
  // A thread can hold the same issue under two letter cases from before keys were canonical.
  const linkedRows = keys.map((key) => [
    ...new Map(
      (rowsByKey.get(key.key.trim().toLowerCase()) ?? [])
        .filter((row) => threadIssueKeysEqual(row, key))
        .map((row) => [row.id, row] as const),
    ).values(),
  ]);
  const threadRows = new Map(linkedRows.flat().map((row) => [row.id, row] as const));
  const subagentWork = yield* readSubagentWork([...threadRows.keys()]);
  const threads = new Map(
    yield* Effect.forEach(threadRows.values(), (row) =>
      Effect.gen(function* () {
        const pullRequests =
          row.pullRequestsJson === null ? [] : yield* decodePullRequests(row.pullRequestsJson);
        const thread = {
          id: row.id,
          projectId: row.projectId,
          title: row.title,
          archivedAt: row.archivedAt,
          settled: row.settled === 1,
          updatedAt: row.updatedAt,
          latestRunStatus: runStatusOf(row.latestRunStatus),
          subagentWork: subagentWork.get(row.id) ?? "none",
          pullRequests: visibleThreadPullRequests(pullRequests).map(linkedSessionPullRequestOf),
        };
        return [row.id, thread] as const;
      }),
    ),
  );
  return linkedRows.map((matching) =>
    matching.flatMap((row) => {
      const thread = threads.get(row.id);
      return thread === undefined ? [] : [thread];
    }),
  );
});

/** The threads one issue is linked to. Shared by the linked-threads read and `startDevelopment`. */
export const readLinkedIssueThreads = Effect.fn("readLinkedIssueThreads")(function* (
  key: ThreadIssueKey,
) {
  const [threads = []] = yield* readLinkedIssueThreadsByKey([key]);
  return threads;
});

/** The threads an issue is linked to, those with an active session first, then most recent. */
export const listLinkedIssueThreads = Effect.fn("listLinkedIssueThreads")(
  function* (key: ThreadIssueKey) {
    const linked = (yield* readLinkedIssueThreads(key)).map((thread) => ({
      ...thread,
      // Fails to compile if the domain state outgrows the wire's.
      state: linkedSessionState(thread) satisfies IssueLinkedSessionState,
    }));
    const byId = new Map(linked.map((thread) => [thread.id, thread]));
    const threads = orderLinkedSessions(
      linked.map((thread) => ({
        threadId: thread.id,
        state: thread.state,
        updatedAt: thread.updatedAt,
      })),
    ).flatMap(({ threadId }) => {
      const thread = byId.get(threadId);
      return thread === undefined
        ? []
        : [
            {
              id: thread.id,
              projectId: thread.projectId,
              title: thread.title,
              archivedAt: thread.archivedAt,
              settled: thread.settled,
              state: thread.state,
              pullRequests: thread.pullRequests,
            },
          ];
    });
    return yield* decodeLinkedThreads({ threads });
  },
  Effect.mapError(
    (cause) =>
      new IssueOperationError({
        operation: "linkedThreads",
        detail: "Could not load linked threads.",
        cause,
      }),
  ),
);
