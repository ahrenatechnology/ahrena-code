import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  IssueTrackerAccountId,
  IssueTrackerKind,
  ProjectId,
  type IssueTrackerProjectBinding,
} from "@t3tools/contracts";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import {
  buildSchema,
  getVariableValues,
  parse,
  validate,
  type OperationDefinitionNode,
} from "graphql";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Store from "../persistence/KnowledgeImportStore.ts";
import * as IssueTrackerBindings from "../persistence/IssueTrackerBindings.ts";
import { IssueTrackerBindingsRepository } from "../persistence/IssueTrackerBindings.ts";
import { knowledge, type Page, type Source } from "./knowledgeImport.ts";
import { connect, linear, resolveSource } from "./knowledgeSources.ts";
import * as LinearKnowledge from "./linearKnowledge.ts";

type Kind = "issue" | "project" | "comment";
interface Item {
  readonly n: number;
  readonly text?: string;
  readonly createdAt?: string;
}
const at = (n: number) => "2026-01-01T00:00:" + String(n).padStart(2, "0") + ".000Z";
const reply = (status: number, headers: Record<string, string>, body: unknown) => ({
  status,
  headers: new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value])),
  body: JSON.stringify(body),
});
const node = (kind: Kind, item: Item) => {
  const createdAt = item.createdAt ?? at(item.n);
  const text = item.text ?? "Decision: Use item " + item.n;
  if (kind === "issue")
    return {
      id: "iss-" + item.n,
      identifier: "ENG-" + item.n,
      title: "Issue " + item.n,
      description: text,
      createdAt,
      creator: { displayName: "ada" },
    };
  if (kind === "project")
    return {
      id: "prj-" + item.n,
      name: "Project " + item.n,
      description: "Summary " + item.n,
      content: text,
      createdAt,
      creator: null,
    };
  return {
    id: "cmt-" + item.n,
    body: text,
    createdAt,
    user: { displayName: "grace" },
    issue: { identifier: "ENG-1" },
  };
};
// Linear lists newest first; the reader walks back from the oldest end.
const listed = (kind: Kind, items: readonly Item[], previous: string | null, workspace = "acme") =>
  reply(
    200,
    {},
    {
      data: {
        organization: { urlKey: workspace },
        items: {
          pageInfo: { hasPreviousPage: previous !== null, startCursor: previous },
          nodes: [...items].reverse().map((item) => node(kind, item)),
        },
      },
    },
  );

interface Call {
  readonly kind: Kind;
  readonly query: string;
  readonly variables: Record<string, unknown>;
}
const kindOf = (query: string): Kind =>
  query.includes("issues(") ? "issue" : query.includes("projects(") ? "project" : "comment";
const fake = (respond: (call: Call) => LinearKnowledge.Reply) => {
  const calls: Call[] = [];
  const post: LinearKnowledge.Post = (body) =>
    Effect.sync(() => {
      const { query, variables } = JSON.parse(body) as Omit<Call, "kind">;
      const call = { kind: kindOf(query), query, variables };
      calls.push(call);
      return respond(call);
    });
  const service: LinearKnowledge.LinearKnowledge["Service"] = {
    connection: () => Effect.succeed({ account: "default", teams: ["ENG"], post }),
  };
  return { service, calls };
};

const withRoot = <A, E, R>(body: (root: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ directory: process.cwd() }),
    );
    return yield* body(root);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Sqlite.layerMemory)));
const context = (root: string, service?: LinearKnowledge.LinearKnowledge["Service"]) => ({
  root,
  projectId: ProjectId.make("p"),
  bindings: "[]",
  ...(service ? { linear: service } : {}),
});
const selection = {
  source: "linear",
  provider: "local",
  destination: "project",
  from: 0,
  to: Date.UTC(2027, 0, 1),
  categories: ["decision"],
} as const;
const importAll = Effect.fn("test.importAll")(function* (
  resolve: Effect.Effect<Source | undefined, "unavailable" | "not_connected">,
) {
  const store = yield* Store.make;
  const jobs: Effect.Effect<void>[] = [];
  const deps = {
    store,
    environmentId: "env",
    projectId: "p",
    actor: "reviewer",
    allowed: Effect.succeed(true),
    resolve,
    launch: (job: Effect.Effect<void>) => Effect.sync(() => void jobs.push(job)),
  };
  const preview = yield* knowledge(deps, selection, { kind: "preview" });
  if (preview.status !== "knowledgePreview") return assert.fail(preview.status);
  yield* knowledge(deps, selection, { kind: "start", digest: preview.digest, confirmed: true });
  return { deps, jobs };
});
const position = (next: unknown) => (typeof next === "string" ? JSON.parse(next) : assert.fail());

it.effect("#1143/AC-1 imports Linear issues, then projects, then comments of the bound teams", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { service, calls } = fake((call) => listed(call.kind, [{ n: 1 }, { n: 2 }], null));
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      assert.deepEqual([reader.account, reader.directory], ["default", "ENG"]);
      const issues = yield* reader.read(0);
      assert.deepEqual(
        issues.documents.map((d) => [d.reference, d.text, d.author, d.occurredAt]),
        [
          ["ENG-1", "Issue 1\nDecision: Use item 1", "ada", Date.parse(at(1))],
          ["ENG-2", "Issue 2\nDecision: Use item 2", "ada", Date.parse(at(2))],
        ],
      );
      assert.isFalse(issues.complete);
      if (issues.next === undefined) return assert.fail();
      const projects = yield* reader.read(issues.next);
      assert.deepEqual(
        projects.documents.map((d) => [d.reference, d.text, d.author]),
        [
          ["project/prj-1", "Project 1\nSummary 1\nDecision: Use item 1", "unknown"],
          ["project/prj-2", "Project 2\nSummary 2\nDecision: Use item 2", "unknown"],
        ],
      );
      if (projects.next === undefined) return assert.fail();
      const comments = yield* reader.read(projects.next);
      assert.deepEqual(
        comments.documents.map((d) => [d.reference, d.text, d.author]),
        [
          ["ENG-1/comment/cmt-1", "Decision: Use item 1", "grace"],
          ["ENG-1/comment/cmt-2", "Decision: Use item 2", "grace"],
        ],
      );
      assert.isTrue(comments.complete);
      assert.deepEqual(
        calls.map((c) => [c.kind, c.variables.filter]),
        [
          ["issue", { team: { key: { in: ["ENG"] } } }],
          ["project", { accessibleTeams: { some: { key: { in: ["ENG"] } } } }],
          ["comment", { issue: { team: { key: { in: ["ENG"] } } } }],
        ],
      );
      assert.notMatch(JSON.stringify(calls), /token|authorization|lin_api/iu);
    }),
  ),
);

it.effect("#1143/AC-1 a later page from another Linear workspace is refused", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { service } = fake(({ kind, variables }) =>
        variables.before === "code-1"
          ? listed(kind, [{ n: 3 }], null, "elsewhere")
          : listed(kind, [{ n: 1 }], "code-1"),
      );
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      const first = yield* reader.read(0);
      assert.equal(position(first.next).workspace, "acme");
      if (first.next === undefined) return assert.fail();
      assert.equal(yield* Effect.flip(reader.read(first.next)), "unavailable");
    }),
  ),
);

it.effect("#1143/AC-2 reads oldest first and continues from Linear's code with the last item", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { service, calls } = fake(({ kind, variables }) =>
        kind !== "issue"
          ? listed(kind, [], null)
          : variables.before === "code-1"
            ? listed(kind, [{ n: 3 }], null)
            : listed(kind, [{ n: 1 }, { n: 2 }], "code-1"),
      );
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      const first = yield* reader.read(0);
      assert.include(calls[0]?.query, "orderBy: createdAt");
      assert.deepEqual(calls[0]?.variables, {
        last: 10,
        filter: { team: { key: { in: ["ENG"] } } },
      });
      assert.deepEqual(position(first.next), {
        kind: "issue",
        code: "code-1",
        last: { id: "iss-2", createdAt: at(2) },
        workspace: "acme",
      });
      if (first.next === undefined) return assert.fail();
      const second = yield* reader.read(first.next);
      assert.equal(calls[1]?.variables.before, "code-1");
      assert.deepEqual(
        second.documents.map((d) => d.reference),
        ["ENG-3"],
      );
      assert.equal(position(second.next).kind, "project");
    }),
  ),
);

it.effect("#1143/AC-2 a page Linear does not list newest first is refused, not skipped", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { service } = fake(() => listed("issue", [{ n: 2 }, { n: 1 }], null));
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      assert.equal(yield* Effect.flip(reader.read(0)), "unavailable");
    }),
  ),
);

it.effect("#1143/AC-3 a rejected continuation code resumes from the last item read", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { service, calls } = fake(({ kind, variables }) =>
        variables.before === "expired"
          ? reply(400, {}, { data: null, errors: [{ message: "Invalid cursor" }] })
          : listed(
              kind,
              [
                { n: 6, createdAt: at(7) },
                { n: 7, createdAt: at(7) },
                { n: 8, createdAt: at(7) },
                { n: 9 },
              ],
              null,
            ),
      );
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      const page = yield* reader.read(
        JSON.stringify({
          kind: "comment",
          code: "expired",
          last: { id: "cmt-7", createdAt: at(7) },
          workspace: "acme",
        }),
      );
      assert.deepEqual(calls[1]?.variables, {
        last: 10,
        filter: { issue: { team: { key: { in: ["ENG"] } } }, createdAt: { gte: at(7) } },
      });
      assert.deepEqual(
        page.documents.map((d) => d.reference),
        ["ENG-1/comment/cmt-8", "ENG-1/comment/cmt-9"],
      );
      assert.isTrue(page.complete);
      assert.deepEqual(position(page.next), {
        kind: "comment",
        code: null,
        last: { id: "cmt-9", createdAt: at(9) },
        workspace: "acme",
      });
    }),
  ),
);

it.effect("#1143/AC-4 an item repeated across pages yields one suggestion", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { service } = fake(({ kind, variables }) =>
        kind !== "issue"
          ? listed(kind, [], null)
          : variables.before === "code-1"
            ? listed(
                kind,
                [
                  { n: 1, text: "Decision: Use queues" },
                  { n: 2, text: "Decision: Use logs" },
                ],
                null,
              )
            : listed(kind, [{ n: 1, text: "Decision: Use queues" }], "code-1"),
      );
      const { deps, jobs } = yield* importAll(connect(linear, context(root, service)));
      yield* Effect.all(jobs.splice(0));
      const status = yield* knowledge(deps, selection, { kind: "status" });
      if (status.status !== "knowledgeProgress") return assert.fail();
      assert.equal(status.phase, "complete");
      assert.deepEqual(status.pending.map((i) => i.summary).sort(), ["Use logs", "Use queues"]);
    }),
  ),
);

it.effect("#1143/AC-5 Linear's request and complexity limits pause until their reset", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const ratelimited = { data: null, errors: [{ extensions: { code: "RATELIMITED" } }] };
      const cases = [
        [
          reply(
            400,
            { "X-RateLimit-Requests-Remaining": "0", "X-RateLimit-Requests-Reset": "900000" },
            ratelimited,
          ),
          900_000,
        ],
        [
          reply(
            400,
            {
              "X-RateLimit-Requests-Remaining": "40",
              "X-RateLimit-Requests-Reset": "300000",
              "X-RateLimit-Complexity-Remaining": "0",
              "X-RateLimit-Complexity-Reset": "1200000",
            },
            ratelimited,
          ),
          1_200_000,
        ],
        [reply(429, {}, {}), 60_000],
      ] as const;
      for (const [text, until] of cases) {
        const { service } = fake(() => text);
        const reader = yield* connect(linear, context(root, service));
        if (!reader) return assert.fail();
        assert.deepEqual(yield* Effect.flip(reader.read(0)), { limit: "rate_limit", until });
      }
      const refused = fake(() =>
        reply(400, {}, { data: null, errors: [{ extensions: { code: "FORBIDDEN" } }] }),
      );
      const reader = yield* connect(linear, context(root, refused.service));
      if (!reader) return assert.fail();
      assert.equal(yield* Effect.flip(reader.read(0)), "unavailable");
    }),
  ),
);

it.effect("#1143/AC-5 a rate-limited import resumes after the reset with no duplicates", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      let limitedOnce = false;
      const { service, calls } = fake(({ kind, variables }) => {
        if (kind !== "issue") return listed(kind, [], null);
        if (variables.before !== "code-1")
          return listed(kind, [{ n: 1, text: "Decision: Use queues" }], "code-1");
        if (!limitedOnce) {
          limitedOnce = true;
          return reply(
            400,
            { "x-ratelimit-requests-remaining": "0", "x-ratelimit-requests-reset": "5000" },
            { errors: [{ extensions: { code: "RATELIMITED" } }] },
          );
        }
        return listed(kind, [{ n: 2, text: "Decision: Use logs" }], null);
      });
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      const { deps, jobs } = yield* importAll(Effect.succeed(reader));
      const job = yield* Effect.forkChild(Effect.all(jobs.splice(0)));
      yield* TestClock.adjust(0);
      const paused = yield* knowledge(deps, selection, { kind: "status" });
      if (paused.status !== "knowledgeProgress") return assert.fail();
      assert.deepEqual([paused.phase, paused.resumeAt], ["paused", 5000]);
      yield* TestClock.adjust(5000);
      yield* Fiber.join(job);
      const done = yield* knowledge(deps, selection, { kind: "status" });
      if (done.status !== "knowledgeProgress") return assert.fail();
      assert.equal(done.phase, "complete");
      assert.deepEqual(done.pending.map((i) => i.summary).sort(), ["Use logs", "Use queues"]);
      assert.isAtLeast(calls.filter((c) => c.variables.before === "code-1").length, 2);
    }),
  ),
);

it.effect("#1143/AC-6 with no Linear connection the source reports it is not connected", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const disconnected: LinearKnowledge.LinearKnowledge["Service"] = {
        connection: () => Effect.undefined,
      };
      for (const ctx of [context(root), context(root, disconnected)]) {
        assert.equal(yield* Effect.flip(resolveSource(ctx, "linear")), "not_connected");
        const store = yield* Store.make;
        const result = yield* knowledge(
          {
            store,
            environmentId: "env",
            projectId: "p",
            actor: "reviewer",
            allowed: Effect.succeed(true),
            resolve: resolveSource(ctx, "linear"),
            launch: () => Effect.die("no job starts"),
          },
          selection,
          { kind: "preview" },
        );
        assert.deepEqual(result, { status: "notConnected" });
      }
    }),
  ),
);

const linearKind = IssueTrackerKind.make("linear");
const live = (binding: IssueTrackerProjectBinding | undefined, token: string | null) => {
  const requests: { authorization: string | undefined; url: string; body: string }[] = [];
  const accounts: (string | null)[] = [];
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.sync(() => {
        const body =
          request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "";
        requests.push({ authorization: request.headers.authorization, url: request.url, body });
        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ data: null }), {
            status: 400,
            headers: { "X-RateLimit-Requests-Reset": "77" },
          }),
        );
      }),
    ),
  );
  const host = Layer.succeed(
    IssueTrackerHost.IssueTrackerHost,
    IssueTrackerHost.IssueTrackerHost.of({
      credentials: {
        get: (tracker) =>
          Effect.gen(function* () {
            accounts.push(yield* IssueTrackerHost.IssueTrackerAccount);
            return tracker === linearKind && token !== null
              ? Option.some({ token, fields: {} })
              : Option.none();
          }),
      },
    }),
  );
  // Runs `body` with the live service over the fakes, the real bindings table seeded first.
  const use = <A, E>(
    body: (service: LinearKnowledge.LinearKnowledge["Service"]) => Effect.Effect<A, E>,
  ) =>
    Effect.gen(function* () {
      if (binding)
        yield* (yield* IssueTrackerBindingsRepository).set({
          projectId: ProjectId.make("p"),
          binding,
          updatedAt: "2026-01-01T00:00:00.000Z",
        });
      return yield* body(yield* LinearKnowledge.LinearKnowledge);
    }).pipe(
      Effect.provide(
        LinearKnowledge.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(http, host, IssueTrackerBindings.layer)),
          Layer.provide(Sqlite.layerMemory),
        ),
      ),
    );
  return { use, requests, accounts };
};

it.effect("#1143/AC-1 signs each read with the Linear key the issue tracker already holds", () =>
  Effect.gen(function* () {
    const accountId = IssueTrackerAccountId.make("work");
    const { use, requests, accounts } = live(
      { tracker: linearKind, accountId, scope: "eng", additionalScopes: ["ops"] },
      "lin_api_stored",
    );
    const { connection, answer } = yield* use(
      Effect.fnUntraced(function* (service) {
        const connection = yield* service.connection(ProjectId.make("p"));
        if (!connection) return assert.fail();
        return { connection, answer: yield* connection.post('{"query":"{ viewer { id } }"}') };
      }),
    );
    assert.deepEqual([connection.account, connection.teams], ["work", ["ENG", "OPS"]]);
    assert.equal(answer.status, 400);
    assert.equal(answer.headers.get("x-ratelimit-requests-reset"), "77");
    assert.deepEqual(requests, [
      {
        authorization: "lin_api_stored",
        url: "https://api.linear.app/graphql",
        body: '{"query":"{ viewer { id } }"}',
      },
    ]);
    assert.isTrue(accounts.every((account) => account === "work"));
  }),
);

it.effect("#1143/AC-6 an unbound project or a missing Linear key is no connection", () =>
  Effect.gen(function* () {
    const binding = { tracker: linearKind, scope: "ENG" };
    for (const [bound, token] of [
      [undefined, "lin_api_stored"],
      [{ tracker: IssueTrackerKind.make("jira"), scope: "ENG" }, "lin_api_stored"],
      [binding, null],
    ] as const) {
      const { use, requests } = live(bound, token);
      assert.isUndefined(yield* use((service) => service.connection(ProjectId.make("p"))));
      assert.lengthOf(requests, 0);
    }
  }),
);

it.effect("#1143/AC-1 #1143/AC-3 every query and its variables are valid in Linear's schema", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const schema = buildSchema(
        yield* fs.readFileString(
          new URL(
            "../../../../packages/issue-tracker-linear/schema/linear.graphql",
            import.meta.url,
          ).pathname,
        ),
      );
      const { service, calls } = fake(({ kind, variables }) =>
        variables.before === "expired"
          ? reply(400, {}, { data: null, errors: [{ message: "Invalid cursor" }] })
          : listed(kind, [{ n: 1 }], kind === "comment" ? null : "code-" + kind),
      );
      const reader = yield* connect(linear, context(root, service));
      if (!reader) return assert.fail();
      let cursor: string | number = 0;
      for (let page = 0; page < 6; page++) {
        const result: Page = yield* reader.read(cursor);
        if (result.complete || result.next === undefined) break;
        cursor = result.next;
      }
      for (const kind of ["issue", "project", "comment"] as const)
        yield* reader.read(
          JSON.stringify({
            kind,
            code: "expired",
            last: { id: "x", createdAt: at(1) },
            workspace: "acme",
          }),
        );
      assert.deepEqual([...new Set(calls.map((c) => c.kind))], ["issue", "project", "comment"]);
      assert.isTrue(calls.some((c) => c.variables.before !== undefined));
      for (const { query, variables } of calls) {
        const document = parse(query);
        assert.deepEqual(validate(schema, document), []);
        const operation = document.definitions[0] as OperationDefinitionNode;
        const coerced = getVariableValues(schema, operation.variableDefinitions ?? [], variables);
        assert.isUndefined(coerced.errors, JSON.stringify(variables));
      }
    }),
  ),
);
