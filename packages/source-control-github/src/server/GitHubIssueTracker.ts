import * as Effect from "effect/Effect";
import * as RequestResolver from "effect/RequestResolver";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { GraphQLClient, GraphQLClientError, GraphQLGroup, GraphQLResolver } from "effect/graphql";
import {
  ISSUE_SUMMARY_BATCH_LIMIT,
  IssueTrackerKind,
  type IssueCapabilities,
  type IssueActor,
  type IssueInvolvement,
  type IssueLabel,
  type IssueListSort,
} from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueInvolvementFilter,
  type IssueTrackerApi,
} from "@t3tools/source-control-core/server/IssueTracker";

import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";

import * as GitHubRest from "./GitHubRest.ts";
import { readIssueTemplates } from "./gitHubIssueTemplates.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import { IssuePullRequests, IssuesGraphQLGroup } from "./issues.graphql.ts";
import type * as Issues from "./issues.graphql.ts";
import { AddReaction, RemoveReaction, UpdateIssueComment } from "./pullRequestMutations.graphql.ts";
import { gitHubReactionContent } from "./gitHubPullRequestJson.ts";
import {
  ISSUE_STATES,
  planningStatusesOf,
  toPlanningState,
  decodeCreatedIssueJson,
  decodeIssueMetadataJson,
  toIssueCandidates,
  toIssueComments,
  toIssueDetail,
  toIssuePullRequests,
  toIssueSearch,
} from "./gitHubIssueJson.ts";

const KIND = IssueTrackerKind.make("github");

const CAPABILITIES: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  editComments: true,
  labels: true,
  assignees: true,
  reactions: true,
  templates: true,
  linkedPullRequests: true,
  events: true,
  search: true,
  issueTypes: true,
};

/** Issue statuses are a github.com preview; Enterprise Server rejects a query that names them. */
const asksStatuses = (host: string) => host.toLowerCase() === "github.com";

/** Enterprise Server is asked for no issue types, as it is asked for no statuses. */
const capabilitiesOn = (host: string): IssueCapabilities => ({
  ...CAPABILITIES,
  issueTypes: asksStatuses(host),
});

/** `type:issue` and `type:pr` are search's older kind qualifier and match every issue. */
const KIND_QUALIFIERS: ReadonlySet<string> = new Set(["issue", "pr"]);

const isResponseError = Schema.is(GitHubRequestPolicy.GitHubApiResponseError);

/** GitHub refused the status fields themselves, as it may for an account the preview skips. */
const statusesRefused = (error: IssueTrackerError) =>
  isResponseError(error.cause) &&
  (error.cause.githubErrors ?? []).some((message) =>
    /planningStatus|viewerCanSetStatus|\bstatus\b/i.test(message),
  );

const decodePullRequestsRead = Schema.decodeUnknownEffect(IssuePullRequests.result);

/** The path is relative to the issue's own slice of the batched read. */
const isRefusedProtectionRule = ({ path, type }: GraphQLClientError.GraphQLError) =>
  type === "FORBIDDEN" &&
  path?.length === 7 &&
  path[0] === "repository" &&
  path[1] === "issue" &&
  path[2] === "closedByPullRequestsReferences" &&
  path[3] === "nodes" &&
  typeof path[4] === "number" &&
  path[5] === "baseRef" &&
  path[6] === "branchProtectionRule";

const isRefusedProtectionRulesOnly = <E>(
  error: E,
): error is E &
  GraphQLClientError.GraphQLClientError & { readonly reason: GraphQLClientError.ResponseError } =>
  GraphQLClientError.isGraphQLClientError(error) &&
  error.reason._tag === "ResponseError" &&
  error.reason.status === 200 &&
  error.reason.errors.every(isRefusedProtectionRule);

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;

/** Quoted, so no character in it can start a qualifier of its own. */
function quotedTerm(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function searchTerms(query: string): ReadonlyArray<string> {
  return query
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map(quotedTerm);
}

const INVOLVEMENT_QUALIFIER: Record<Exclude<IssueInvolvement, "all">, string> = {
  assigned: "assignee",
  authored: "author",
  mentioned: "mentions",
};

function searchQuery(
  input: IssueInvolvementFilter & {
    readonly scope: string;
    readonly state: "all" | "open" | "closed";
    readonly query?: string | undefined;
    readonly labels?: ReadonlyArray<string> | undefined;
    readonly assignee?: string | undefined;
    readonly issueTypes?: ReadonlyArray<string> | undefined;
    readonly sort: IssueListSort;
  },
): string {
  return [
    "is:issue",
    `repo:${input.scope.trim()}`,
    ...(input.state === "all" ? [] : [`is:${input.state}`]),
    ...(input.involvement === "all"
      ? []
      : [`${INVOLVEMENT_QUALIFIER[input.involvement]}:${input.viewer}`]),
    ...(input.labels ?? []).map((label) => `label:${quotedTerm(label)}`),
    ...(input.assignee === undefined ? [] : [`assignee:${quotedTerm(input.assignee)}`]),
    // Repeated `type:` qualifiers and one comma list both mean any of them.
    ...(input.issueTypes?.length ? [`type:${input.issueTypes.map(quotedTerm).join(",")}`] : []),
    `sort:${input.sort}-desc`,
    ...searchTerms(input.query ?? ""),
  ].join(" ");
}

function reasonFor(
  error: GitHubRequestPolicy.GitHubApiError | GraphQLClientError.GraphQLClientError,
): IssueTrackerError["reason"] {
  switch (error._tag) {
    case "GitHubCliMissingError":
      return "missing-tool";
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubApiAuthenticationError":
      return "unauthenticated";
    case "GitHubApiRateLimitError":
    case "SourceControlRateLimitPausedError":
      return "rate-limited";
    case "GitHubApiNotFoundError":
      return "not-found";
    default:
      return "failed";
  }
}

const FAILURE_DETAIL: Record<IssueTrackerError["reason"], string> = {
  "missing-tool": "GitHub CLI is not installed.",
  unauthenticated: "GitHub authentication is unavailable. Sign in and retry.",
  "rate-limited": "GitHub API rate limit exceeded.",
  "not-found": "GitHub could not find the requested issue.",
  failed: "The GitHub issue request failed.",
};

const group = GraphQLGroup.merge(
  IssuesGraphQLGroup,
  GraphQLGroup.make(AddReaction, RemoveReaction, UpdateIssueComment),
).middleware(GitHubGraphQlClient.GitHubGraphQlAuth);

export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const client = yield* GraphQLClient.make(group).pipe(Effect.provide(GitHubGraphQlClient.layer));

  const pullRequestsResolver = GraphQLResolver.aliased(client.IssuePullRequests, {
    batchKey: GitHubGraphQlClient.batchKey,
  }).pipe(RequestResolver.batchN(ISSUE_SUMMARY_BATCH_LIMIT));

  const fail =
    (operation: string) =>
    (error: GitHubRequestPolicy.GitHubApiError | GraphQLClientError.GraphQLClientError) =>
      new IssueTrackerError({
        tracker: KIND,
        operation,
        reason: reasonFor(error),
        detail: GraphQLClientError.isGraphQLClientError(error)
          ? `GitHub returned an unreadable ${operation} response.`
          : "exhausted" in error && error.exhausted !== undefined
            ? error.message
            : FAILURE_DETAIL[reasonFor(error)],
        ...("retryAt" in error && error.retryAt !== undefined ? { retryAt: error.retryAt } : {}),
        cause: error,
      });

  const invalid = (operation: string, detail: string, reason: "failed" | "not-found" = "failed") =>
    new IssueTrackerError({ tracker: KIND, operation, reason, detail });

  const notFound = (operation: string) =>
    invalid(operation, "GitHub could not find the requested issue.", "not-found");

  const repository = Effect.fn("GitHubIssueTracker.repository")(function* (
    scope: string,
    operation: string,
  ) {
    if (!REPOSITORY.test(scope) || scope.endsWith("/.") || scope.endsWith("/..")) {
      return yield* invalid(operation, "A repository was named that GitHub cannot address.");
    }
    const [owner = "", name = ""] = scope.split("/");
    return { owner, name };
  });

  const issue = Effect.fn("GitHubIssueTracker.issue")(function* (
    input: { readonly scope: string; readonly key: string },
    operation: string,
  ) {
    const repo = yield* repository(input.scope, operation);
    const number = Number(input.key);
    if (!/^[1-9]\d*$/.test(input.key) || !Number.isSafeInteger(number) || number > 2_147_483_647) {
      return yield* notFound(operation);
    }
    return { ...repo, number, path: `repos/${repo.owner}/${repo.name}/issues/${number}` };
  });

  const graphql =
    (host: string, operation: string) =>
    <A, E extends GitHubRequestPolicy.GitHubApiError | GraphQLClientError.GraphQLClientError, R>(
      effect: Effect.Effect<A, E, R>,
    ) =>
      effect.pipe(GitHubGraphQlClient.call({ host, operation }), Effect.mapError(fail(operation)));

  const verifiedIssue = Effect.fn("GitHubIssueTracker.verifiedIssue")(function* (
    input: { readonly host: string; readonly scope: string; readonly key: string },
    operation: string,
  ) {
    const target = yield* issue(input, operation);
    const { owner, name, number } = target;
    // REST issue endpoints also accept pull requests; resolve an Issue before writing.
    const result = yield* client
      .IssueNodeId({ owner, name, number })
      .pipe(graphql(input.host, operation));
    const found = result.repository?.issue;
    if (found == null) return yield* notFound(operation);
    return { ...target, id: found.id, state: found.state, stateReason: found.stateReason };
  });

  /** Node ids are global: proves the comment belongs to this issue before a write. */
  const commentOnIssue = Effect.fn("GitHubIssueTracker.commentOnIssue")(function* (
    input: { readonly host: string; readonly scope: string; readonly key: string },
    commentId: string,
    operation: string,
  ) {
    const { owner, name, number } = yield* issue(input, operation);
    const result = yield* client
      .IssueCommentScope({ owner, name, number, commentId })
      .pipe(graphql(input.host, operation));
    const expected = result.repository?.issue?.id;
    if (
      expected === undefined ||
      result.node?.__typename !== "IssueComment" ||
      result.node.issue.id !== expected
    ) {
      return yield* invalid(operation, "The comment does not belong to the selected issue.");
    }
  });

  /** The repository's statuses and the issue's, or null on a host without them. */
  const issueStatuses = Effect.fn("GitHubIssueTracker.issueStatuses")(function* (
    input: { readonly host: string },
    owner: string,
    name: string,
    number: number,
    operation: string,
  ) {
    if (!asksStatuses(input.host)) return null;
    return yield* client.IssueStatuses({ owner, name, number }).pipe(
      graphql(input.host, operation),
      Effect.map((result) => result.repository),
      Effect.catchIf(statusesRefused, () => Effect.succeed(null)),
    );
  });

  // As sets: GitHub applies a name asked for twice once.
  const sameNames = (wanted: ReadonlyArray<string>, applied: ReadonlyArray<string>) => {
    const names = new Set(wanted.map((name) => name.trim().toLowerCase()));
    return (
      names.size === new Set(applied).size && [...names].every((name) => applied.includes(name))
    );
  };

  const tracker = {
    kind: KIND,
    capabilities: CAPABILITIES,
    capabilitiesOn,

    findLabels: Effect.fn("GitHubIssueTracker.findLabels")(function* (input) {
      const { owner, name } = yield* repository(input.scope, "findLabels");
      // `repository.label(name:)` matches case exactly and label search is fuzzy, so read them all.
      const found = new Map<string, IssueLabel>();
      let cursor: string | null = null;
      const seen = new Set<string>();
      for (;;) {
        const page: Issues.IssueLabelNames.Result = yield* client
          .IssueLabelNames({ owner, name, cursor })
          .pipe(graphql(input.host, "findLabels"));
        const labels = page.repository?.labels;
        if (labels == null) {
          return yield* invalid("findLabels", "GitHub did not return the repository's labels.");
        }
        for (const node of labels.nodes ?? []) {
          if (node !== null) {
            found.set(node.name.toLowerCase(), { name: node.name, color: node.color });
          }
        }
        if (!labels.pageInfo.hasNextPage) break;
        cursor = labels.pageInfo.endCursor;
        if (cursor === null || seen.has(cursor)) {
          return yield* invalid("findLabels", "GitHub did not return complete repository labels.");
        }
        seen.add(cursor);
      }
      return input.names.map((wanted) => found.get(wanted.toLowerCase()) ?? null);
    }),

    getViewer: (input) =>
      client.IssueViewer({}).pipe(
        graphql(input.host, "getViewer"),
        Effect.map(({ viewer }) => viewer.login),
        // Another credential could answer as another login.
        Effect.provideService(SourceControlRateLimit.CredentialFallback, false),
      ),

    listIssues: (input) =>
      repository(input.scope, "listIssues").pipe(
        Effect.flatMap(() => {
          const types = input.issueTypes ?? [];
          if (types.length > 0 && !asksStatuses(input.host)) {
            return Effect.fail(invalid("listIssues", "Issue types are read from github.com only."));
          }
          const kind = types.find((type) => KIND_QUALIFIERS.has(type.trim().toLowerCase()));
          if (kind !== undefined) {
            return Effect.fail(
              invalid(
                "listIssues",
                `GitHub search cannot filter by an issue type named "${kind}".`,
              ),
            );
          }
          const variables = {
            q: searchQuery(input),
            cursor: input.cursor,
            rows: Math.min(Math.max(Math.trunc(input.limit), 1), 100),
          };
          const legacy = client
            .IssueSearch(variables)
            .pipe(graphql(input.host, "listIssues"), Effect.map(toIssueSearch));
          return asksStatuses(input.host)
            ? client.IssueSearchWithStatus(variables).pipe(
                graphql(input.host, "listIssues"),
                Effect.map(toIssueSearch),
                Effect.catchIf(statusesRefused, () =>
                  client
                    .IssueSearchTyped(variables)
                    .pipe(graphql(input.host, "listIssues"), Effect.map(toIssueSearch)),
                ),
              )
            : legacy;
        }),
      ),

    getIssuePullRequests: Effect.fn("GitHubIssueTracker.getIssuePullRequests")(function* (input) {
      const operation = "getIssuePullRequests";
      let refused: IssueTrackerError | undefined;
      const read = yield* Effect.forEach(
        input.keys,
        (key) =>
          issue({ scope: input.scope, key }, operation).pipe(
            Effect.flatMap(({ owner, name, number }) =>
              GraphQLResolver.request({ owner, name, number }, pullRequestsResolver).pipe(
                // A refused rule answers null, and the rest of the row stands.
                Effect.catchIf(isRefusedProtectionRulesOnly, (error) =>
                  decodePullRequestsRead(error.reason.data).pipe(Effect.mapError(() => error)),
                ),
                graphql(input.host, operation),
              ),
            ),
            Effect.map((result) => toIssuePullRequests(key, result)),
            // One missing or unreadable issue fails only its own slice of the batch.
            Effect.catchIf(
              (error) => error.reason === "not-found" || error.reason === "failed",
              (error) =>
                Effect.sync(() => {
                  if (error.reason === "failed") refused = error;
                  return null;
                }),
            ),
          ),
        { concurrency: "unbounded" },
      );
      const found = read.filter((entry) => entry !== null);
      if (found.length === 0 && refused !== undefined) return yield* refused;
      return found;
    }),

    getIssue: Effect.fn("GitHubIssueTracker.getIssue")(function* (input) {
      const { owner, name, number } = yield* issue(input, "getIssue");
      const legacy = client.IssueDetail({ owner, name, number }).pipe(
        graphql(input.host, "getIssue"),
        Effect.map((result) => ({ result, statusRead: null })),
      );
      const { result, statusRead } = yield* asksStatuses(input.host)
        ? client.IssueDetailWithStatus({ owner, name, number }).pipe(
            graphql(input.host, "getIssue"),
            Effect.map((result) => ({ result, statusRead: result.repository })),
            Effect.catchIf(statusesRefused, () =>
              client.IssueDetailTyped({ owner, name, number }).pipe(
                graphql(input.host, "getIssue"),
                Effect.map((result) => ({ result, statusRead: null })),
              ),
            ),
          )
        : legacy;
      const repository = result.repository;
      const raw = repository?.issue;
      if (repository == null || raw == null) return yield* notFound("getIssue");
      // Editing replaces labels and assignees, and a closing reference can sit past the first
      // page. Finish their pages before handing the issue to a client.
      let labels = raw.labels;
      let assignees = raw.assignees;
      let closing = raw.closedByPullRequestsReferences;
      const seen = new Set<string>();
      const moreLabels: IssueLabel[] = [];
      const moreAssignees: IssueActor[] = [];
      const allClosing = [...(closing?.nodes ?? [])];
      while (
        labels?.pageInfo.hasNextPage === true ||
        assignees.pageInfo.hasNextPage ||
        closing?.pageInfo.hasNextPage === true
      ) {
        const labelsCursor = labels?.pageInfo.hasNextPage ? labels.pageInfo.endCursor : null;
        const assigneesCursor = assignees.pageInfo.hasNextPage
          ? assignees.pageInfo.endCursor
          : null;
        const closingPullRequestsCursor = closing?.pageInfo.hasNextPage
          ? closing.pageInfo.endCursor
          : null;
        const key = `${labelsCursor ?? ""} ${assigneesCursor ?? ""} ${closingPullRequestsCursor ?? ""}`;
        if (
          (labels?.pageInfo.hasNextPage && labelsCursor === null) ||
          (assignees.pageInfo.hasNextPage && assigneesCursor === null) ||
          (closing?.pageInfo.hasNextPage && closingPullRequestsCursor === null) ||
          seen.has(key)
        ) {
          return yield* invalid(
            "getIssue",
            "GitHub did not return complete issue labels, assignees or linked pull requests.",
          );
        }
        seen.add(key);
        const page = yield* client
          .IssueCollections({
            owner,
            name,
            number,
            labelsCursor,
            assigneesCursor,
            closingPullRequestsCursor,
            withLabels: labelsCursor !== null,
            withAssignees: assigneesCursor !== null,
            withClosingPullRequests: closingPullRequestsCursor !== null,
          })
          .pipe(graphql(input.host, "getIssue"));
        const next = page.repository?.issue;
        if (next == null) return yield* notFound("getIssue");
        if (labelsCursor !== null) {
          if (next.labels == null) {
            return yield* invalid("getIssue", "GitHub did not return complete issue labels.");
          }
          labels = next.labels;
          moreLabels.push(
            ...(next.labels.nodes ?? []).flatMap((node) =>
              node === null ? [] : [{ name: node.name, color: node.color }],
            ),
          );
        }
        if (assigneesCursor !== null) {
          if (next.assignees === undefined) {
            return yield* invalid("getIssue", "GitHub did not return complete issue assignees.");
          }
          assignees = next.assignees;
          moreAssignees.push(
            ...(next.assignees.nodes ?? []).flatMap((node) =>
              node === null
                ? []
                : [{ login: node.login, name: node.name, avatarUrl: node.avatarUrl }],
            ),
          );
        }
        if (closingPullRequestsCursor !== null) {
          if (next.closedByPullRequestsReferences == null) {
            return yield* invalid(
              "getIssue",
              "GitHub did not return complete linked pull requests.",
            );
          }
          closing = next.closedByPullRequestsReferences;
          allClosing.push(...(closing.nodes ?? []));
        }
      }
      const detail = toIssueDetail(
        {
          ...result,
          repository: {
            ...repository,
            issue: {
              ...raw,
              closedByPullRequestsReferences:
                raw.closedByPullRequestsReferences === null
                  ? null
                  : { ...raw.closedByPullRequestsReferences, nodes: allClosing },
            },
          },
        },
        statusRead,
      );
      if (detail === null) return yield* notFound("getIssue");
      return {
        ...detail,
        labels: [...detail.labels, ...moreLabels],
        assignees: [...detail.assignees, ...moreAssignees],
      };
    }),

    getIssueLink: Effect.fn("GitHubIssueTracker.getIssueLink")(function* (input) {
      const { owner, name, number } = yield* issue(input, "getIssue");
      const result = yield* client
        .IssueLinkMetadata({ owner, name, number })
        .pipe(graphql(input.host, "getIssue"));
      const found = result.repository?.issue;
      if (found == null) return yield* notFound("getIssue");
      return { displayKey: `#${found.number}`, title: found.title, url: found.url };
    }),

    getComments: (input) =>
      issue(input, "getComments").pipe(
        Effect.flatMap(({ owner, name, number }) =>
          client
            .IssueComments({ owner, name, number, cursor: input.cursor })
            .pipe(graphql(input.host, "getComments")),
        ),
        Effect.flatMap((result) =>
          result.repository?.issue == null
            ? Effect.fail(notFound("getComments"))
            : Effect.succeed(toIssueComments(result)),
        ),
      ),

    create: (input) =>
      repository(input.scope, "create").pipe(
        Effect.flatMap(({ owner, name }) =>
          api
            .rest({
              host: input.host,
              operation: "create",
              method: "POST",
              path: `repos/${owner}/${name}/issues`,
              body: {
                title: input.title,
                body: input.body,
                labels: input.labels,
                assignees: input.assignees,
              },
            })
            .pipe(Effect.mapError(fail("create"))),
        ),
        Effect.flatMap((response) => {
          const decoded = decodeCreatedIssueJson(response.body);
          return Result.isSuccess(decoded)
            ? Effect.succeed({
                key: String(decoded.success.number),
                displayKey: `#${decoded.success.number}`,
                url: decoded.success.url,
              })
            : Effect.fail(
                new IssueTrackerError({
                  tracker: KIND,
                  operation: "create",
                  reason: "failed",
                  detail: "GitHub returned an unreadable create response.",
                  cause: decoded.failure,
                }),
              );
        }),
      ),

    comment: (input) =>
      verifiedIssue(input, "comment").pipe(
        Effect.flatMap(({ path }) =>
          api
            .rest({
              host: input.host,
              operation: "comment",
              method: "POST",
              path: `${path}/comments`,
              body: { body: input.body },
            })
            .pipe(Effect.asVoid, Effect.mapError(fail("comment"))),
        ),
      ),

    update: Effect.fn("GitHubIssueTracker.update")(function* (input) {
      const { path } = yield* verifiedIssue(input, "update");
      const response = yield* api
        .rest({
          host: input.host,
          operation: "update",
          method: "PATCH",
          path,
          body: {
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.body === undefined ? {} : { body: input.body }),
            ...(input.labels === undefined ? {} : { labels: input.labels }),
            ...(input.assignees === undefined ? {} : { assignees: input.assignees }),
          },
        })
        .pipe(Effect.mapError(fail("update")));
      // Without triage access GitHub drops labels and assignees and still answers with success.
      const applied = decodeIssueMetadataJson(response.body);
      if (
        Result.isSuccess(applied) &&
        ((input.labels !== undefined && !sameNames(input.labels, applied.success.labels)) ||
          (input.assignees !== undefined && !sameNames(input.assignees, applied.success.assignees)))
      ) {
        return yield* invalid(
          "update",
          "GitHub did not apply the labels or assignees. Changing them needs triage access to the repository.",
        );
      }
    }),

    setState: Effect.fn("GitHubIssueTracker.setState")(function* (input) {
      const { path, id, state, stateReason, owner, name, number } = yield* verifiedIssue(
        input,
        "setState",
      );
      const statuses = planningStatusesOf(
        (yield* issueStatuses(input, owner, name, number, "setState"))?.planningStatuses,
      );
      const status = statuses.find((candidate) => candidate.name === input.state);
      // Closing as a duplicate through a status needs the original issue, which nothing here
      // names; closing it over REST leaves GitHub to pick the duplicate status.
      if (status !== undefined && status.category.key !== "duplicate") {
        return yield* client
          .SetIssueStatus({ issueId: id, statusId: status.id })
          .pipe(graphql(input.host, "setState"), Effect.asVoid);
      }
      if (status === undefined && statuses.length > 0) {
        return yield* invalid("setState", `This repository has no "${input.state}" issue status.`);
      }
      const wanted =
        status === undefined
          ? ISSUE_STATES.find((candidate) => candidate.name === input.state)
          : toPlanningState(status);
      if (wanted === undefined) {
        return yield* invalid("setState", `A GitHub issue has no "${input.state}" state.`);
      }
      const reason = wanted.closeReason?.replace("-", "_");
      // GitHub ignores `state_reason` unless the state changes, and would answer with success.
      if (reason !== undefined && state === "CLOSED" && stateReason?.toLowerCase() !== reason) {
        return yield* invalid(
          "setState",
          "GitHub cannot change why a closed issue was closed. Reopen it, then close it again.",
        );
      }
      yield* api
        .rest({
          host: input.host,
          operation: "setState",
          method: "PATCH",
          path,
          body: {
            state: wanted.category,
            ...(reason === undefined ? {} : { state_reason: reason }),
          },
        })
        .pipe(Effect.mapError(fail("setState")));
    }),

    editComment: Effect.fn("GitHubIssueTracker.editComment")(function* (input) {
      yield* commentOnIssue(input, input.commentId, "editComment");
      yield* client
        .UpdateIssueComment({ commentId: input.commentId, body: input.body })
        .pipe(graphql(input.host, "editComment"));
    }),

    setReaction: Effect.fn("GitHubIssueTracker.setReaction")(function* (input) {
      let subjectId: string;
      if (input.subjectId === undefined) {
        const target = yield* verifiedIssue(input, "setReaction");
        subjectId = target.id;
      } else {
        yield* commentOnIssue(input, input.subjectId, "setReaction");
        subjectId = input.subjectId;
      }
      const variables = { subjectId, content: gitHubReactionContent(input.content) };
      yield* (
        input.reacted
          ? client.AddReaction(variables).pipe(Effect.asVoid)
          : client.RemoveReaction(variables).pipe(Effect.asVoid)
      ).pipe(graphql(input.host, "setReaction"));
    }),

    listTemplates: (input) =>
      repository(input.scope, "listTemplates").pipe(
        Effect.flatMap(({ owner, name }) =>
          client.IssueTemplates({ owner, name }).pipe(graphql(input.host, "listTemplates")),
        ),
        Effect.flatMap(({ repository }) =>
          repository === null
            ? Effect.fail(notFound("listTemplates"))
            : readIssueTemplates(repository),
        ),
      ),

    listCandidates: (input) =>
      repository(input.scope, "listCandidates").pipe(
        Effect.flatMap(({ owner, name }) =>
          client.IssueCandidates({ owner, name }).pipe(graphql(input.host, "listCandidates")),
        ),
        Effect.flatMap(({ repository }) =>
          repository === null
            ? Effect.fail(notFound("listCandidates"))
            : Effect.succeed(toIssueCandidates(repository)),
        ),
      ),
  } satisfies IssueTrackerApi;

  /** Runs `call` as the account Settings choose for the repository it names. */
  const inRepository =
    <I extends { readonly host: string; readonly scope: string }, A>(
      call: (input: I) => Effect.Effect<A, IssueTrackerError>,
    ) =>
    (input: I) =>
      api.withRepositoryAccount({ host: input.host, repository: input.scope }, call(input));

  return {
    ...tracker,
    listIssues: inRepository(tracker.listIssues),
    getIssuePullRequests: inRepository(tracker.getIssuePullRequests),
    getIssue: inRepository(tracker.getIssue),
    getIssueLink: inRepository(tracker.getIssueLink),
    getComments: inRepository(tracker.getComments),
    create: inRepository(tracker.create),
    comment: inRepository(tracker.comment),
    editComment: inRepository(tracker.editComment),
    update: inRepository(tracker.update),
    setState: inRepository(tracker.setState),
    setReaction: inRepository(tracker.setReaction),
    listTemplates: inRepository(tracker.listTemplates),
    listCandidates: inRepository(tracker.listCandidates),
    findLabels: inRepository(tracker.findLabels),
  } satisfies IssueTrackerApi;
});
