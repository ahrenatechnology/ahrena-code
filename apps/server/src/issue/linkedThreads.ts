import {
  IssueLinkedThreadsResult,
  type IssueLinkedSessionPullRequest,
  type IssueLinkedSessionState,
  IssueOperationError,
  OrchestrationV2RunStatus,
  threadIssueKeysEqual,
  ThreadPullRequestLink,
  type ThreadIssueKey,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeShellRunSql } from "../orchestration-v2/shellRunSql.ts";
import { visibleThreadPullRequests } from "../sourceControl/threadPullRequests.ts";
import { linkedSessionState, orderLinkedSessions } from "./startDevelopment.ts";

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
 * The threads an issue is linked to, with the run the thread's shell presents and the pull
 * requests an issue view lists. Shared by the linked-threads read and `startDevelopment`.
 * Unlike the shell, a queued run behind a usage-limit failure reads as running here, which is
 * what starting development should reuse.
 */
export const readLinkedIssueThreads = Effect.fn("readLinkedIssueThreads")(function* (
  key: ThreadIssueKey,
) {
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
        AND CASE WHEN json_extract(link.value, '$.key') = ${key.key.trim()}
          THEN json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          ELSE 0
        END
      ORDER BY "updatedAt" DESC, id ASC
    `.pipe(NodeSqliteClient.readOnly);
  return yield* Effect.forEach(
    rows.filter((row) => threadIssueKeysEqual(row, key)),
    (row) =>
      Effect.gen(function* () {
        const pullRequests =
          row.pullRequestsJson === null ? [] : yield* decodePullRequests(row.pullRequestsJson);
        return {
          id: row.id,
          projectId: row.projectId,
          title: row.title,
          archivedAt: row.archivedAt,
          settled: row.settled === 1,
          updatedAt: row.updatedAt,
          latestRunStatus: runStatusOf(row.latestRunStatus),
          pullRequests: visibleThreadPullRequests(pullRequests).map(linkedSessionPullRequestOf),
        };
      }),
  );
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
