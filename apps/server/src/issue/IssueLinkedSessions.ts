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

import { readLinkedIssueThreads, readLinkedIssueThreadsByKey } from "./linkedThreads.ts";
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
    /** `list` for many issues in one read, one answer per key in the order given. */
    readonly listMany: (
      keys: ReadonlyArray<ThreadIssueKey>,
    ) => Effect.Effect<ReadonlyArray<ReadonlyArray<LinkedSessionRecord>>, IssueOperationError>;
  }
>()("ahrena-code/issue/IssueLinkedSessions") {}

const recordOf = ({
  id,
  projectId,
  archivedAt,
  latestRunStatus,
  subagentWork,
  updatedAt,
}: Effect.Success<ReturnType<typeof readLinkedIssueThreads>>[number]): LinkedSessionRecord => ({
  threadId: id,
  projectId: ProjectId.make(projectId),
  archivedAt,
  latestRunStatus,
  subagentWork,
  updatedAt,
});

const loadFailure = (cause: unknown) =>
  new IssueOperationError({
    operation: "linkedSessions",
    detail: "Could not load linked sessions.",
    cause,
  });

export const layerSql = Layer.effect(
  IssueLinkedSessions,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const list: IssueLinkedSessions["Service"]["list"] = Effect.fn("IssueLinkedSessions.list")(
      function* (key) {
        return (yield* readLinkedIssueThreads(key)).map(recordOf);
      },
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(loadFailure),
    );
    const listMany: IssueLinkedSessions["Service"]["listMany"] = Effect.fn(
      "IssueLinkedSessions.listMany",
    )(
      function* (keys) {
        return (yield* readLinkedIssueThreadsByKey(keys)).map((threads) => threads.map(recordOf));
      },
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(loadFailure),
    );
    return IssueLinkedSessions.of({ list, listMany });
  }),
);
