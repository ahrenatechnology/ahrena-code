import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "@t3tools/contracts";
import type {
  IssueActor,
  IssueComment,
  IssueEvent,
  IssueLabel,
  IssueLinkedPullRequest,
  IssueState,
  IssueTemplate,
  IssueViewerPermissions,
  PullRequestState,
} from "@t3tools/contracts";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import type {
  TrackerIssuePullRequests,
  TrackerIssueSummary,
  TrackerPendingPullRequest,
} from "@t3tools/source-control-core/server/IssueTracker";

import type * as Issues from "./issues.graphql.ts";
import {
  pullRequestChecksFromContexts,
  toReactions,
  type GitHubCheckContext,
} from "./gitHubPullRequestJson.ts";

type DetailIssue = NonNullable<NonNullable<Issues.IssueDetail.Result["repository"]>["issue"]>;
type Actor = {
  readonly login: string;
  readonly name?: string | null;
  readonly avatarUrl: string | null;
};
type Label = NonNullable<
  NonNullable<NonNullable<Issues.IssueSearchSearchNodesIssue["labels"]>["nodes"]>[number]
>;
type TimelineItem = NonNullable<NonNullable<DetailIssue["timelineItems"]["nodes"]>[number]>;
type Comments = Omit<DetailIssue["comments"], "totalCount">;
type Reference = NonNullable<
  NonNullable<NonNullable<DetailIssue["closedByPullRequestsReferences"]>["nodes"]>[number]
>;

function trimmed(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text.length > 0 ? text : null;
}

function toActor(raw: Actor | null | undefined): IssueActor | null {
  const login = trimmed(raw?.login);
  return login === null
    ? null
    : {
        login,
        name: trimmed(raw != null && "name" in raw ? raw.name : null),
        avatarUrl: trimmed(raw?.avatarUrl),
      };
}

function toActors(raw: ReadonlyArray<Actor | null> | null | undefined): ReadonlyArray<IssueActor> {
  return (raw ?? []).flatMap((entry) => toActor(entry) ?? []);
}

function toLabels(raw: ReadonlyArray<Label | null> | null | undefined): ReadonlyArray<IssueLabel> {
  return (raw ?? []).flatMap((label) => {
    const name = trimmed(label?.name);
    return name === null ? [] : [{ name, color: trimmed(label?.color) }];
  });
}

const OPEN: IssueState = { category: "open", name: "Open" };
const COMPLETED: IssueState = {
  category: "closed",
  name: "Completed",
  closeReason: "completed",
};
const NOT_PLANNED: IssueState = {
  category: "closed",
  name: "Not planned",
  closeReason: "not-planned",
};

const DUPLICATE: IssueState = { category: "closed", name: "Duplicate", closeReason: "duplicate" };

/**
 * What an issue can be moved to in a repository without issue statuses: open, or closed for one
 * of the reasons GitHub records.
 */
export const ISSUE_STATES: ReadonlyArray<IssueState> = [OPEN, COMPLETED, NOT_PLANNED, DUPLICATE];

/** A status's category decides whether it opens or closes the issue, and why it closed. */
export function toPlanningState(status: Issues.PlanningStatusFields): IssueState {
  if (status.category.state !== "CLOSED") return { category: "open", name: status.name };
  const reason = status.category.stateReason;
  return {
    category: "closed",
    name: status.name,
    ...(reason == null || reason === "REOPENED"
      ? {}
      : { closeReason: reason.toLowerCase().replace("_", "-") }),
  };
}

/** The repository's issue statuses in display order, or none where it has none. */
export function planningStatusesOf(
  connection:
    | { readonly nodes: ReadonlyArray<Issues.PlanningStatusFields | null> | null }
    | null
    | undefined,
): ReadonlyArray<Issues.PlanningStatusFields> {
  return (connection?.nodes ?? []).flatMap((node) => (node === null ? [] : [node]));
}

/** GitHub uses uppercase close reasons; an open issue has `""` or `REOPENED`. */
function toIssueState(
  state: string | null | undefined,
  stateReason: string | null | undefined,
  status: Issues.PlanningStatusFields | null | undefined,
): IssueState {
  if (status != null) return toPlanningState(status);
  if (state?.trim().toUpperCase() !== "CLOSED") return OPEN;
  const reason = stateReason?.trim().toUpperCase();
  if (reason === "COMPLETED") return COMPLETED;
  if (reason === "NOT_PLANNED") return NOT_PLANNED;
  return reason === "DUPLICATE" ? DUPLICATE : { category: "closed", name: "Closed" };
}

type IssueStatusRead = NonNullable<Issues.IssueStatuses.Result["repository"]>;

function toSummary(
  raw: Omit<Issues.IssueSearchSearchNodesIssue, "__typename"> & {
    readonly status?: Issues.PlanningStatusFields | null;
    readonly issueType?: { readonly name: string } | null;
  },
): TrackerIssueSummary {
  return {
    key: String(raw.number),
    displayKey: `#${raw.number}`,
    title: raw.title,
    url: raw.url,
    author: toActor(raw.author),
    state: toIssueState(raw.state, raw.stateReason, raw.status),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    closedAt: trimmed(raw.closedAt),
    assignees: toActors(raw.assignees?.nodes),
    labels: toLabels(raw.labels?.nodes),
    issueType: trimmed(raw.issueType?.name),
    commentCount: Math.max(0, raw.comments?.totalCount ?? 0),
  };
}

function toPullRequestState(value: string | null | undefined): PullRequestState {
  switch (value?.trim().toUpperCase()) {
    case "MERGED":
      return "merged";
    case "CLOSED":
      return "closed";
    default:
      return "open";
  }
}

function toLinkedPullRequest(
  raw: Reference | null | undefined,
  closesIssue: boolean,
): IssueLinkedPullRequest | null {
  if (raw == null) return null;
  const { title, url, number } = raw;
  const repository = raw.repository.nameWithOwner;
  return {
    repository,
    number,
    title,
    url,
    state: toPullRequestState(raw.state),
    isDraft: raw.isDraft ?? false,
    closesIssue,
  };
}

/** The change GitHub recorded, or null for a kind this page has no vocabulary for. */
function toEventFields(
  raw: TimelineItem,
): Pick<IssueEvent, "kind" | "detail" | "reference"> | null {
  switch (raw.__typename) {
    case "ClosedEvent":
      return { kind: "closed", detail: null };
    case "ReopenedEvent":
      return { kind: "reopened", detail: null };
    case "LabeledEvent":
      return { kind: "labeled", detail: trimmed(raw.label?.name) };
    case "UnlabeledEvent":
      return { kind: "unlabeled", detail: trimmed(raw.label?.name) };
    case "AssignedEvent":
      return {
        kind: "assigned",
        detail: trimmed(
          raw.assignee != null && "login" in raw.assignee ? raw.assignee.login : null,
        ),
      };
    case "UnassignedEvent":
      return {
        kind: "unassigned",
        detail: trimmed(
          raw.assignee != null && "login" in raw.assignee ? raw.assignee.login : null,
        ),
      };
    case "RenamedTitleEvent":
      return { kind: "renamed", detail: trimmed(raw.currentTitle) };
    case "CrossReferencedEvent": {
      const source =
        raw.source.__typename === "PullRequest" || raw.source.__typename === "Issue"
          ? raw.source
          : null;
      const repository = trimmed(source?.repository.nameWithOwner);
      const url = trimmed(source?.url);
      if (source === null || repository === null || source.number <= 0) {
        return { kind: "referenced", detail: null };
      }
      return {
        kind: "referenced",
        detail: `${repository}#${source.number}`,
        ...(url === null
          ? {}
          : {
              reference: {
                repository,
                number: source.number,
                kind: source.__typename === "PullRequest" ? "pull-request" : "issue",
                url,
              },
            }),
      };
    }
    default:
      return null;
  }
}

function toComments(
  raw: Comments | null | undefined,
  viewer: string | null,
): ReadonlyArray<IssueComment> {
  return (raw?.nodes ?? []).flatMap((comment) => {
    const id = trimmed(comment?.id);
    if (comment == null || id === null) return [];
    return [
      {
        id,
        author: toActor(comment.author),
        body: comment.body ?? "",
        createdAt: comment.createdAt,
        url: trimmed(comment.url),
        reactions: toReactions(comment.reactionGroups, viewer),
      },
    ];
  });
}

function previousCursorOf(
  pageInfo: { readonly hasPreviousPage: boolean; readonly startCursor: string | null } | undefined,
) {
  return pageInfo?.hasPreviousPage === true ? pageInfo.startCursor : null;
}

function toViewerPermissions(raw: {
  readonly viewerPermission?: string | null | undefined;
  readonly issue: {
    readonly state: string;
    readonly viewerCanUpdate: boolean;
    readonly viewerCanClose: boolean;
    readonly viewerCanReopen: boolean;
    readonly viewerCanSetStatus?: boolean | undefined;
  } | null;
  readonly hasStatuses: boolean;
}): IssueViewerPermissions {
  const canUpdate = raw.issue?.viewerCanUpdate !== false;
  const canTriage = ["ADMIN", "MAINTAIN", "WRITE", "TRIAGE"].includes(
    raw.viewerPermission?.trim().toUpperCase() ?? "",
  );
  return {
    // Triage may close and reopen an issue it may not edit, so this is not `viewerCanUpdate`.
    setState:
      raw.issue === null ||
      (raw.hasStatuses && raw.issue.viewerCanSetStatus !== undefined
        ? raw.issue.viewerCanSetStatus
        : raw.issue.state === "CLOSED"
          ? raw.issue.viewerCanReopen
          : raw.issue.viewerCanClose),
    comment: true,
    edit: canUpdate,
    labels: canTriage,
    assignees: canTriage,
  };
}

interface GitHubIssueDetail extends TrackerIssueSummary {
  readonly body: string;
  readonly viewer: string | null;
  readonly viewerPermissions: IssueViewerPermissions;
  readonly states: ReadonlyArray<IssueState>;
  readonly reactions: ReturnType<typeof toReactions>;
  readonly comments: ReadonlyArray<IssueComment>;
  readonly commentsCursor: string | null;
  readonly events: ReadonlyArray<IssueEvent>;
  readonly linkedPullRequests: ReadonlyArray<IssueLinkedPullRequest>;
}

/** Null for a number that names no issue the viewer can see. */
export function toIssueDetail(
  { viewer: rawViewer, repository }: Issues.IssueDetail.Result | Issues.IssueDetailTyped.Result,
  statusRead: IssueStatusRead | null = null,
): GitHubIssueDetail | null {
  const raw = repository?.issue;
  if (raw == null) return null;
  const issue = {
    ...raw,
    status: statusRead?.issue?.status ?? null,
    viewerCanSetStatus: statusRead?.issue?.viewerCanSetStatus,
  };
  const viewer = trimmed(rawViewer?.login);
  const statuses = planningStatusesOf(statusRead?.planningStatuses);

  // Closing references lead; a cross-reference seen twice is filed under the stronger relation.
  const links = new Map<string, IssueLinkedPullRequest>();
  for (const node of issue.closedByPullRequestsReferences?.nodes ?? []) {
    const link = toLinkedPullRequest(node, true);
    if (link !== null) links.set(`${link.repository.toLowerCase()}#${link.number}`, link);
  }
  const events: IssueEvent[] = [];
  for (const entry of issue.timelineItems?.nodes ?? []) {
    if (entry === null) continue;
    const item = entry;
    if (item.__typename === "CrossReferencedEvent") {
      const link =
        item.source.__typename === "PullRequest" ? toLinkedPullRequest(item.source, false) : null;
      const linkKey = link === null ? null : `${link.repository.toLowerCase()}#${link.number}`;
      if (link !== null && linkKey !== null && !links.has(linkKey)) links.set(linkKey, link);
    }
    const fields = toEventFields(item);
    const id = trimmed("id" in item ? item.id : null);
    const createdAt = trimmed("createdAt" in item ? item.createdAt : null);
    if (fields === null || id === null || createdAt === null) continue;
    events.push({ id, ...fields, actor: toActor("actor" in item ? item.actor : null), createdAt });
  }
  return {
    ...toSummary(issue),
    body: issue.body ?? "",
    viewer,
    viewerPermissions: toViewerPermissions({
      viewerPermission: repository?.viewerPermission,
      issue,
      hasStatuses: statuses.length > 0,
    }),
    states: statuses.length > 0 ? statuses.map(toPlanningState) : ISSUE_STATES,
    reactions: toReactions(issue.reactionGroups, viewer),
    comments: toComments(issue.comments, viewer),
    commentsCursor: previousCursorOf(issue.comments?.pageInfo),
    events,
    linkedPullRequests: [...links.values()],
  };
}

export function toIssueSearch({
  search,
}:
  | Issues.IssueSearch.Result
  | Issues.IssueSearchTyped.Result
  | Issues.IssueSearchWithStatus.Result) {
  return {
    items: (search.nodes ?? []).flatMap((node) =>
      node !== null && node.__typename === "Issue" ? [toSummary(node)] : [],
    ),
    nextCursor: search.pageInfo.hasNextPage ? search.pageInfo.endCursor : null,
  };
}

export function toIssueComments({ viewer, repository }: Issues.IssueComments.Result) {
  const comments = repository?.issue?.comments;
  return {
    comments: toComments(comments, viewer.login),
    nextCursor: previousCursorOf(comments?.pageInfo),
  };
}

export function toIssueCandidates(
  repository: NonNullable<Issues.IssueCandidates.Result["repository"]>,
) {
  const { labels, assignableUsers } = repository;
  return {
    labels: (labels?.nodes ?? []).flatMap((label) =>
      label === null
        ? []
        : [
            {
              name: label.name,
              color: label.color,
              description: label.description,
            },
          ],
    ),
    assignees: toActors(assignableUsers.nodes).map((actor) => ({ ...actor, id: actor.login })),
    truncated:
      labels?.pageInfo.hasNextPage === true || assignableUsers.pageInfo.hasNextPage === true,
  };
}

export function toIssueTemplates(
  repository: NonNullable<Issues.IssueTemplates.Result["repository"]>,
): ReadonlyArray<IssueTemplate> {
  return (repository.issueTemplates ?? []).flatMap((template) => {
    if (template === null || template.filename.trim() === "") return [];
    return [
      {
        key: template.filename,
        name: template.name,
        about: template.about ?? "",
        title: template.title ?? "",
        body: template.body ?? "",
        labels: (template.labels?.nodes ?? []).flatMap((node) => node?.name ?? []),
        assignees: (template.assignees.nodes ?? []).flatMap((node) => node?.login ?? []),
      },
    ];
  });
}

const decodeCreatedIssue = decodeJsonResult(
  Schema.Struct({ number: Schema.Int, html_url: TrimmedNonEmptyString }),
);

const decodeIssueMetadata = decodeJsonResult(
  Schema.Struct({
    labels: Schema.Array(Schema.Union([Schema.String, Schema.Struct({ name: Schema.String })])),
    assignees: Schema.Array(Schema.Struct({ login: Schema.String })),
  }),
);

/** The labels and assignees a REST issue answer reports, lower case for comparison. */
export function decodeIssueMetadataJson(raw: string) {
  return Result.map(decodeIssueMetadata(raw), (issue) => ({
    labels: issue.labels.map((label) =>
      (typeof label === "string" ? label : label.name).trim().toLowerCase(),
    ),
    assignees: issue.assignees.map((assignee) => assignee.login.trim().toLowerCase()),
  }));
}

export function decodeCreatedIssueJson(raw: string) {
  return Result.map(decodeCreatedIssue(raw), (issue) => ({
    number: issue.number,
    url: issue.html_url,
  }));
}

type PendingPullRequestNode = NonNullable<
  NonNullable<
    NonNullable<
      NonNullable<
        NonNullable<Issues.IssuePullRequests.Result["repository"]>["issue"]
      >["closedByPullRequestsReferences"]
    >["nodes"]
  >[number]
>;

const REVIEW_DECISIONS = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  REVIEW_REQUIRED: "review-required",
} as const;

type CheckRollup = NonNullable<
  NonNullable<PendingPullRequestNode["commits"]["nodes"]>[number]
>["commit"]["statusCheckRollup"];

function checkContextsOf(rollup: CheckRollup): ReadonlyArray<GitHubCheckContext> {
  return (rollup?.contexts.nodes ?? []).flatMap((check): ReadonlyArray<GitHubCheckContext> => {
    if (check === null) return [];
    if (check.__typename !== "CheckRun") return [check];
    const workflowRun = check.checkSuite.workflowRun;
    return [{ ...check, workflowName: workflowRun?.workflow.name ?? null, workflowRun }];
  });
}

/** These rules require workflows to pass without naming the checks they report. */
const UNNAMED_CHECK_RULES = new Set(["WORKFLOWS", "REQUIRED_WORKFLOW_STATUS_CHECKS"]);

/** The checks the base branch is known to require, and whether that is all of them. */
function requiredChecksOf(baseRef: PendingPullRequestNode["baseRef"]) {
  const names = new Set<string>();
  for (const context of baseRef?.refUpdateRule?.requiredStatusCheckContexts ?? []) {
    if (context !== null) names.add(context);
  }
  const classic = baseRef?.branchProtectionRule;
  if (classic?.requiresStatusChecks === true) {
    for (const context of classic.requiredStatusCheckContexts ?? []) {
      if (context !== null) names.add(context);
    }
  }
  let complete = baseRef?.rules != null && !baseRef.rules.pageInfo.hasNextPage;
  for (const rule of baseRef?.rules?.nodes ?? []) {
    if (rule === null || UNNAMED_CHECK_RULES.has(rule.type)) complete = false;
    const parameters = rule?.parameters;
    if (parameters?.__typename !== "RequiredStatusChecksParameters") continue;
    for (const { context } of parameters.requiredStatusChecks) names.add(context);
  }
  return { names, complete };
}

/** A required check nothing has reported yet is still to run; SKIPPED and NEUTRAL pass. */
function requiredStateOf(name: string, contexts: ReadonlyArray<GitHubCheckContext>) {
  const reported = contexts.filter((check) => (check.name ?? check.context) === name);
  if (reported.length === 0) return "pending";
  return pullRequestChecksFromContexts(reported).checksState ?? "passing";
}

/** What the required checks say; an optional one that fails or runs does not count. */
function checksOf(node: PendingPullRequestNode): TrackerPendingPullRequest["checks"] {
  const rollup = node.commits.nodes?.[0]?.commit.statusCheckRollup ?? null;
  const contexts = checkContextsOf(rollup);
  const required = requiredChecksOf(node.baseRef);
  const states = [...required.names].map((name) => requiredStateOf(name, contexts));
  if (states.includes("failing")) return "failing";
  const complete = required.complete && rollup?.contexts.pageInfo.hasNextPage !== true;
  if (rollup === null && (!complete || states.length === 0)) return null;
  if (complete) return states.includes("pending") ? "pending" : "passing";
  // With the required set or the reports cut short, no unseen failure is claimed to be required:
  // anything unfinished is `pending`, the rest `passing`.
  const unfinished =
    rollup?.state === "PENDING" ||
    rollup?.state === "EXPECTED" ||
    pullRequestChecksFromContexts(contexts).checks.some((check) => check.status === "pending");
  return unfinished ? "pending" : "passing";
}

/** The open linked pull requests of one issue, or null when GitHub did not report them. */
export function toIssuePullRequests(
  key: string,
  result: Issues.IssuePullRequests.Result,
): TrackerIssuePullRequests | null {
  const links = result.repository?.issue?.closedByPullRequestsReferences;
  if (links == null) return null;
  return {
    key,
    truncated: links.pageInfo.hasNextPage,
    pullRequests: (links.nodes ?? []).flatMap((node) =>
      node == null || node.state !== "OPEN"
        ? []
        : [
            {
              repository: node.repository.nameWithOwner,
              number: node.number,
              url: node.url,
              isDraft: node.isDraft,
              updatedAt: node.updatedAt,
              hasConflicts: node.mergeable === "CONFLICTING",
              reviewDecision:
                node.reviewDecision == null ? null : REVIEW_DECISIONS[node.reviewDecision],
              reviewRequested: (node.reviewRequests?.totalCount ?? 0) > 0,
              checks: checksOf(node),
            },
          ],
    ),
  };
}
