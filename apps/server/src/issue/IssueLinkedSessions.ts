import type {
  IssueOperationError,
  OrchestrationV2RunStatus,
  ProjectId,
  ThreadIssueKey,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";

/** One thread linked to an issue, with the status of its latest run, as the read model holds it. */
export interface LinkedSessionRecord {
  readonly threadId: string;
  readonly projectId: ProjectId;
  readonly archivedAt: string | null;
  /** `null` when the thread has never run. */
  readonly latestRunStatus: OrchestrationV2RunStatus | null;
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
