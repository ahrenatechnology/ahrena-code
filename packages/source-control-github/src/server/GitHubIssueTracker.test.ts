import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";
import { IssueTemplateList } from "@t3tools/contracts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as GitHubIssueTracker from "./GitHubIssueTracker.ts";

const DETAIL_RESPONSE = JSON.stringify({
  data: {
    viewer: { login: "julius" },
    repository: {
      viewerPermission: "TRIAGE",
      planningStatuses: null,
      issue: {
        __typename: "Issue",
        viewerCanSetStatus: true,
        status: null,
        issueType: null,
        number: 42,
        title: "Composer loses focus",
        url: "https://github.com/acme/web/issues/42",
        author: {
          __typename: "User",
          login: "octocat",
          avatarUrl: "https://avatars/octocat",
          name: "Octo Cat",
        },
        state: "CLOSED",
        stateReason: "DUPLICATE",
        createdAt: "2026-07-01T00:00:00Z",
        updatedAt: "2026-07-03T00:00:00Z",
        closedAt: "2026-07-03T00:00:00Z",
        comments: {
          totalCount: 3,
          pageInfo: { hasPreviousPage: true, startCursor: "Y3Vyc29y" },
          nodes: [
            {
              __typename: "IssueComment",
              id: "IC_1",
              author: { __typename: "User", login: "julius", avatarUrl: "https://avatars/julius" },
              body: "Repro attached.",
              createdAt: "2026-07-02T00:00:00Z",
              url: "https://github.com/acme/web/issues/42#issuecomment-1",
              reactionGroups: [
                {
                  content: "THUMBS_UP",
                  viewerHasReacted: true,
                  reactors: {
                    totalCount: 2,
                    nodes: [
                      { __typename: "User", login: "julius" },
                      { __typename: "User", login: "theo" },
                    ],
                  },
                },
                {
                  content: "EYES",
                  viewerHasReacted: false,
                  reactors: { totalCount: 0, nodes: [] },
                },
              ],
            },
          ],
        },
        assignees: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [{ login: "theo", name: null, avatarUrl: "https://avatars/julius" }],
        },
        labels: {
          pageInfo: { hasNextPage: true, endCursor: "labels-next" },
          nodes: [{ name: "bug", color: "d73a4a" }, null],
        },
        body: "Typing in the composer drops focus after a paste.",
        viewerCanUpdate: false,
        viewerCanClose: false,
        viewerCanReopen: true,
        reactionGroups: [],
        closedByPullRequestsReferences: {
          pageInfo: { hasNextPage: true, endCursor: "links-next" },
          nodes: [
            {
              number: 50,
              title: "fix(web): keep composer focus",
              url: "https://github.com/acme/web/pull/50",
              state: "MERGED",
              isDraft: false,
              repository: { nameWithOwner: "acme/web" },
            },
          ],
        },
        timelineItems: {
          nodes: [
            {
              __typename: "LabeledEvent",
              id: "LE_1",
              createdAt: "2026-07-01T01:00:00Z",
              actor: { __typename: "User", login: "theo", avatarUrl: "https://avatars/theo" },
              label: { name: "bug" },
            },
            {
              __typename: "CrossReferencedEvent",
              id: "CRE_1",
              createdAt: "2026-07-02T01:00:00Z",
              actor: { __typename: "User", login: "julius", avatarUrl: "https://avatars/julius" },
              source: {
                __typename: "PullRequest",
                number: 50,
                title: "fix(web): keep composer focus",
                url: "https://github.com/acme/web/pull/50",
                state: "MERGED",
                isDraft: false,
                repository: { nameWithOwner: "acme/web" },
              },
            },
            { __typename: "MentionedEvent", id: "ME_1", createdAt: "2026-07-02T02:00:00Z" },
            {
              __typename: "ClosedEvent",
              id: "CE_1",
              createdAt: "2026-07-03T00:00:00Z",
              actor: null,
            },
          ],
        },
      },
    },
  },
});

/** A repository GitHub has not given issue statuses yet. */
const NO_STATUSES = {
  data: {
    repository: { planningStatuses: null, issue: { viewerCanSetStatus: true, status: null } },
  },
};

const decodeVariables = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      query: Schema.String,
      variables: Schema.Record(Schema.String, Schema.Unknown),
    }),
  ),
);

function transport(httpClient: HttpClient.HttpClient, options?: { readonly ruled?: boolean }) {
  return GitHubRest.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        GitHubQuota.layer,
        SourceControlRateLimit.layer,
        Layer.mock(GitHubCredentials.GitHubCredentials)({
          saved: () => Effect.succeedNone,
          hasAccountRule: () => Effect.succeed(options?.ruled === true),
          fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
          get: (host) =>
            Effect.succeed({
              host,
              token: Redacted.make("test-token"),
              source: "gh" as const,
              fingerprint: "test",
              ...(options?.ruled === true ? { ruled: true } : {}),
            }),
        }),
        Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
          enabled: true,
          token: () =>
            options === undefined ? Effect.succeedNone : Effect.succeedSome("app-token"),
          invalidate: () => Effect.void,
        }),
        Layer.succeed(HttpClient.HttpClient, httpClient),
      ),
    ),
  );
}

function tracker(onRequest: (variables: unknown) => void, templateRepository?: unknown) {
  return GitHubIssueTracker.make.pipe(
    Effect.provide(
      transport(
        HttpClient.make((request) => {
          if (request.body._tag !== "Uint8Array")
            return Effect.die("Expected a GraphQL JSON request.");
          const { query, variables } = decodeVariables(new TextDecoder().decode(request.body.body));
          const statusRead = query.includes("query IssueStatuses");
          if (!statusRead) onRequest(variables);
          const body = statusRead
            ? JSON.stringify(NO_STATUSES)
            : templateRepository !== undefined
              ? JSON.stringify({ data: { repository: templateRepository } })
              : "labelsCursor" in variables
                ? JSON.stringify({
                    data: {
                      repository: {
                        issue: {
                          labels: {
                            pageInfo: { hasNextPage: false, endCursor: null },
                            nodes: [{ name: "needs repro", color: "ffffff" }],
                          },
                          closedByPullRequestsReferences: {
                            pageInfo: { hasNextPage: false, endCursor: null },
                            nodes: [
                              {
                                number: 61,
                                title: "fix(web): restore focus after paste",
                                url: "https://github.com/acme/web/pull/61",
                                state: "OPEN",
                                isDraft: true,
                                repository: { nameWithOwner: "acme/web" },
                              },
                            ],
                          },
                        },
                      },
                    },
                  })
                : DETAIL_RESPONSE;
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(body, {
                headers: { "content-type": "application/json" },
              }),
            ),
          );
        }),
      ),
    ),
  );
}

const encodeTemplateList = Schema.encodeSync(IssueTemplateList);

const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** A tracker whose GraphQL quota is spent, with the app signed in. */
function spentTracker(options: { readonly ruled: boolean }) {
  const sent: Array<string | undefined> = [];
  const http = HttpClient.make((request) => {
    sent.push(request.headers["authorization"]);
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ errors: [{ type: "RATE_LIMITED", message: "Limited." }] }), {
          headers: {
            "content-type": "application/json",
            "x-ratelimit-resource": "graphql",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "0",
            // Far enough ahead to outlast the test clock.
            "x-ratelimit-reset": "4102444800",
          },
        }),
      ),
    );
  });
  return {
    sent,
    api: GitHubIssueTracker.make.pipe(Effect.provide(transport(http, options))),
  };
}

describe("GitHubIssueTracker", () => {
  it.effect("reads a ruled repository's issue only as the rule's login", () =>
    Effect.gen(function* () {
      const test = spentTracker({ ruled: true });
      const api = yield* test.api;
      const target = { cwd: "/w", host: "github.com", scope: "acme/web", key: "42" };
      yield* Effect.flip(api.getIssueLink(target));
      expect(test.sent).toEqual(["Bearer test-token"]);
    }),
  );

  it.effect("never asks another credential who the viewer is", () =>
    Effect.gen(function* () {
      const test = spentTracker({ ruled: false });
      const api = yield* test.api;
      yield* Effect.flip(api.getViewer({ cwd: "/w", host: "github.com" }));
      expect(test.sent).toEqual(["Bearer app-token"]);
    }),
  );

  it.effect("reads only the fields needed to link a GitHub issue and rejects missing issues", () =>
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const target = { cwd: "/w", host: "github.com", scope: "acme/web", key: "42" };
      const url = "https://github.com/acme/web/issues/42";
      const found = yield* tracker((input) => requests.push(input), {
        issue: { number: 42, title: "Fixture issue", url },
      });
      expect(yield* found.getIssueLink(target)).toEqual({
        displayKey: "#42",
        title: "Fixture issue",
        url,
      });

      const missing = yield* tracker((input) => requests.push(input), { issue: null });
      expect(yield* Effect.flip(missing.getIssueLink(target))).toMatchObject({
        reason: "not-found",
      });
      expect(requests).toEqual([
        { owner: "acme", name: "web", number: 42 },
        { owner: "acme", name: "web", number: 42 },
      ]);
    }),
  );

  it.effect("writes an issue lifecycle without mutating pull requests or foreign comments", () =>
    Effect.gen(function* () {
      const writes: unknown[] = [];
      let issueState: { state: string; stateReason: string | null } = {
        state: "OPEN",
        stateReason: null,
      };
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const text = new TextDecoder().decode(request.body.body);
        let response: unknown = {};
        if (request.url === "https://api.github.com/graphql") {
          const { query, variables } = decodeVariables(text);
          expect(request.method).toBe("POST");
          const operation = query.match(/(?:query|mutation)\s+(\w+)/)?.[1];
          if (operation === "IssueStatuses") {
            response = NO_STATUSES;
          } else if (operation === "IssueNodeId" || operation === "IssueCommentScope") {
            expect(variables).toMatchObject({ owner: "acme", name: "web" });
            const missing = variables["number"] !== 42;
            response = {
              data: {
                repository: {
                  issue: missing ? null : { id: "I_42", ...issueState },
                },
                ...(operation === "IssueCommentScope"
                  ? {
                      node: {
                        __typename: "IssueComment",
                        issue: { id: variables["commentId"] === "IC_own" ? "I_42" : "I_other" },
                      },
                    }
                  : {}),
              },
              ...(missing
                ? {
                    errors: [
                      {
                        type: "NOT_FOUND",
                        path: ["repository", "issue"],
                        message: `Could not resolve to an Issue with the number of ${String(variables["number"])}.`,
                      },
                    ],
                  }
                : {}),
            };
          } else if (operation === "UpdateIssueComment") {
            writes.push([operation, variables]);
            response = { data: { updateIssueComment: { issueComment: { id: "IC_own" } } } };
          } else {
            expect(["AddReaction", "RemoveReaction"]).toContain(operation);
            expect(variables).toEqual({ subjectId: "I_42", content: "THUMBS_UP" });
            writes.push(operation);
            response = {
              data: {
                [operation === "AddReaction" ? "addReaction" : "removeReaction"]: {
                  reaction: { content: "THUMBS_UP" },
                },
              },
            };
          }
        } else {
          const body = decodeBody(text);
          writes.push([request.method, request.url, body]);
          if (typeof body["state"] === "string") {
            issueState = {
              state: body["state"].toUpperCase(),
              stateReason:
                typeof body["state_reason"] === "string"
                  ? body["state_reason"].toUpperCase()
                  : null,
            };
          }
          if (request.url.endsWith("/issues")) {
            response = { number: 42, html_url: "https://github.com/acme/web/issues/42" };
          } else if (request.method === "PATCH" && body["title"] === "Dropped") {
            // What GitHub answers a caller without triage access: success, metadata untouched.
            response = { labels: [{ name: "Bug" }], assignees: [] };
          } else if (request.method === "PATCH") {
            response = { labels: [], assignees: [] };
          }
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(response), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));
      const target = { cwd: "/w", host: "github.com", scope: "acme/web", key: "42" };
      expect(
        yield* api.create({
          ...target,
          title: "Fixture",
          body: "Body",
          labels: ["bug"],
          assignees: ["octocat"],
        }),
      ).toEqual({
        key: "42",
        displayKey: "#42",
        url: "https://github.com/acme/web/issues/42",
      });
      yield* api.comment({ ...target, body: "Comment" });
      yield* api.update({ ...target, title: "Updated", body: "Edited", labels: [], assignees: [] });
      expect(
        yield* Effect.flip(api.update({ ...target, title: "Dropped", labels: ["bug", "p1"] })),
      ).toMatchObject({ operation: "update", reason: "failed" });
      yield* api.update({ ...target, title: "Dropped", labels: ["bug"], assignees: [] });
      expect(yield* Effect.flip(api.setState({ ...target, state: "closed" }))).toMatchObject({
        operation: "setState",
        reason: "failed",
      });
      yield* api.setState({ ...target, state: "Not planned" });
      // GitHub ignores a new reason on a closed issue, so it is refused instead of sent.
      expect(
        yield* api.setState({ ...target, state: "Completed" }).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { operation: "setState", reason: "failed" } });
      yield* api.setState({ ...target, state: "Open" });
      yield* api.setState({ ...target, state: "Duplicate" });
      yield* api.setState({ ...target, state: "Open" });
      yield* api.setReaction({ ...target, content: "thumbs-up", reacted: true });
      yield* api.setReaction({ ...target, content: "thumbs-up", reacted: false });
      yield* api.editComment!({ ...target, commentId: "IC_own", body: "Rewritten" });
      expect(
        yield* Effect.flip(
          api.editComment!({ ...target, commentId: "IC_other", body: "Do not rewrite" }),
        ),
      ).toMatchObject({ operation: "editComment", reason: "failed" });

      const pullRequest = { ...target, key: "50" };
      expect(
        yield* api.update({ ...pullRequest, title: "Do not edit" }).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { operation: "update", reason: "not-found" } });
      expect(
        yield* api.setState({ ...pullRequest, state: "Completed" }).pipe(Effect.result),
      ).toMatchObject({
        _tag: "Failure",
        failure: { operation: "setState", reason: "not-found" },
      });
      expect(
        yield* api.comment({ ...pullRequest, body: "Do not comment" }).pipe(Effect.result),
      ).toMatchObject({ _tag: "Failure", failure: { operation: "comment", reason: "not-found" } });
      expect(
        yield* Effect.flip(
          api.setReaction({
            ...target,
            subjectId: "IC_other",
            content: "thumbs-up",
            reacted: true,
          }),
        ),
      ).toMatchObject({ operation: "setReaction", reason: "failed" });

      expect(writes).toEqual([
        [
          "POST",
          "https://api.github.com/repos/acme/web/issues",
          { title: "Fixture", body: "Body", labels: ["bug"], assignees: ["octocat"] },
        ],
        ["POST", "https://api.github.com/repos/acme/web/issues/42/comments", { body: "Comment" }],
        [
          "PATCH",
          "https://api.github.com/repos/acme/web/issues/42",
          { title: "Updated", body: "Edited", labels: [], assignees: [] },
        ],
        [
          "PATCH",
          "https://api.github.com/repos/acme/web/issues/42",
          { title: "Dropped", labels: ["bug", "p1"] },
        ],
        [
          "PATCH",
          "https://api.github.com/repos/acme/web/issues/42",
          { title: "Dropped", labels: ["bug"], assignees: [] },
        ],
        [
          "PATCH",
          "https://api.github.com/repos/acme/web/issues/42",
          { state: "closed", state_reason: "not_planned" },
        ],
        ["PATCH", "https://api.github.com/repos/acme/web/issues/42", { state: "open" }],
        [
          "PATCH",
          "https://api.github.com/repos/acme/web/issues/42",
          { state: "closed", state_reason: "duplicate" },
        ],
        ["PATCH", "https://api.github.com/repos/acme/web/issues/42", { state: "open" }],
        "AddReaction",
        "RemoveReaction",
        ["UpdateIssueComment", { commentId: "IC_own", body: "Rewritten" }],
      ]);
    }),
  );

  it.effect("moves an issue between the repository's issue statuses", () =>
    Effect.gen(function* () {
      const status = (id: string, name: string, key: string, stateReason: string | null) => ({
        id,
        name,
        category: { key, state: stateReason === null ? "OPEN" : "CLOSED", stateReason },
      });
      const planningStatuses = {
        nodes: [
          status("IS_1", "Backlog", "backlog", null),
          status("IS_2", "In review", "started", null),
          status("IS_3", "Done", "completed", "COMPLETED"),
          status("IS_4", "Duplicate", "duplicate", "DUPLICATE"),
        ],
      };
      const fixture = JSON.parse(DETAIL_RESPONSE);
      const page = { hasNextPage: false, endCursor: null };
      Object.assign(fixture.data.repository.issue, {
        state: "OPEN",
        stateReason: null,
        labels: { pageInfo: page, nodes: [] },
        closedByPullRequestsReferences: { pageInfo: page, nodes: [] },
      });
      const writes: unknown[] = [];
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const text = new TextDecoder().decode(request.body.body);
        let response: unknown = {};
        if (request.url === "https://api.github.com/graphql") {
          const { query, variables } = decodeVariables(text);
          const operation = query.match(/(?:query|mutation)\s+(\w+)/)?.[1];
          if (operation === "IssueDetailWithStatus") {
            fixture.data.repository.planningStatuses = planningStatuses;
            Object.assign(fixture.data.repository.issue, {
              viewerCanSetStatus: false,
              status: planningStatuses.nodes[1],
            });
            response = fixture;
          } else if (operation === "IssueStatuses") {
            response = {
              data: {
                repository: {
                  planningStatuses,
                  issue: { viewerCanSetStatus: false, status: planningStatuses.nodes[1] },
                },
              },
            };
          } else if (operation === "IssueNodeId") {
            response = {
              data: {
                repository: { issue: { id: "I_42", state: "OPEN", stateReason: null } },
              },
            };
          } else {
            writes.push([operation, variables]);
            response = { data: { setIssueStatus: { clientMutationId: null } } };
          }
        } else {
          writes.push([request.method, request.url, decodeBody(text)]);
        }
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(response), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));
      const target = { cwd: "/w", host: "github.com", scope: "acme/web", key: "42" };

      const issue = yield* api.getIssue(target);
      expect(issue.state).toEqual({ category: "open", name: "In review" });
      expect(issue.states).toEqual([
        { category: "open", name: "Backlog" },
        { category: "open", name: "In review" },
        { category: "closed", name: "Done", closeReason: "completed" },
        { category: "closed", name: "Duplicate", closeReason: "duplicate" },
      ]);
      expect(issue.viewerPermissions.setState).toBe(false);

      yield* api.setState({ ...target, state: "Backlog" });
      // Closing as a duplicate through a status needs the original issue, so it closes over REST.
      yield* api.setState({ ...target, state: "Duplicate" });
      expect(yield* Effect.flip(api.setState({ ...target, state: "Open" }))).toMatchObject({
        operation: "setState",
        reason: "failed",
      });
      expect(writes).toEqual([
        ["SetIssueStatus", { issueId: "I_42", statusId: "IS_1" }],
        [
          "PATCH",
          "https://api.github.com/repos/acme/web/issues/42",
          { state: "closed", state_reason: "duplicate" },
        ],
      ]);
    }),
  );

  it.effect("reads and lists issues without statuses when GitHub refuses the status fields", () =>
    Effect.gen(function* () {
      const operations: string[] = [];
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const { query } = decodeVariables(new TextDecoder().decode(request.body.body));
        const operation = query.match(/query\s+(\w+)/)?.[1] ?? "";
        operations.push(operation);
        const page = { hasNextPage: false, endCursor: null };
        const detail = JSON.parse(DETAIL_RESPONSE);
        Object.assign(detail.data.repository.issue, {
          labels: { pageInfo: page, nodes: [] },
          closedByPullRequestsReferences: { pageInfo: page, nodes: [] },
        });
        const body =
          operation === "IssueSearchWithStatus" || operation === "IssueDetailWithStatus"
            ? {
                data: null,
                errors: [{ message: "Field 'status' doesn't exist on type 'Issue'" }],
              }
            : operation === "IssueDetailTyped"
              ? detail
              : { data: { search: { pageInfo: page, nodes: [] } } };
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(body), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));
      const listing = yield* api.listIssues({
        cwd: "/w",
        host: "github.com",
        scope: "acme/web",
        state: "open",
        involvement: "all",
        sort: "updated",
        limit: 10,
      });
      expect(listing.items).toEqual([]);
      const issue = yield* api.getIssue({
        cwd: "/w",
        host: "github.com",
        scope: "acme/web",
        key: "42",
      });
      expect(issue.key).toBe("42");
      expect(operations).toEqual([
        "IssueSearchWithStatus",
        "IssueSearchTyped",
        "IssueDetailWithStatus",
        "IssueDetailTyped",
      ]);
    }),
  );

  it.effect("asks search for the labels, assignee and order a listing names", () =>
    Effect.gen(function* () {
      const seen: unknown[] = [];
      const api = yield* tracker((variables) => seen.push(variables));
      // The canned answer is not a search result; only the query sent matters here.
      yield* api
        .listIssues({
          cwd: "/w",
          host: "github.com",
          scope: "acme/web",
          state: "open",
          involvement: "all",
          labels: ['needs "repro"'],
          assignee: "theo",
          sort: "created",
          limit: 10,
        })
        .pipe(Effect.exit);
      expect(seen[0]).toMatchObject({
        q: 'is:issue repo:acme/web is:open label:"needs \\"repro\\"" assignee:"theo" sort:created-desc',
      });
    }),
  );

  it.effect("asks search for any of the issue types named and reads each one (#755/AC-2)", () =>
    Effect.gen(function* () {
      const queries: unknown[] = [];
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const { variables } = decodeVariables(new TextDecoder().decode(request.body.body));
        queries.push(variables["q"]);
        const row = {
          __typename: "Issue",
          number: 7,
          title: "Story",
          url: "https://github.com/acme/web/issues/7",
          state: "OPEN",
          stateReason: null,
          createdAt: "2026-07-01T00:00:00Z",
          updatedAt: "2026-07-01T00:00:00Z",
          closedAt: null,
          author: null,
          status: null,
          issueType: { name: "User Story" },
          assignees: { nodes: [] },
          labels: { nodes: [] },
          comments: { totalCount: 0 },
        };
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                data: {
                  search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [row] },
                },
              }),
              { headers: { "content-type": "application/json" } },
            ),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));
      const input = {
        cwd: "/w",
        host: "github.com",
        scope: "acme/web",
        state: "open",
        involvement: "all",
        sort: "updated",
        limit: 10,
      } as const;

      const page = yield* api.listIssues({ ...input, issueTypes: ["User Story", "Bug"] });

      expect(page.items.map((item) => item.issueType)).toEqual(["User Story"]);
      expect(queries).toEqual([
        'is:issue repo:acme/web is:open type:"User Story","Bug" sort:updated-desc',
      ]);

      // `type:"issue"` and `type:"pr"` are GitHub's older kind qualifier and match everything.
      const kind = yield* api.listIssues({ ...input, issueTypes: ["PR"] }).pipe(Effect.flip);
      expect(kind.detail).toContain('"PR"');
      const enterprise = yield* api
        .listIssues({ ...input, host: "code.acme.test", issueTypes: ["Bug"] })
        .pipe(Effect.flip);
      expect(enterprise.detail).toContain("github.com");
      expect(queries).toHaveLength(1);
    }),
  );

  it.effect("finds a label past the first page whatever its case", () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) => {
        if (request.body._tag !== "Uint8Array") return Effect.die("Expected a JSON request.");
        const { variables } = decodeVariables(new TextDecoder().decode(request.body.body));
        const first = variables["cursor"] == null;
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(
              JSON.stringify({
                data: {
                  repository: {
                    labels: {
                      pageInfo: { hasNextPage: first, endCursor: first ? "next" : null },
                      nodes: [
                        first ? { name: "bug", color: "d73a4a" } : { name: "Docs", color: "0" },
                      ],
                    },
                  },
                },
              }),
              { headers: { "content-type": "application/json" } },
            ),
          ),
        );
      });
      const api = yield* GitHubIssueTracker.make.pipe(Effect.provide(transport(http)));

      const found = yield* api.findLabels!({
        cwd: "/w",
        host: "github.com",
        scope: "acme/web",
        names: ["docs", "nope"],
      });

      expect(found).toEqual([{ name: "Docs", color: "0" }, null]);
    }),
  );

  it.effect("offers YAML issue forms when blank issues are disabled", () =>
    Effect.gen(function* () {
      const form = {
        __typename: "Blob",
        isTruncated: false,
        text: `name: Bug report
description: Report broken behavior.
title: "[Bug]: "
labels: [bug, needs-triage]
assignees: "octocat, theo"
body:
  - type: markdown
    attributes:
      value: Search existing issues first.
  - type: checkboxes
    attributes:
      label: Before submitting
      options:
        - label: I searched existing issues.
          required: true
  - type: dropdown
    attributes:
      label: Area
      description: Which part is affected?
      options: [Web, Server]
      default: 1
    validations:
      required: true
  - type: textarea
    attributes:
      label: Steps to reproduce
      placeholder: Start the app.
  - type: input
    attributes:
      label: Version
      value: main
  - type: upload
    attributes:
      label: Supporting files
      description: Redact secrets before uploading.
`,
      };
      const config = {
        __typename: "Blob",
        isTruncated: false,
        text: '"blank_issues_enabled": false # use a template',
      };
      const repository = {
        issueTemplates: [],
        templateDirectory: {
          __typename: "Tree",
          entries: [
            { name: "config.yml", object: config },
            { name: "bug_report.yml", object: form },
            {
              name: "empty_name.yml",
              object: { ...form, text: 'name: ""\ndescription: Empty name\nbody: []' },
            },
            {
              name: "blank_name.yml",
              object: { ...form, text: 'name: "   "\ndescription: Blank name\nbody: []' },
            },
            {
              name: "invalid.yml",
              object: { ...form, text: "name: Missing required metadata\nbody: []" },
            },
          ],
        },
      };
      const api = yield* tracker(() => {}, repository);
      const input = { cwd: "/w", host: "github.com", scope: "acme/web" };
      const result = yield* api.listTemplates!(input);
      expect(encodeTemplateList(result)).toEqual(result);
      expect(result.blankIssuesEnabled).toBe(false);
      expect(result.templates).toHaveLength(1);
      expect(result.templates[0]).toMatchObject({
        key: "bug_report.yml",
        name: "Bug report",
        about: "Report broken behavior.",
        title: "[Bug]: ",
        labels: ["bug", "needs-triage"],
        assignees: ["octocat", "theo"],
      });
      expect(result.templates[0]?.body).toBe(`Search existing issues first.

### Before submitting

- [ ] I searched existing issues. (required)

### Area

Which part is affected?

Required.

Choose one:

- Web
- Server (default)

### Steps to reproduce

Example:
> Start the app.

### Version

main

### Supporting files

Redact secrets before uploading.`);
      config.isTruncated = true;
      expect(yield* Effect.flip(api.listTemplates!(input))).toMatchObject({
        reason: "failed",
        detail: "GitHub returned incomplete issue template contents.",
      });
    }),
  );

  it.effect("accepts YAML scalars and null optional keys in issue forms and config", () =>
    Effect.gen(function* () {
      const blob = (text: string) => ({ __typename: "Blob", isTruncated: false, text });
      const config = blob("blank_issues_enabled:\n");
      const form = `name: Runtime bug
description: Report a runtime bug.
title:
labels: [bug, 2.5]
assignees:
body:
  - { type: dropdown, id: , attributes: { label: Node, description: , options: [20, 3.11, false], default: 0, multiple: }, validations: { required: } }
  - { type: checkboxes, attributes: { label: Flags, options: [{ label: 20, required: true }, { label: false, required: }] } }
  - { type: input, attributes: { label: Count, placeholder: 1.5, value: 0, render: } }
  - { type: textarea, attributes: , validations: }`;
      const nonFinite =
        "name: Bad\ndescription: Bad\nbody: [{ type: input, attributes: { value: .nan } }]";
      const nullOption =
        "name: Bad\ndescription: Bad\nbody: [{ type: dropdown, attributes: { options: [20, null] } }]";
      const api = yield* tracker(() => {}, {
        issueTemplates: [],
        templateDirectory: {
          __typename: "Tree",
          entries: [
            { name: "config.yml", object: config },
            { name: "scalars.yml", object: blob(form) },
            { name: "non_finite.yml", object: blob(nonFinite) },
            { name: "null_option.yml", object: blob(nullOption) },
          ],
        },
      });
      const input = { cwd: "/w", host: "github.com", scope: "acme/web" };
      const result = yield* api.listTemplates!(input);
      expect(result).toEqual({
        blankIssuesEnabled: true,
        templates: [
          {
            key: "scalars.yml",
            name: "Runtime bug",
            about: "Report a runtime bug.",
            title: "",
            labels: ["bug", "2.5"],
            assignees: [],
            body: "### Node\n\nChoose one:\n\n- 20 (default)\n- 3.11\n- false\n\n### Flags\n\n- [ ] 20 (required)\n- [ ] false\n\n### Count\n\nExample:\n> 1.5\n\n0\n\n### textarea",
          },
        ],
      });
      config.text = 'blank_issues_enabled: "yes"\n';
      expect(yield* Effect.flip(api.listTemplates!(input))).toMatchObject({ reason: "failed" });
    }),
  );

  it.effect("maps a detail read to the neutral issue shape", () =>
    Effect.gen(function* () {
      const seen: unknown[] = [];
      const api = yield* tracker((variables) => {
        seen.push(variables);
      });
      const issue = yield* api.getIssue({
        cwd: "/w",
        host: "github.com",
        scope: "acme/web",
        key: "42",
      });
      expect(seen).toEqual([
        { owner: "acme", name: "web", number: 42 },
        {
          owner: "acme",
          name: "web",
          number: 42,
          labelsCursor: "labels-next",
          assigneesCursor: null,
          closingPullRequestsCursor: "links-next",
          withLabels: true,
          withAssignees: false,
          withClosingPullRequests: true,
        },
      ]);
      expect(issue).toMatchObject({
        key: "42",
        displayKey: "#42",
        title: "Composer loses focus",
        body: "Typing in the composer drops focus after a paste.",
        state: { category: "closed", name: "Duplicate", closeReason: "duplicate" },
        states: [
          { category: "open", name: "Open" },
          { category: "closed", name: "Completed", closeReason: "completed" },
          { category: "closed", name: "Not planned", closeReason: "not-planned" },
          { category: "closed", name: "Duplicate", closeReason: "duplicate" },
        ],
        author: {
          login: "octocat",
          name: "Octo Cat",
          avatarUrl: "https://avatars/octocat",
        },
        assignees: [{ login: "theo" }],
        labels: [
          { name: "bug", color: "d73a4a" },
          { name: "needs repro", color: "ffffff" },
        ],
        commentCount: 3,
        viewer: "julius",
        // Triage may label, assign, close and reopen; `viewerCanUpdate: false` withholds edits.
        viewerPermissions: {
          setState: true,
          edit: false,
          labels: true,
          assignees: true,
          comment: true,
        },
        commentsCursor: "Y3Vyc29y",
      });
      // The viewer is left out of `actors` and shown as "You"; an empty group is dropped.
      expect(issue.comments[0]?.reactions).toEqual([
        { content: "thumbs-up", count: 2, actors: ["theo"], viewerHasReacted: true },
      ]);
      // The closing reference wins over the cross-reference sighting of the same pull request.
      expect(issue.linkedPullRequests).toEqual([
        {
          repository: "acme/web",
          number: 50,
          title: "fix(web): keep composer focus",
          url: "https://github.com/acme/web/pull/50",
          state: "merged",
          isDraft: false,
          closesIssue: true,
        },
        // A closing reference past the first page, with no timeline sighting, still shows.
        {
          repository: "acme/web",
          number: 61,
          title: "fix(web): restore focus after paste",
          url: "https://github.com/acme/web/pull/61",
          state: "open",
          isDraft: true,
          closesIssue: true,
        },
      ]);
      // An event kind this page has no vocabulary for is dropped rather than guessed at.
      expect(issue.events.map((event) => [event.kind, event.detail])).toEqual([
        ["labeled", "bug"],
        ["referenced", "acme/web#50"],
        ["closed", null],
      ]);
      // A cross-reference keeps what a surface needs to open its source, not only a label.
      expect(issue.events.find((event) => event.kind === "referenced")).toMatchObject({
        reference: {
          repository: "acme/web",
          number: 50,
          kind: "pull-request",
          url: "https://github.com/acme/web/pull/50",
        },
      });
    }),
  );
});

/** Answers every alias of one batched read; `node` null is an issue GitHub cannot find. */
const forbidden = Symbol("forbidden");

function pendencyTracker(
  node: (number: number) => unknown,
  refusedField: (number: number) => ReadonlyArray<string | number> | null = () => null,
) {
  const queries: string[] = [];
  const http = HttpClient.make((request) => {
    if (request.body._tag !== "Uint8Array") return Effect.die("Expected a GraphQL JSON request.");
    const { query, variables } = decodeVariables(new TextDecoder().decode(request.body.body));
    queries.push(query);
    const data: Record<string, unknown> = {};
    const errors: unknown[] = [];
    for (const [name, value] of Object.entries(variables)) {
      const prefix = /^(_\d+_)number$/.exec(name)?.[1];
      if (prefix === undefined) continue;
      const found = node(Number(value));
      data[`${prefix}repository`] = { issue: found };
      const refused = refusedField(Number(value));
      if (refused !== null) {
        errors.push({
          type: "FORBIDDEN",
          path: [`${prefix}repository`, "issue", ...refused],
          message: "Resource not accessible by personal access token",
        });
      }
      if (found === forbidden) {
        data[`${prefix}repository`] = { issue: null };
        errors.push({
          type: "FORBIDDEN",
          path: [`${prefix}repository`, "issue", "closedByPullRequestsReferences", "nodes", 0],
          message: "Resource protected by organization SAML enforcement.",
        });
      }
      if (found === null) {
        errors.push({
          type: "NOT_FOUND",
          path: [`${prefix}repository`, "issue"],
          message: "Could not resolve to an Issue.",
        });
      }
    }
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify(errors.length === 0 ? { data } : { data, errors }), {
          headers: { "content-type": "application/json" },
        }),
      ),
    );
  });
  return { queries, api: GitHubIssueTracker.make.pipe(Effect.provide(transport(http))) };
}

const linked = (number: number, facts: Record<string, unknown> = {}) => ({
  number,
  url: `https://github.com/acme/web/pull/${number}`,
  state: "OPEN",
  isDraft: false,
  updatedAt: "2026-07-01T00:00:00Z",
  mergeable: "MERGEABLE",
  reviewDecision: null,
  repository: { nameWithOwner: "acme/web" },
  reviewRequests: { totalCount: 0 },
  baseRef: protectedBy(),
  commits: rollup("SUCCESS"),
  ...facts,
});

/** A base branch whose ruleset and classic protection require the named checks. */
const protectedBy = (ruleset: string[] = [], classic: string[] = [], hasNextPage = false) => ({
  refUpdateRule: { requiredStatusCheckContexts: classic },
  branchProtectionRule: null,
  rules: {
    pageInfo: { hasNextPage },
    nodes: [
      {
        type: "REQUIRED_STATUS_CHECKS",
        parameters: {
          __typename: "RequiredStatusChecksParameters",
          requiredStatusChecks: ruleset.map((context) => ({ context })),
        },
      },
    ],
  },
});

const rollup = (state: string, contexts: ReadonlyArray<unknown> = []) => ({
  nodes: [
    {
      commit: {
        statusCheckRollup: {
          state,
          contexts: { pageInfo: { hasNextPage: false }, nodes: contexts },
        },
      },
    },
  ],
});

const run = (name: string, conclusion: string | null, completedAt = "2026-07-01T00:00:00Z") => ({
  __typename: "CheckRun",
  name,
  status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
  conclusion,
  completedAt: conclusion === null ? null : completedAt,
  checkSuite: { workflowRun: null },
});

const status = (context: string, state: string) => ({
  __typename: "StatusContext",
  context,
  state,
});

describe("GitHubIssueTracker linked pull requests", () => {
  const target = { cwd: "/w", host: "github.com", scope: "acme/web" };

  it.effect("#754/AC-4 reads a full batch of issues and their pull requests in one request", () =>
    Effect.gen(function* () {
      const test = pendencyTracker(() => ({
        closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes: [linked(1)] },
      }));
      const api = yield* test.api;
      const keys = Array.from({ length: 64 }, (_, at) => String(at + 1));
      const read = yield* api.getIssuePullRequests!({ ...target, keys });
      expect(test.queries).toHaveLength(1);
      expect(read.map((entry) => entry.key)).toEqual(keys);
    }),
  );

  it.effect("#754 keeps the readable issues when GitHub refuses one of the batch", () =>
    Effect.gen(function* () {
      const test = pendencyTracker((number) =>
        number === 2
          ? forbidden
          : { closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes: [] } },
      );
      const api = yield* test.api;
      const read = yield* api.getIssuePullRequests!({ ...target, keys: ["1", "2", "3"] });
      expect(read.map((entry) => entry.key)).toEqual(["1", "3"]);
    }),
  );

  it.effect("#754/AC-1 decodes the facts that say whose move a pull request is", () =>
    Effect.gen(function* () {
      const nodes = [
        linked(1, {
          isDraft: true,
          mergeable: "CONFLICTING",
          reviewDecision: "REVIEW_REQUIRED",
          baseRef: protectedBy(["Check"]),
          commits: rollup("PENDING", [run("Check", null)]),
        }),
        linked(2, {
          reviewDecision: "CHANGES_REQUESTED",
          reviewRequests: { totalCount: 1 },
          baseRef: protectedBy(["Check"]),
          commits: rollup("FAILURE", [run("Check", "FAILURE")]),
        }),
        // Only an optional check fails.
        linked(3, {
          reviewDecision: "APPROVED",
          commits: rollup("FAILURE"),
        }),
        linked(4, { commits: { nodes: [{ commit: { statusCheckRollup: null } }] } }),
        linked(5, { state: "MERGED" }),
      ];
      const test = pendencyTracker((number) =>
        number === 2
          ? null
          : {
              closedByPullRequestsReferences: {
                pageInfo: { hasNextPage: number === 3 },
                nodes: number === 1 ? nodes : [],
              },
            },
      );
      const api = yield* test.api;
      const read = yield* api.getIssuePullRequests!({ ...target, keys: ["1", "2", "3", "x"] });
      expect(read.map(({ key, truncated }) => [key, truncated])).toEqual([
        ["1", false],
        ["3", true],
      ]);
      expect(
        read[0]?.pullRequests.map((pullRequest) => [
          pullRequest.number,
          pullRequest.isDraft,
          pullRequest.hasConflicts,
          pullRequest.reviewDecision,
          pullRequest.reviewRequested,
          pullRequest.checks,
        ]),
      ).toEqual([
        [1, true, true, "review-required", false, "pending"],
        [2, false, false, "changes-requested", true, "failing"],
        [3, false, false, "approved", false, "passing"],
        [4, false, false, null, false, null],
      ]);
    }),
  );

  it.effect("#754/AC-1 reads as failing only what a required check fails", () =>
    Effect.gen(function* () {
      const required = protectedBy(["Check"], ["verdict"]);
      const green = [run("Check", "SUCCESS"), status("verdict", "SUCCESS")];
      const cases = [
        // Blocked on the missing review, with only an optional check failing.
        [required, rollup("FAILURE", [...green, run("lint", "FAILURE")]), "passing"],
        [
          required,
          rollup("FAILURE", [run("Check", "SKIPPED"), status("verdict", "ERROR")]),
          "failing",
        ],
        // The later run of a rerun wins, whatever order the rollup lists them in.
        [
          required,
          rollup("FAILURE", [
            run("Check", "NEUTRAL", "2026-07-02T00:00:00Z"),
            run("Check", "FAILURE"),
            status("verdict", "SUCCESS"),
          ]),
          "passing",
        ],
        [required, rollup("SUCCESS", [run("Check", "SUCCESS")]), "pending"],
        [required, { nodes: [{ commit: { statusCheckRollup: null } }] }, "pending"],
        [protectedBy(), rollup("PENDING", [run("lint", null)]), "passing"],
      ] as const;
      const test = pendencyTracker(() => ({
        closedByPullRequestsReferences: {
          pageInfo: { hasNextPage: false },
          nodes: cases.map(([baseRef, commits], at) =>
            linked(at + 1, {
              baseRef,
              commits,
              reviewDecision: "REVIEW_REQUIRED",
            }),
          ),
        },
      }));
      const api = yield* test.api;
      const [read] = yield* api.getIssuePullRequests!({ ...target, keys: ["1"] });
      expect(read?.pullRequests.map((pullRequest) => pullRequest.checks)).toEqual(
        cases.map(([, , checks]) => checks),
      );
    }),
  );

  it.effect("#754 reads a classic required check that does not bind the viewer as failing", () =>
    Effect.gen(function* () {
      const baseRef = {
        ...protectedBy(),
        branchProtectionRule: {
          requiresStatusChecks: true,
          requiredStatusCheckContexts: ["Check"],
        },
      };
      const test = pendencyTracker(() => ({
        closedByPullRequestsReferences: {
          pageInfo: { hasNextPage: false },
          nodes: [linked(1, { baseRef, commits: rollup("FAILURE", [run("Check", "FAILURE")]) })],
        },
      }));
      const api = yield* test.api;
      const [read] = yield* api.getIssuePullRequests!({ ...target, keys: ["1"] });
      expect(read?.pullRequests.map((pullRequest) => pullRequest.checks)).toEqual(["failing"]);
    }),
  );

  it.effect("#754 keeps the row when GitHub refuses the branch protection rule", () =>
    Effect.gen(function* () {
      const test = pendencyTracker(
        () => ({
          closedByPullRequestsReferences: {
            pageInfo: { hasNextPage: false },
            nodes: [linked(1)],
          },
        }),
        (number) =>
          number === 2
            ? ["closedByPullRequestsReferences", "nodes", 0, "baseRef", "branchProtectionRule"]
            : null,
      );
      const api = yield* test.api;
      const read = yield* api.getIssuePullRequests!({ ...target, keys: ["1", "2"] });
      expect(read.map((entry) => [entry.key, entry.pullRequests.length])).toEqual([
        ["1", 1],
        ["2", 1],
      ]);
    }),
  );

  it.effect("#754/AC-1 claims no unseen required failure when the required set is cut short", () =>
    Effect.gen(function* () {
      const failed = rollup("FAILURE", [run("lint", "FAILURE")]);
      const nodes = [
        linked(1, { baseRef: null, commits: failed }),
        linked(2, { baseRef: protectedBy([], [], true), commits: failed }),
        // A required failure that was read still counts.
        linked(3, { baseRef: protectedBy(["lint"], [], true), commits: failed }),
        // A required workflow names no check, so a failure it might cover is not claimed.
        linked(4, {
          baseRef: {
            ...protectedBy(),
            rules: {
              pageInfo: { hasNextPage: false },
              nodes: [{ type: "WORKFLOWS", parameters: { __typename: "WorkflowsParameters" } }],
            },
          },
          commits: failed,
        }),
      ];
      const test = pendencyTracker(() => ({
        closedByPullRequestsReferences: { pageInfo: { hasNextPage: false }, nodes },
      }));
      const api = yield* test.api;
      const [read] = yield* api.getIssuePullRequests!({ ...target, keys: ["1"] });
      expect(read?.pullRequests.map((pullRequest) => pullRequest.checks)).toEqual([
        "passing",
        "passing",
        "failing",
        "passing",
      ]);
    }),
  );
});
