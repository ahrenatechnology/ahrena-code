import * as Schema from "effect/Schema";

import { IsoDateTime, PositiveInt, RunId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { IssueOperationError, IssueRef, IssueUnavailableError } from "./issue.ts";

// Every string is bounded so a full page stays small on the wire.
export const AGENT_ACTION_PAGE_MAX = 50;
export const AGENT_ACTION_PAGE_DEFAULT = 25;
export const AGENT_ACTION_COMMENT_MAX_LENGTH = 8_000;
const AGENT_ACTION_REASON_MAX_LENGTH = 2_000;
export const AGENT_ACTION_LABEL_LIMIT = 100;

export const AgentActionId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z0-9-]+$/),
).pipe(Schema.brand("AgentActionId"));
export type AgentActionId = typeof AgentActionId.Type;

/** A framework agent's id. The pattern keeps it safe inside a tracker comment's marker. */
const AgentActionAgent = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z0-9][a-z0-9:-]*$/),
);

/** What the comment answers. One agent keeps one comment per issue and event. */
const AgentActionEvent = TrimmedNonEmptyString.check(Schema.isMaxLength(200));

const AgentActionReason = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_ACTION_REASON_MAX_LENGTH),
);

const CommentText = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(AGENT_ACTION_COMMENT_MAX_LENGTH),
);

const LabelNames = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(255))).check(
  Schema.isMaxLength(AGENT_ACTION_LABEL_LIMIT),
);

export const AgentActionMode = Schema.Literals(["visible", "shadow"]);
export type AgentActionMode = typeof AgentActionMode.Type;

export const AgentActionStatus = Schema.Literals([
  "applied",
  "proposed",
  "dismissed",
  "undone",
  "failed",
]);
export type AgentActionStatus = typeof AgentActionStatus.Type;

const actionFields = {
  id: AgentActionId,
  agent: AgentActionAgent,
  runId: RunId,
  threadId: ThreadId,
  mode: AgentActionMode,
  status: AgentActionStatus,
  issue: IssueRef,
  reason: AgentActionReason,
  createdAt: IsoDateTime,
  /** The action this one undoes; null for every other action. */
  undoes: Schema.NullOr(AgentActionId),
};

export const AgentAction = Schema.Union([
  Schema.Struct({
    ...actionFields,
    kind: Schema.Literal("labels"),
    before: LabelNames,
    after: LabelNames,
  }),
  Schema.Struct({
    ...actionFields,
    kind: Schema.Literal("comment"),
    event: AgentActionEvent,
    before: Schema.NullOr(CommentText),
    after: CommentText,
  }),
]);
export type AgentAction = typeof AgentAction.Type;

export const AgentActionRecordInput = Schema.Struct({
  agent: AgentActionAgent,
  runId: RunId,
  threadId: ThreadId,
  mode: AgentActionMode,
  issue: IssueRef,
  reason: AgentActionReason,
  change: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("labels"), add: LabelNames, remove: LabelNames }),
    Schema.Struct({ kind: Schema.Literal("comment"), event: AgentActionEvent, body: CommentText }),
  ]),
});
export type AgentActionRecordInput = typeof AgentActionRecordInput.Type;

export const AgentActionListInput = Schema.Struct({
  /** `nextCursor` of the page before; absent reads the newest. */
  cursor: Schema.optional(PositiveInt),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_ACTION_PAGE_MAX))),
});
export type AgentActionListInput = typeof AgentActionListInput.Type;

export const AgentActionListResult = Schema.Struct({
  /** Newest first. */
  actions: Schema.Array(AgentAction),
  nextCursor: Schema.NullOr(PositiveInt),
});
export type AgentActionListResult = typeof AgentActionListResult.Type;

export const AgentActionTargetInput = Schema.Struct({ id: AgentActionId });
export type AgentActionTargetInput = typeof AgentActionTargetInput.Type;

export class AgentActionError extends Schema.TaggedError<AgentActionError>()("AgentActionError", {
  reason: Schema.Literals(["not-found", "invalid-transition", "refused", "storage"]),
  detail: TrimmedNonEmptyString,
  actionId: Schema.optional(AgentActionId),
  status: Schema.optional(AgentActionStatus),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export const AgentActionFailure = Schema.Union([
  AgentActionError,
  IssueOperationError,
  IssueUnavailableError,
]);
export type AgentActionFailure = typeof AgentActionFailure.Type;
