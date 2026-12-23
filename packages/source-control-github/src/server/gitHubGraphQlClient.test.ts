import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { HttpClient, HttpClientResponse, type HttpClientRequest } from "effect/http";
import { GraphQLClient, GraphQLGroup, GraphQLResolver } from "effect/graphql";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsFailure } from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";

import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import { PullRequestBatchesGraphQLGroup } from "./pullRequestBatches.graphql.ts";
import { AddReaction } from "./pullRequestMutations.graphql.ts";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubUsage from "./gitHubUsage.ts";
import { Spender } from "@t3tools/source-control-core/server/SourceControlUsage";
import { ThreadId } from "@t3tools/contracts";

const appSignedOut = Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
  enabled: false,
  token: () => Effect.succeedNone,
  invalidate: () => Effect.void,
});

const NOW = Date.parse("2026-10-05T12:00:00.000Z");

function harness(
  respond: (request: HttpClientRequest.HttpClientRequest) => Response,
  options?: {
    readonly appToken?: string;
    readonly account?: string;
    readonly saved?: string;
    readonly ruled?: boolean;
  },
) {
  const requests: Array<HttpClientRequest.HttpClientRequest> = [];
  let invalidations = 0;
  const services = Layer.mergeAll(
    Layer.succeed(GitHubCredentials.GitHubCredentials, {
      get: (host) =>
        Effect.succeed({
          host,
          token: Redacted.make("secret"),
          source: "gh" as const,
          ...(options?.account === undefined ? {} : { account: options.account }),
          fingerprint: `${host}:secret`,
          ...(options?.ruled === true ? { ruled: true } : {}),
        }),
      saved: (host) =>
        options?.saved === undefined
          ? Effect.succeedNone
          : Effect.succeedSome({
              host,
              token: Redacted.make(options.saved),
              source: "settings" as const,
              fingerprint: `${host}:${options.saved}`,
            }),
      hasAccountRule: () => Effect.succeed(options?.ruled === true),
      fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
      invalidate: () =>
        Effect.sync(() => {
          invalidations++;
        }),
    }),
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) => {
        requests.push(request);
        return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)));
      }),
    ),
    GitHubQuota.layer,
    SourceControlRateLimit.layer,
    options?.appToken === undefined
      ? appSignedOut
      : Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
          enabled: true,
          token: () => Effect.succeedSome(options.appToken ?? ""),
          invalidate: () => Effect.void,
        }),
  );
  const layer = GitHubRest.layer.pipe(Layer.provideMerge(services));
  return { layer, requests, invalidations: () => invalidations };
}

const json = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });

const makeStatsLookup = Effect.gen(function* () {
  const client = yield* GraphQLClient.make(
    PullRequestBatchesGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
  ).pipe(Effect.provide(GitHubGraphQlClient.layer));
  const resolver = GraphQLResolver.aliased(client.PullRequestStats, {
    batchKey: GitHubGraphQlClient.batchKey,
  });
  return (host: string, number = 7) =>
    GraphQLResolver.request({ owner: "acme", name: "web", number }, resolver).pipe(
      Effect.provideService(GitHubGraphQlClient.GitHubGraphQlTarget, { host, operation: "stats" }),
    );
});

const readStats = (host: string, number?: number) =>
  Effect.flatMap(makeStatsLookup, (lookup) => lookup(host, number));

const stats = { additions: 3, deletions: 1 };
const resetAt = NOW + 600_000;
const exhausted = (resource: string) => ({
  "x-ratelimit-resource": resource,
  "x-ratelimit-limit": "10000",
  "x-ratelimit-remaining": "0",
  "x-ratelimit-reset": String(resetAt / 1000),
});

describe("GitHubGraphQlAuth", () => {
  it.effect("asks again with the user's own credential when the app token gets NOT_FOUND", () => {
    const { layer, requests } = harness(
      (request) =>
        request.headers["authorization"] === "Bearer app-token"
          ? json({
              data: { _0_repository: null },
              errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }],
            })
          : json({ data: { _0_repository: { pullRequest: stats } } }),
      { appToken: "app-token" },
    );
    return Effect.gen(function* () {
      expect(yield* readStats("github.com")).toEqual({ repository: { pullRequest: stats } });
      expect(requests.map((request) => request.headers["authorization"])).toEqual([
        "Bearer app-token",
        "Bearer secret",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "sends each host's lookups to its own endpoint with its token, never in one batch",
    () => {
      const { layer, requests } = harness(() =>
        json({ data: { _0_repository: { pullRequest: stats } } }),
      );
      return Effect.gen(function* () {
        const lookup = yield* makeStatsLookup;
        yield* Effect.all([lookup("github.com"), lookup("github.acme.test")], {
          concurrency: "unbounded",
        });
        expect(requests.map((request) => request.url).toSorted()).toEqual([
          "https://api.github.com/graphql",
          "https://github.acme.test/api/graphql",
        ]);
        expect(requests[0]?.headers["authorization"]).toBe("Bearer secret");
        expect(requests[0]?.headers["x-github-api-version"]).toBe("2022-11-28");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "never batches a lookup that forbids credential fallback with one that allows it",
    () => {
      const { layer, requests } = harness(() =>
        json({
          data: {
            _0_repository: { pullRequest: stats },
            _1_repository: { pullRequest: stats },
          },
        }),
      );
      return Effect.gen(function* () {
        const lookup = yield* makeStatsLookup;
        yield* Effect.all(
          [
            lookup("github.com", 1),
            lookup("github.com", 2).pipe(
              Effect.provideService(SourceControlRateLimit.CredentialFallback, false),
            ),
          ],
          { concurrency: "unbounded" },
        );
        expect(requests).toHaveLength(2);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "batches a repository's lookups only with lookups read as the same account, which a rule picks over the app",
    () => {
      const requests: Array<HttpClientRequest.HttpClientRequest> = [];
      const layer = GitHubRest.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            Layer.succeed(GitHubCredentials.GitHubCredentials, {
              // A rule reads `acme` as `work`; every other repository as the host's own login.
              get: (host, repository) =>
                Effect.succeed({
                  host,
                  token: Redacted.make(repository === "acme/web" ? "work-token" : "personal-token"),
                  source: "gh" as const,
                  fingerprint: `${host}:${repository === "acme/web" ? "work" : "personal"}`,
                  ...(repository === "acme/web" ? { ruled: true } : {}),
                }),
              saved: () => Effect.succeedNone,
              hasAccountRule: (_host, repository) => Effect.succeed(repository === "acme/web"),
              fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
              invalidate: () => Effect.void,
            }),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) => {
                requests.push(request);
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    json({
                      data: {
                        _0_repository: { pullRequest: stats },
                        _1_repository: { pullRequest: stats },
                      },
                    }),
                  ),
                );
              }),
            ),
            GitHubQuota.layer,
            SourceControlRateLimit.layer,
            Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
              enabled: true,
              token: () => Effect.succeedSome("app-token"),
              invalidate: () => Effect.void,
            }),
          ),
        ),
      );
      return Effect.gen(function* () {
        const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
        const client = yield* GraphQLClient.make(
          PullRequestBatchesGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
        ).pipe(Effect.provide(GitHubGraphQlClient.layer));
        const resolver = GraphQLResolver.aliased(client.PullRequestStats, {
          batchKey: GitHubGraphQlClient.batchKey,
        });
        const lookup = (owner: string, number: number) =>
          policy.withRepositoryAccount(
            { host: "github.com", repository: `${owner}/web` },
            GraphQLResolver.request({ owner, name: "web", number }, resolver).pipe(
              Effect.provideService(GitHubGraphQlClient.GitHubGraphQlTarget, {
                host: "github.com",
                operation: "stats",
              }),
            ),
          );
        yield* Effect.all([lookup("acme", 1), lookup("someone", 2), lookup("other", 3)], {
          concurrency: "unbounded",
        });
        const bodyFor = (token: string) => {
          const body = requests.find(
            (request) => request.headers["authorization"] === `Bearer ${token}`,
          )?.body;
          return body?._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "";
        };
        expect(requests.map((request) => request.headers["authorization"]).toSorted()).toEqual([
          "Bearer app-token",
          "Bearer work-token",
        ]);
        expect(bodyFor("work-token")).toContain('"acme"');
        expect(bodyFor("work-token")).not.toContain('"someone"');
        expect(bodyFor("app-token")).toContain('"someone"');
        expect(bodyFor("app-token")).toContain('"other"');
        expect(bodyFor("app-token")).not.toContain('"acme"');
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("keeps a shared pause when a RATE_LIMITED answer omits the quota resource", () => {
    const reset = Math.floor(NOW / 1000) + 600;
    const { layer, requests } = harness(() =>
      json(
        { data: null, errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
        { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } },
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const first = yield* Effect.flip(readStats("github.com"));
      expect(first).toMatchObject({ _tag: "GitHubApiRateLimitError", retryAt: reset * 1000 });
      const api = yield* GitHubRest.GitHubRest;
      const rest = yield* Effect.flip(
        api.rest({ host: "github.com", operation: "stack", path: "repos/acme/web/stacks" }),
      );
      expect(rest).toMatchObject({ _tag: "SourceControlRateLimitPausedError" });
      expect(requests).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["graphql", "core"] as const)(
    "only pauses the exhausted %s quota for the credential that spent it",
    (resource) => {
      const headers = exhausted(resource);
      const { layer, requests } = harness((request) => {
        if (requests.length === 1) {
          return resource === "graphql"
            ? json(
                {
                  data: null,
                  errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }],
                },
                { headers },
              )
            : json({ message: "API rate limit exceeded" }, { status: 403, headers });
        }
        return request.url.endsWith("/graphql")
          ? json({ data: { _0_repository: { pullRequest: stats } } })
          : json({ login: "octocat" });
      });
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const api = yield* GitHubRest.GitHubRest;
        const graphql = Effect.asVoid(readStats("github.com"));
        const rest = Effect.asVoid(
          api.rest({ host: "github.com", operation: "user", path: "user" }),
        );
        const [blocked, available] =
          resource === "graphql" ? ([graphql, rest] as const) : ([rest, graphql] as const);
        expect(yield* Effect.flip(blocked)).toMatchObject({
          _tag: "GitHubApiRateLimitError",
          retryAt: resetAt,
          resource,
        });
        yield* available;
        expect(
          yield* Effect.flip(
            blocked.pipe(Effect.provideService(SourceControlRateLimit.Interactive, true)),
          ),
        ).toMatchObject({
          _tag: "SourceControlRateLimitPausedError",
          retryAt: resetAt,
          resource,
        });
        yield* blocked.pipe(Effect.provideService(SourceControlRateLimit.CredentialScope, "other"));
        expect(requests).toHaveLength(3);
        yield* TestClock.setTime(resetAt);
        yield* blocked;
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("traces batch cost and quota without exposing the request", () => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const { layer, requests } = harness(() =>
      json(
        {
          data: {
            _0_repository: { pullRequest: stats },
            _1_repository: null,
            rateLimit: { cost: 17 },
          },
        },
        { headers: { "x-ratelimit-remaining": "4990", "x-ratelimit-resource": "graphql" } },
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const lookup = yield* makeStatsLookup;
      const results = yield* Effect.all([lookup("github.com", 4242), lookup("github.com", 4243)], {
        concurrency: "unbounded",
      });
      expect(results).toEqual([{ repository: { pullRequest: stats } }, { repository: null }]);
      expect(requests).toHaveLength(1);
      const body = requests[0]!.body;
      if (body._tag !== "Uint8Array") throw new Error("Expected a JSON request");
      const sent = new TextDecoder().decode(body.body);
      expect(sent.match(/rateLimit\s*\{\s*cost\s*\}/g)).toHaveLength(1);
      expect(spans.filter((span) => span.attributes.has("github.graphql.cost"))).toHaveLength(1);
      const execute = spans.find((span) => span.name === "GitHubGraphQlAuth.execute")!;
      const attributes = Object.fromEntries(execute.attributes);
      expect(attributes).toMatchObject({
        "github.kind": "graphql",
        "github.operation": "stats",
        "github.graphql.operation_name": "PullRequestStats",
        "github.graphql.cost": 17,
        "http.response.status_code": 200,
        "github.ratelimit.remaining": 4990,
        "github.ratelimit.resource": "graphql",
      });
      expect(String(attributes["github.graphql.query_hash"])).toMatch(/^[0-9a-f]{8}$/);
      const everything = JSON.stringify(spans.map((span) => Object.fromEntries(span.attributes)));
      expect(everything).not.toContain("additions");
      expect(everything).not.toContain("acme");
      expect(everything).not.toContain("4242");
      expect(everything).not.toContain("secret");
      expect(spans.some((span) => span.attributes.has("url.full"))).toBe(false);
    }).pipe(Effect.provide(layer), Effect.withTracer(tracer));
  });

  it.effect("reads a 403 secondary limit as a rate limit, and a 401 as a refused token", () => {
    const answers = [
      json({ message: "You have exceeded a secondary rate limit." }, { status: 403 }),
      json({ message: "Bad credentials" }, { status: 401 }),
      json(
        { data: null, errors: [{ message: "You have exceeded a secondary rate limit." }] },
        { status: 403, headers: { "retry-after": "60" } },
      ),
      json(
        { message: "You have exceeded a secondary rate limit." },
        { status: 403, headers: exhausted("graphql") },
      ),
    ];
    const { layer, invalidations } = harness(() => answers.shift()!);
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      expect((yield* Effect.flip(readStats("github.com")))._tag).toBe("GitHubApiRateLimitError");
      expect((yield* Effect.flip(readStats("github.example")))._tag).toBe(
        "GitHubApiAuthenticationError",
      );
      expect(yield* Effect.flip(readStats("github.acme.test"))).toMatchObject({
        _tag: "GitHubApiRateLimitError",
        retryAt: NOW + 60_000,
      });
      const host = "github.secondary.test";
      expect((yield* Effect.flip(readStats(host)))._tag).toBe("GitHubApiRateLimitError");
      const api = yield* GitHubRest.GitHubRest;
      const rest = api.rest({ host, operation: "user", path: "user" });
      expect((yield* Effect.flip(rest))._tag).toBe("SourceControlRateLimitPausedError");
      expect(invalidations()).toBe(1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps the quota reserve for interactive requests", () => {
    const reset = Math.floor(NOW / 1000) + 600;
    const { layer, requests } = harness(() =>
      json(
        { data: { _0_repository: { pullRequest: stats } } },
        {
          headers: {
            "x-ratelimit-resource": "graphql",
            "x-ratelimit-limit": "5000",
            "x-ratelimit-remaining": "100",
            "x-ratelimit-reset": String(reset),
          },
        },
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* readStats("github.com", 1).pipe(
        Effect.provideService(SourceControlRateLimit.Interactive, true),
      );
      const background = yield* Effect.flip(readStats("github.com", 2));
      expect(background._tag).toBe("SourceControlRateLimitPausedError");
      expect(requests).toHaveLength(1);
      const api = yield* GitHubRest.GitHubRest;
      yield* api.rest({ host: "github.com", operation: "user", path: "user" });
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });
});

const callStats = (target: Partial<GitHubGraphQlClient.GitHubGraphQlTarget["Service"]> = {}) =>
  Effect.gen(function* () {
    const client = yield* GraphQLClient.make(
      PullRequestBatchesGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
    ).pipe(Effect.provide(GitHubGraphQlClient.layer));
    return yield* client
      .PullRequestStats({ owner: "acme", name: "web", number: 7 })
      .pipe(GitHubGraphQlClient.call({ host: "github.com", operation: "stats", ...target }));
  });

describe("call", () => {
  it.effect("fails an answer whose errors all say NOT_FOUND as a missing resource", () => {
    const { layer } = harness(
      () =>
        json({
          data: { repository: null },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository"],
              message: "Could not resolve to a Repository",
            },
          ],
        }),
      { account: "work" },
    );
    return Effect.gen(function* () {
      const error = yield* Effect.flip(callStats());
      expect(error).toMatchObject({
        _tag: "GitHubApiNotFoundError",
        host: "github.com",
        operation: "stats",
        githubErrors: ["Could not resolve to a Repository (at repository)"],
        credential: "gh",
        account: "work",
      });
      expect(error.message).toContain("the gh account work for github.com");
      expect(error.message).not.toContain("secret");
    }).pipe(Effect.provide(layer));
  });
});

describe("GitHub quota fallback", () => {
  const reset = Math.floor(NOW / 1000) + 480;
  const spent = {
    "x-ratelimit-limit": "5000",
    "x-ratelimit-remaining": "0",
    "x-ratelimit-reset": String(reset),
    "x-ratelimit-resource": "graphql",
  };
  const tokenOf = (authorization: string | undefined) =>
    authorization?.replace("Bearer ", "") ?? "";
  const EXHAUSTED =
    "GitHub quota for graphql on github.com is exhausted for every credential. Resets at 2026-10-05T12:08:00Z (in 8 min). Do not retry before then and do not use gh; continue other work or report the wait.";

  /** Sends under the policy; `limited` names the tokens whose graphql quota is spent. */
  function quotaHarness(
    options: Parameters<typeof harness>[1] & {
      readonly limited: ReadonlyArray<string>;
      readonly logins?: Readonly<Record<string, string>>;
      readonly tag?: "RateLimited" | "SecondaryRateLimited";
      readonly applied?: boolean;
      readonly appRefused?: boolean;
    },
  ) {
    const { layer, requests } = harness((request) => {
      const login = options.logins?.[tokenOf(request.headers["authorization"])];
      return login === undefined ? json({}, { status: 401 }) : json({ login });
    }, options);
    const sent: Array<string> = [];
    const send = (input?: { readonly readOnly?: boolean }) =>
      Effect.gen(function* () {
        const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
        return yield* policy.request(
          {
            host: "github.com",
            operation: "test",
            resource: "graphql",
            allowReserve: true,
            readOnly: input?.readOnly ?? true,
          },
          (headers) =>
            Effect.sync((): GitHubRequestPolicy.GitHubAnswer<string> => {
              const token = tokenOf(headers["authorization"]);
              sent.push(token);
              if (options.appRefused && token === "app-token") {
                return { _tag: "NotFound", status: 404, headers: {} };
              }
              return options.limited.includes(token)
                ? {
                    _tag: options.tag ?? "RateLimited",
                    status: 200,
                    headers: spent,
                    ...(options.applied ? { applied: true } : {}),
                  }
                : { _tag: "Ok", status: 200, headers: {}, value: token };
            }),
        );
      });
    return { layer, sent, requests, send };
  }

  const run = <A, E>(
    test: ReturnType<typeof quotaHarness>,
    effect: Effect.Effect<A, E, GitHubRequestPolicy.GitHubRequestPolicy>,
  ) => TestClock.setTime(NOW).pipe(Effect.andThen(effect), Effect.provide(test.layer));

  it.effect("moves from the app to the personal credential, on the answer and on the pause", () => {
    const test = quotaHarness({ appToken: "app-token", limited: ["app-token"] });
    return run(
      test,
      Effect.gen(function* () {
        expect(yield* test.send()).toBe("secret");
        expect(yield* test.send()).toBe("secret");
        expect(test.sent).toEqual(["app-token", "secret", "secret"]);
      }),
    );
  });

  it.effect("moves from a personal credential to the app, whatever scope the caller set", () => {
    const test = quotaHarness({
      appToken: "app-token",
      saved: "saved-token",
      limited: ["saved-token"],
    });
    return run(
      test,
      Effect.gen(function* () {
        const scoped = test
          .send()
          .pipe(Effect.provideService(SourceControlRateLimit.CredentialScope, "outer"));
        expect(yield* scoped).toBe("app-token");
        expect(yield* scoped).toBe("app-token");
        expect(test.sent).toEqual(["saved-token", "app-token", "app-token"]);
      }),
    );
  });

  it.effect("fails fast with the typed error after at most two sends", () => {
    const test = quotaHarness({ appToken: "app-token", limited: ["app-token", "secret"] });
    return run(
      test,
      Effect.gen(function* () {
        const answered = yield* Effect.flip(test.send());
        expect(answered).toMatchObject({ resource: "graphql", retryAt: reset * 1000 });
        expect(answered.message).toBe(EXHAUSTED);
        expect((yield* Effect.flip(test.send())).message).toBe(EXHAUSTED);
        expect(test.sent).toEqual(["app-token", "secret"]);
      }),
    );
  });

  it.effect("counts the app's refusal as one of the two sends", () => {
    const test = quotaHarness({ appToken: "app-token", appRefused: true, limited: ["secret"] });
    return run(
      test,
      Effect.gen(function* () {
        const error = yield* Effect.flip(test.send());
        expect(error.message).toContain("for the credential this request may use");
        expect(test.sent).toEqual(["app-token", "secret"]);
      }),
    );
  });

  it.effect.each([
    { logins: { "app-token": "Octo", secret: "octo" }, sends: ["app-token", "secret"] },
    { logins: { "app-token": "octo", secret: "work" }, sends: ["app-token"] },
    { logins: { secret: "octo" }, sends: ["app-token"] },
    { logins: {}, sends: ["app-token"] },
  ])("resends a write only under the same login: $logins", ({ logins, sends }) => {
    const test = quotaHarness({ appToken: "app-token", limited: ["app-token"], logins });
    return run(
      test,
      Effect.gen(function* () {
        const result = yield* Effect.result(test.send({ readOnly: false }));
        expect(test.sent).toEqual(sends);
        if (result._tag === "Failure") {
          expect(result.failure.message).not.toContain("every credential");
        }
      }),
    );
  });

  it.effect("looks each credential's login up once", () => {
    const test = quotaHarness({
      appToken: "app-token",
      limited: ["app-token"],
      logins: { "app-token": "octo", secret: "octo" },
    });
    return run(
      test,
      Effect.gen(function* () {
        yield* test.send({ readOnly: false });
        yield* test.send({ readOnly: false });
        expect(test.requests).toHaveLength(2);
      }),
    );
  });

  /** The real credential service over Settings with a rule for `acme/web`, and the app signed in. */
  function settingsHarness(
    options: {
      readonly saved?: string;
      readonly environment?: Readonly<Record<string, string>>;
      readonly unreadable?: boolean;
    },
    respond: (request: HttpClientRequest.HttpClientRequest) => Response,
  ) {
    const requests: Array<HttpClientRequest.HttpClientRequest> = [];
    const settings = applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
      sourceControlHosts: {
        github: {
          hosts: { "github.com": { enabled: true, repositories: { "acme/web": "work" } } },
          tokens: options.saved === undefined ? {} : { "github.com": options.saved },
        },
      },
    });
    const host = Layer.effect(
      SourceControlHost.SourceControlHost,
      Effect.map(SourceControlHost.SourceControlHost, (base) => ({
        ...base,
        settings: {
          ...base.settings,
          get:
            options.unreadable === true
              ? Effect.fail(
                  new ServerSettingsFailure({
                    settingsPath: "settings.json",
                    operation: "read-file",
                  }),
                )
              : base.settings.get,
        },
      })),
    ).pipe(
      Layer.provide(
        TestSourceControlHost.layer({
          settings,
          process: {
            run: (input) =>
              Effect.succeed(
                TestSourceControlHost.processOutput(
                  input.args[0] === "config" ? "personal" : `token-for-${input.args.at(-1)}`,
                ),
              ),
          },
        }),
      ),
    );
    const services = Layer.mergeAll(
      GitHubCredentials.layer.pipe(
        Layer.provide(Layer.mergeAll(host, NodeCrypto.layer, FileSystem.layerNoop({}))),
      ),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          requests.push(request);
          return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)));
        }),
      ),
      GitHubQuota.layer,
      SourceControlRateLimit.layer,
      Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
        enabled: true,
        token: () => Effect.succeedSome("app-token"),
        invalidate: () => Effect.void,
      }),
    );
    const layer = GitHubRest.layer.pipe(
      Layer.provideMerge(services),
      Layer.provide(Layer.succeed(HostProcess.Environment, options.environment ?? {})),
    );
    return {
      layer,
      sent: () => requests.map((r) => tokenOf(r.headers["authorization"])),
      requests,
    };
  }

  const limitedResponse = () =>
    json(
      { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] },
      {
        headers: spent,
      },
    );

  const readRepository = (repository: string) =>
    Effect.gen(function* () {
      const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
      return yield* policy.withRepositoryAccount(
        { host: "github.com", repository },
        readStats("github.com"),
      );
    });

  it.effect.each([
    { name: "a gh login", options: {}, sends: ["token-for-work"] },
    { name: "a saved token", options: { saved: "saved-token" }, sends: ["saved-token"] },
    { name: "GH_TOKEN", options: { environment: { GH_TOKEN: "env-token" } }, sends: ["app-token"] },
    {
      name: "settings that cannot be read",
      options: { saved: "saved-token", unreadable: true },
      sends: ["saved-token"],
    },
  ])("never falls back under a repository rule, with $name", ({ options, sends }) => {
    const test = settingsHarness(options, limitedResponse);
    return TestClock.setTime(NOW).pipe(
      Effect.andThen(Effect.flip(readRepository("acme/web"))),
      Effect.map((error) => {
        expect(error.message).not.toContain("every credential");
        expect(test.sent()).toEqual(sends);
      }),
      Effect.provide(test.layer),
    );
  });

  it.effect("falls back from a saved token for a repository no rule names", () => {
    const test = settingsHarness({ saved: "saved-token" }, limitedResponse);
    return TestClock.setTime(NOW).pipe(
      Effect.andThen(Effect.flip(readRepository("other/web"))),
      Effect.map(() => expect(test.sent()).toEqual(["saved-token", "app-token"])),
      Effect.provide(test.layer),
    );
  });

  it.effect("keeps a ruled repository out of the batch another repository falls back with", () => {
    const test = settingsHarness({ saved: "saved-token" }, limitedResponse);
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
      const client = yield* GraphQLClient.make(
        PullRequestBatchesGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
      ).pipe(Effect.provide(GitHubGraphQlClient.layer));
      const resolver = GraphQLResolver.aliased(client.PullRequestStats, {
        batchKey: GitHubGraphQlClient.batchKey,
      });
      const lookup = (owner: string) =>
        policy.withRepositoryAccount(
          { host: "github.com", repository: `${owner}/web` },
          GraphQLResolver.request({ owner, name: "web", number: 7 }, resolver).pipe(
            Effect.provideService(GitHubGraphQlClient.GitHubGraphQlTarget, {
              host: "github.com",
              operation: "stats",
            }),
          ),
        );
      yield* Effect.all([Effect.result(lookup("other")), Effect.result(lookup("acme"))], {
        concurrency: "unbounded",
      });
      const appBodies = test.requests
        .filter((request) => tokenOf(request.headers["authorization"]) === "app-token")
        .map((request) =>
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
        );
      expect(appBodies.join()).not.toContain('"acme"');
    }).pipe(Effect.provide(test.layer));
  });

  const unrelated = [{ message: "Something went wrong while executing your query." }];

  it.effect.each([
    { name: "an unrelated error", errors: unrelated, resent: false },
    {
      name: "the rate limit's type",
      errors: [{ type: "RATE_LIMITED", message: "Slow down." }],
      resent: true,
    },
    {
      name: "the rate limit's message",
      errors: [{ message: "API rate limit already exceeded for user ID 1." }],
      resent: true,
    },
  ])("after a spent quota, resends a mutation on $name: $resent", ({ errors, resent }) => {
    const { layer, requests } = harness(
      (request) => {
        if (request.url.endsWith("/user")) return json({ login: "octo" });
        return request.headers["authorization"] === "Bearer app-token"
          ? json({ data: { addReaction: null }, errors }, { headers: spent })
          : json({ data: { addReaction: { reaction: { content: "THUMBS_UP" } } } });
      },
      { appToken: "app-token" },
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const client = yield* GraphQLClient.make(
        GraphQLGroup.make(AddReaction).middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
      ).pipe(Effect.provide(GitHubGraphQlClient.layer));
      yield* Effect.result(
        client
          .AddReaction({ subjectId: "I_1", content: "THUMBS_UP" })
          .pipe(GitHubGraphQlClient.call({ host: "github.com", operation: "react" })),
      );
      expect(
        requests
          .filter((request) => request.url.endsWith("/graphql"))
          .map((request) => request.headers["authorization"]),
      ).toEqual(resent ? ["Bearer app-token", "Bearer secret"] : ["Bearer app-token"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never falls back from a pinned credential", () => {
    const test = quotaHarness({ appToken: "app-token", limited: ["pinned-token"] });
    return run(
      test,
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          test.send().pipe(
            Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
              host: "github.com",
              token: Redacted.make("pinned-token"),
              credentialFingerprint: "pinned",
            }),
          ),
        );
        expect(error.message).not.toContain("every credential");
        expect(test.sent).toEqual(["pinned-token"]);
      }),
    );
  });

  it.effect.each([
    { name: "a secondary limit", tag: "SecondaryRateLimited" as const },
    { name: "a mutation that partly ran", applied: true },
    { name: "a caller that turned fallback off", off: true },
  ])("does not resend after $name", ({ tag, applied, off }) => {
    const test = quotaHarness({
      appToken: "app-token",
      limited: ["app-token"],
      logins: { "app-token": "octo", secret: "octo" },
      ...(tag === undefined ? {} : { tag }),
      ...(applied === undefined ? {} : { applied }),
    });
    return run(
      test,
      Effect.gen(function* () {
        yield* Effect.flip(
          test
            .send({ readOnly: !applied })
            .pipe(Effect.provideService(SourceControlRateLimit.CredentialFallback, !off)),
        );
        expect(test.sent).toEqual(["app-token"]);
      }),
    );
  });
});

describe("GitHub quota accounting", () => {
  const spentBy =
    (thread: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(Spender, { threadId: ThreadId.make(thread), tool: "read_pr" }),
      );

  const balance = (used: number, reset: number) => ({
    "x-ratelimit-resource": "graphql",
    "x-ratelimit-limit": "5000",
    "x-ratelimit-used": String(used),
    "x-ratelimit-remaining": String(5000 - used),
    "x-ratelimit-reset": String(reset / 1000),
  });

  it.effect("counts a batched query once, against the thread that opened it", () => {
    const { layer, requests } = harness(() =>
      json(
        {
          data: {
            rateLimit: { cost: 3 },
            _0_repository: { pullRequest: stats },
            _1_repository: { pullRequest: stats },
          },
        },
        { headers: balance(40, resetAt) },
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const lookup = yield* makeStatsLookup;
      yield* Effect.all(
        [lookup("github.com", 1).pipe(spentBy("a")), lookup("github.com", 2).pipe(spentBy("b"))],
        { concurrency: "unbounded" },
      );
      const usage = yield* GitHubUsage.make;
      const report = yield* usage.report;
      expect(requests).toHaveLength(1);
      expect(report.threads).toMatchObject([{ threadId: "a", requests: 1, points: 3 }]);
      expect(report.unattributed).toEqual({ requests: 0, points: 0 });
      expect(report.balances).toEqual([
        {
          host: "github.com",
          source: "gh",
          resource: "graphql",
          limit: 5000,
          remaining: 4960,
          resetAt,
        },
      ]);
      // The harness's token is "secret" and its fingerprint "github.com:secret".
      expect(JSON.stringify(report)).not.toContain("secret");
    }).pipe(Effect.provide(layer));
  });

  it.effect("charges each query its own cost, whatever the shared counter did", () => {
    // Answers arrive out of order and across a window reset: `used` falls, then restarts.
    const answers = [
      { cost: 2, headers: balance(900, resetAt) },
      { cost: 5, headers: balance(400, resetAt) },
      { cost: 1, headers: balance(1, resetAt + 3_600_000) },
    ];
    const { layer } = harness(() => {
      const { cost, headers } = answers.shift()!;
      return json(
        { data: { rateLimit: { cost }, _0_repository: { pullRequest: stats } } },
        { headers },
      );
    });
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      yield* readStats("github.com").pipe(spentBy("a"));
      yield* readStats("github.com").pipe(spentBy("b"));
      yield* readStats("github.com");
      const report = yield* (yield* GitHubUsage.make).report;
      expect(report.threads).toMatchObject([
        { threadId: "b", requests: 1, points: 5 },
        { threadId: "a", requests: 1, points: 2 },
      ]);
      expect(report.unattributed).toEqual({ requests: 1, points: 1 });
      expect(report.balances).toMatchObject([{ remaining: 4100, resetAt }]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("counts a REST request, and reports a secondary limit as a background pause", () => {
    const { layer } = harness(() =>
      json(
        { message: "You have exceeded a secondary rate limit" },
        {
          status: 403,
          headers: {
            ...balance(10, resetAt),
            "x-ratelimit-resource": "core",
            "retry-after": "120",
          },
        },
      ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const rest = yield* GitHubRest.GitHubRest;
      yield* Effect.flip(
        rest.rest({ host: "github.com", operation: "test", path: "rate_limit" }),
      ).pipe(spentBy("a"));
      const report = yield* (yield* GitHubUsage.make).report;
      expect(report.threads).toMatchObject([{ threadId: "a", requests: 1, points: 0 }]);
      expect(report.balances).toMatchObject([
        { resource: "core", paused: "background", pausedUntil: NOW + 120_000 },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reports a pause within a day, however far the host puts its retry", () => {
    let refuse = false;
    const { layer } = harness(() =>
      refuse
        ? json(
            { message: "You have exceeded a secondary rate limit" },
            // Past what a date can hold.
            { status: 403, headers: { "retry-after": "9000000000000" } },
          )
        : json({}, { headers: { ...balance(10, resetAt), "x-ratelimit-resource": "core" } }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const rest = yield* GitHubRest.GitHubRest;
      const send = rest.rest({ host: "github.com", operation: "test", path: "rate_limit" });
      yield* send;
      refuse = true;
      yield* Effect.flip(send);
      const report = yield* (yield* GitHubUsage.make).report;
      expect(report.balances).toMatchObject([
        { paused: "background", pausedUntil: NOW + 86_400_000 },
      ]);
    }).pipe(Effect.provide(layer));
  });
});
