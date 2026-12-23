import { SourceControlProviderKind } from "@t3tools/contracts";
import {
  SourceControlRestReadError,
  type SourceControlRestPage,
} from "@t3tools/source-control-core/server/driver";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as SourceControlDrivers from "../sourceControl/builtInDrivers.ts";

const API_MAX_BYTES = 100_000;
const PAGE_SIZE = 100;

export interface RepositoryTarget {
  readonly host: string;
  /** `owner/name`. */
  readonly repository: string;
}

const Envelope = Schema.fromJsonString(
  Schema.Struct({
    body: Schema.String,
    nextPage: Schema.NullOr(Schema.Int),
    truncated: Schema.Boolean,
  }),
);
type Page = typeof Envelope.Type;
const encodeEnvelope = Schema.encodeSync(Envelope);
const decodeEnvelope = Schema.decodeEffect(Envelope);
const decodeStoredEnvelope = Schema.decodeOption(Envelope);

const Repository = Schema.fromJsonString(
  Schema.Struct({
    full_name: Schema.String,
    default_branch: Schema.String,
    visibility: Schema.optional(Schema.String),
    private: Schema.Boolean,
    allow_merge_commit: Schema.optional(Schema.Boolean),
    allow_squash_merge: Schema.optional(Schema.Boolean),
    allow_rebase_merge: Schema.optional(Schema.Boolean),
    permissions: Schema.optional(
      Schema.Struct({
        admin: Schema.optional(Schema.Boolean),
        maintain: Schema.optional(Schema.Boolean),
        push: Schema.optional(Schema.Boolean),
        triage: Schema.optional(Schema.Boolean),
        pull: Schema.optional(Schema.Boolean),
      }),
    ),
  }),
);

const WorkflowRuns = Schema.fromJsonString(
  Schema.Struct({
    workflow_runs: Schema.Array(
      Schema.Struct({
        name: Schema.NullOr(Schema.String),
        status: Schema.NullOr(Schema.String),
        conclusion: Schema.NullOr(Schema.String),
        head_sha: Schema.String,
        html_url: Schema.String,
      }),
    ),
  }),
);

const IssueRow = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
  state: Schema.String,
  html_url: Schema.String,
});
const Issue = Schema.fromJsonString(IssueRow);
const Issues = Schema.fromJsonString(Schema.Array(IssueRow));
const Timeline = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      event: Schema.optional(Schema.String),
      source: Schema.optional(
        Schema.Struct({
          issue: Schema.optional(
            Schema.Struct({
              ...IssueRow.fields,
              pull_request: Schema.optional(Schema.Struct({})),
            }),
          ),
        }),
      ),
    }),
  ),
);

const decodeRepository = Schema.decodeOption(Repository);
const decodeWorkflowRuns = Schema.decodeOption(WorkflowRuns);
const decodeIssue = Schema.decodeOption(Issue);
const decodeIssues = Schema.decodeOption(Issues);
const decodeTimeline = Schema.decodeOption(Timeline);

const toIssue = (row: typeof IssueRow.Type) => ({
  number: row.number,
  title: row.title,
  state: row.state,
  url: row.html_url,
});

const repoPath = (target: RepositoryTarget) =>
  `repos/${target.repository.split("/").map(encodeURIComponent).join("/")}`;

/** Every cached read of a repository shares this scope, so one write drops them all. */
const scopeOf = (target: RepositoryTarget) =>
  `github:${target.host}/${target.repository}`.toLowerCase();

export const make = Effect.gen(function* () {
  const drivers = yield* SourceControlDrivers.SourceControlDrivers;
  const cache = yield* PullRequestReadCache.PullRequestReadCache;

  const reads = Effect.fn("GitHubReads.reads")(function* (host: string) {
    const driver = yield* drivers.get(SourceControlProviderKind.make("github"));
    if (driver === null || driver.restReads === undefined) {
      return yield* new SourceControlRestReadError({
        host,
        reason: "failed",
        detail: "This server has no GitHub access.",
      });
    }
    return driver.restReads;
  });

  const read = Effect.fn("GitHubReads.read")(function* (input: {
    readonly host: string;
    readonly repository: string | null;
    readonly operation: string;
    readonly path: string;
    readonly timeToLive: (page: Page) => Duration.Duration;
    readonly maxResponseBytes?: number;
  }) {
    const api = yield* reads(input.host);
    const credential = yield* api.credentialScope(input.host, input.repository);
    const lookup = (etag: string | null) =>
      api
        .get({
          host: input.host,
          repository: input.repository,
          path: input.path,
          ...(etag === null ? {} : { ifNoneMatch: etag }),
          ...(input.maxResponseBytes === undefined
            ? {}
            : { maxResponseBytes: input.maxResponseBytes }),
        })
        .pipe(
          Effect.map((page: SourceControlRestPage) => ({
            etag: page.etag,
            payload: page.notModified
              ? null
              : encodeEnvelope({
                  body: page.body,
                  nextPage: page.nextPage,
                  truncated: page.truncated,
                }),
          })),
        );
    const decode = (payload: string) =>
      decodeEnvelope(payload).pipe(Effect.mapError(() => unreadable(input.host)));
    // With no credential there is nothing to keep one reader's answers from another by.
    if (credential === "") {
      return yield* lookup(null).pipe(Effect.flatMap(({ payload }) => decode(payload ?? "")));
    }
    const payload = yield* cache.revalidated({
      // Host names ignore case; paths and query values do not.
      key: [input.host.toLowerCase(), credential, input.operation, input.path].join("\0"),
      scopes:
        input.repository === null ? [] : [scopeOf({ ...input, repository: input.repository })],
      timeToLive: (stored) =>
        Option.match(decodeStoredEnvelope(stored), {
          onNone: () => Duration.zero,
          onSome: input.timeToLive,
        }),
      lookup,
    });
    return yield* decode(payload);
  });

  const unreadable = (host: string) =>
    new SourceControlRestReadError({
      host,
      reason: "failed",
      detail: "GitHub's answer could not be read.",
    });

  const readJson = <A>(
    decode: (body: string) => Option.Option<A>,
    input: Parameters<typeof read>[0],
  ) =>
    read(input).pipe(
      Effect.flatMap((page) =>
        Option.match(decode(page.body), {
          onNone: () => Effect.fail(unreadable(input.host)),
          onSome: (value) => Effect.succeed({ value, nextPage: page.nextPage }),
        }),
      ),
    );

  const repository = Effect.fn("GitHubReads.repository")(function* (target: RepositoryTarget) {
    const { value } = yield* readJson(decodeRepository, {
      ...target,
      operation: "repository",
      path: repoPath(target),
      timeToLive: () => Duration.minutes(10),
    });
    const permissions = value.permissions ?? {};
    return {
      repository: value.full_name,
      defaultBranch: value.default_branch,
      visibility: value.visibility ?? (value.private ? "private" : "public"),
      // GitHub names these only to a viewer who may merge.
      mergeMethods: [
        ...(value.allow_merge_commit === true ? ["merge" as const] : []),
        ...(value.allow_squash_merge === true ? ["squash" as const] : []),
        ...(value.allow_rebase_merge === true ? ["rebase" as const] : []),
      ],
      viewerPermission:
        (["admin", "maintain", "push", "triage", "pull"] as const).find(
          (name) => permissions[name] === true,
        ) ?? null,
    };
  });

  const ciRuns = Effect.fn("GitHubReads.ciRuns")(function* (
    target: RepositoryTarget,
    options: { readonly branch?: string | undefined; readonly limit: number },
  ) {
    const branch = options.branch ?? (yield* repository(target)).defaultBranch;
    const query = new URLSearchParams({ branch, per_page: String(options.limit) });
    const { value } = yield* readJson(decodeWorkflowRuns, {
      ...target,
      operation: "ciRuns",
      path: `${repoPath(target)}/actions/runs?${query}`,
      timeToLive: (page) =>
        Option.exists(decodeWorkflowRuns(page.body), ({ workflow_runs }) =>
          workflow_runs.every((run) => run.status === "completed"),
        )
          ? Duration.minutes(5)
          : Duration.seconds(30),
    });
    return {
      branch,
      runs: value.workflow_runs.map((run) => ({
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        headSha: run.head_sha,
        url: run.html_url,
      })),
    };
  });

  const issueRelations = Effect.fn("GitHubReads.issueRelations")(function* (
    target: RepositoryTarget,
    number: number,
  ) {
    const related = <A>(decode: (body: string) => Option.Option<A>, suffix: string) =>
      readJson(decode, {
        ...target,
        operation: "issueRelations",
        path: `${repoPath(target)}/issues/${number}${suffix}`,
        timeToLive: () => Duration.seconds(60),
      });
    const relations = yield* Effect.all(
      {
        // A missing issue fails here, so a 404 from `parent` below only means it has none.
        subIssues: related(decodeIssues, `/sub_issues?per_page=${PAGE_SIZE}`),
        timeline: related(decodeTimeline, `/timeline?per_page=${PAGE_SIZE}`),
      },
      { concurrency: 2 },
    );
    const parent = yield* related(decodeIssue, "/parent").pipe(
      Effect.map(({ value }) => toIssue(value)),
      Effect.catchIf(
        (error) => error.reason === "not-found",
        () => Effect.succeed(null),
      ),
    );
    const linked = new Map(
      relations.timeline.value.flatMap((event) => {
        const issue = event.event === "cross-referenced" ? event.source?.issue : undefined;
        return issue?.pull_request === undefined ? [] : [[issue.html_url, toIssue(issue)] as const];
      }),
    );
    return {
      parent,
      subIssues: relations.subIssues.value.map(toIssue),
      linkedPullRequests: [...linked.values()],
      truncated: relations.subIssues.nextPage !== null || relations.timeline.nextPage !== null,
    };
  });

  const api = Effect.fn("GitHubReads.api")(function* (input: {
    readonly host: string;
    readonly repository: string | null;
    readonly path: string;
    readonly query: Readonly<Record<string, string>>;
  }) {
    const query = new URLSearchParams(Object.entries(input.query).toSorted()).toString();
    // The path only: a query value can hold what a person searched for.
    yield* Effect.logInfo("github_api_read", { host: input.host, path: `/${input.path}` });
    const driver = yield* drivers.get(SourceControlProviderKind.make("github"));
    yield* driver?.usage?.recordPath(`/${input.path}`) ?? Effect.void;
    return yield* read({
      host: input.host,
      repository: input.repository,
      operation: "api",
      path: query === "" ? input.path : `${input.path}?${query}`,
      maxResponseBytes: API_MAX_BYTES,
      timeToLive: () => Duration.seconds(60),
    });
  });

  /** Called after a write, so the next read of the repository sees it. */
  const forget = (target: RepositoryTarget) => cache.invalidate(scopeOf(target));

  return { repository, ciRuns, issueRelations, api, forget };
});
