/**
 * Ahrena's GitHub read tools over the shell simulator. Each GitHub request they make is the `gh`
 * command that asks the same thing, so shell mocks apply and both answers agree. The shaping is
 * the server's own.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";

import {
  allowedApiPath,
  GitHubApiPathRefusedError,
} from "../../apps/server/src/githubReads/apiPath.ts";
import * as GitHubReads from "../../apps/server/src/githubReads/GitHubReads.ts";
import { diffOfPath, diffPage } from "../../apps/server/src/mcp/toolkits/pullRequests/diffPage.ts";
import * as PullRequestReadCache from "../../apps/server/src/pullRequest/PullRequestReadCache.ts";
import * as SourceControlDrivers from "../../apps/server/src/sourceControl/builtInDrivers.ts";
import {
  SourceControlRestReadError,
  type SourceControlDriverInstance,
} from "../../packages/source-control-core/src/server/driver.ts";

type Input = Readonly<Record<string, unknown>>;
/** Runs one command on the simulated machine and returns what it prints. */
type Shell<R> = (command: string) => Effect.Effect<string, never, R>;

const HOST = "github.com";
const FAILED = /^Exit code [1-9]/;
const Runs = Schema.fromJsonString(
  Schema.StructWithRest(
    Schema.Struct({
      workflow_runs: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
);
const decodeRuns = Schema.decodeOption(Runs);
const encodeRuns = Schema.encodeSync(Runs);

/**
 * GitHub always sends a run's `html_url`, which follows from its id. The simulator often leaves it
 * out, and the server's decoder needs it.
 */
const withRunUrls = (path: string, body: string) => {
  const repository = /^repos\/([^/]+\/[^/]+)\/actions\/runs(?:\?|$)/.exec(path)?.[1];
  if (repository === undefined) return body;
  return Option.match(decodeRuns(body), {
    onNone: () => body,
    onSome: (reply) =>
      encodeRuns({
        ...reply,
        workflow_runs: reply.workflow_runs.map((run) => ({
          html_url: `https://${HOST}/${repository}/actions/runs/${String(run.id)}`,
          ...run,
        })),
      }),
  });
};

const restReadsOver = <R>(shell: Shell<R>, context: Context.Context<R>) =>
  ({
    // No credential, so nothing is cached and every read reaches the simulated machine.
    credentialScope: () => Effect.succeed(""),
    get: ({ path }) =>
      shell(`gh api '${path}'`).pipe(
        Effect.provide(context),
        Effect.flatMap((body) =>
          FAILED.test(body)
            ? Effect.fail(
                new SourceControlRestReadError({
                  host: HOST,
                  reason: body.includes("404") ? "not-found" : "failed",
                  detail: body,
                }),
              )
            : Effect.succeed({
                notModified: false,
                // The simulator sometimes closes its reply with a stray tag, which is not JSON.
                body: withRunUrls(path, body.replace(/<\/output>\s*$/, "")),
                etag: null,
                nextPage: null,
                truncated: false,
              }),
        ),
      ),
  }) satisfies NonNullable<SourceControlDriverInstance["restReads"]>;

/** `repository_read`, `ci_runs`, `issue_relations` and `github_api_read`, as Ahrena answers them. */
export const readGitHub = Effect.fn("evaluateMcpToolUse.readGitHub")(
  function* <R>(name: string, input: Input, ownRepository: string, shell: Shell<R>) {
    const context = yield* Effect.context<R>();
    const reads = yield* GitHubReads.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(SourceControlDrivers.SourceControlDrivers)({
            kinds: [],
            loaded: () => [],
            get: () =>
              Effect.succeed({
                restReads: restReadsOver(shell, context),
              } as unknown as SourceControlDriverInstance),
          }),
          Layer.mock(PullRequestReadCache.PullRequestReadCache)({}),
        ),
      ),
    );
    const repository = typeof input.repository === "string" ? input.repository : ownRepository;
    const target = { host: HOST, repository };
    switch (name) {
      case "repository_read":
        return yield* reads.repository(target);
      case "ci_runs":
        return {
          repository,
          ...(yield* reads.ciRuns(target, {
            branch: typeof input.branch === "string" ? input.branch : undefined,
            limit: typeof input.limit === "number" ? input.limit : 20,
          })),
        };
      case "issue_relations":
        return { repository, ...(yield* reads.issueRelations(target, Number(input.number))) };
      default: {
        const allowed = allowedApiPath(String(input.path));
        if (allowed === null) return yield* new GitHubApiPathRefusedError();
        const query = (input.query ?? {}) as Readonly<Record<string, string>>;
        return yield* reads.api({ host: HOST, ...allowed, query });
      }
    }
  },
  Effect.match({
    onFailure: (error) => ({ text: error.message, isError: true }),
    onSuccess: (value) => ({ text: JSON.stringify(value), isError: false }),
  }),
  // The API read logs each path it is asked for.
  Effect.provideService(References.MinimumLogLevel, "Error"),
);

export const GITHUB_READ_TOOLS: ReadonlySet<string> = new Set([
  "repository_read",
  "ci_runs",
  "issue_relations",
  "github_api_read",
]);

/** `pull_request_diff` over `gh pr diff`, filtered and paged as Ahrena does. */
export const readPullRequestDiff = <R>(
  input: Input,
  target: { readonly number: number; readonly repository: string },
  shell: Shell<R>,
) =>
  shell(`gh pr diff ${target.number} --repo ${target.repository}`).pipe(
    Effect.map((output) => {
      if (FAILED.test(output)) return { text: output, isError: true };
      const patch = typeof input.path === "string" ? diffOfPath(output, input.path) : output;
      const offset = Number(/^(\d+)@/.exec(String(input.cursor))?.[1] ?? 0);
      const page = diffPage(patch, offset);
      const value = {
        ...target,
        diff: page.text,
        nextCursor: page.nextOffset === null ? null : `${page.nextOffset}@`,
        omitted: [],
        truncated: false,
      };
      return { text: JSON.stringify(value), isError: false };
    }),
  );
