import {
  IssueOperationError,
  ProjectId,
  type OrchestrationV2RunStatus,
  type ThreadIssueKey,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { readLinkedIssueThreads } from "./linkedThreads.ts";
import type { SubagentWork } from "./startDevelopment.ts";

/** One thread linked to an issue, with the status of its latest run, as the read model holds it. */
export interface LinkedSessionRecord {
  readonly threadId: string;
  readonly projectId: ProjectId;
  readonly archivedAt: string | null;
  /** `null` when the thread has never run. */
  readonly latestRunStatus: OrchestrationV2RunStatus | null;
  /** What the thread's subagents are doing, at any depth. */
  readonly subagentWork: SubagentWork;
  readonly updatedAt: string;
}

/** The threads an issue is linked to, archived ones included, each with its latest run's status. */
export class IssueLinkedSessions extends Context.Service<
  IssueLinkedSessions,
  {
    readonly list: (
      key: ThreadIssueKey,
    ) => Effect.Effect<ReadonlyArray<LinkedSessionRecord>, IssueOperationError>;
  }
>()("ahrena-code/issue/IssueLinkedSessions") {}

export const layerSql = Layer.effect(
  IssueLinkedSessions,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const list: IssueLinkedSessions["Service"]["list"] = Effect.fn("IssueLinkedSessions.list")(
      function* (key) {
        const threads = yield* readLinkedIssueThreads(key);
        return threads.map(
          ({
            id,
            projectId,
            archivedAt,
            latestRunStatus,
            subagentWork,
            updatedAt,
          }): LinkedSessionRecord => ({
            threadId: id,
            projectId: ProjectId.make(projectId),
            archivedAt,
            latestRunStatus,
            subagentWork,
            updatedAt,
          }),
        );
      },
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(
        (cause) =>
          new IssueOperationError({
            operation: "linkedSessions",
            detail: "Could not load linked sessions.",
            cause,
          }),
      ),
    );
    return IssueLinkedSessions.of({ list });
  }),
);
