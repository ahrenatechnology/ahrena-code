import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { parse } from "graphql";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Store from "../persistence/KnowledgeImportStore.ts";
import type { Gh } from "./githubKnowledge.ts";
import { knowledge, type Source } from "./knowledgeImport.ts";
import { connect, github } from "./knowledgeSources.ts";

interface Item {
  readonly number: number;
  readonly text?: string;
  readonly createdAt?: string;
  readonly hidden?: boolean;
}
const at = (n: number) => "2026-01-01T00:00:" + String(n).padStart(2, "0") + "Z";
const reply = (status: number, headers: Record<string, string>, body: unknown) =>
  [
    "HTTP/2.0 " + status + " " + (status === 200 ? "OK" : "Error"),
    ...Object.entries(headers).map(([name, value]) => name + ": " + value),
    "",
    JSON.stringify(body),
  ].join("\r\n");
const connection = (items: readonly Item[], next: string | null) => ({
  pageInfo: { hasNextPage: next !== null, endCursor: next },
  edges: items.map((item) => ({
    cursor: "edge-" + item.number,
    node: item.hidden
      ? null
      : {
          number: item.number,
          title: "Item " + item.number,
          body: item.text ?? "Decision: Use item " + item.number,
          createdAt: item.createdAt ?? at(item.number),
          author: { login: "author" },
        },
  })),
});
const listed = (items: readonly Item[], next: string | null, viewer = "octo") =>
  reply(
    200,
    {},
    { data: { viewer: { login: viewer }, repository: { items: connection(items, next) } } },
  );
const searched = (items: readonly Item[]) =>
  reply(200, {}, { data: { viewer: { login: "octo" }, items: connection(items, null) } });

type Call = { readonly args: readonly string[]; readonly fields: Record<string, string> };
const fake = (respond: (call: Call) => string) => {
  const calls: Call[] = [];
  const api: Gh = (args) =>
    Effect.sync(() => {
      const fields: Record<string, string> = {};
      for (let i = 0; i < args.length; i++) {
        const [flag, value] = [args[i], args[i + 1]];
        if ((flag === "-f" || flag === "-F") && value) {
          const split = value.indexOf("=");
          fields[value.slice(0, split)] = value.slice(split + 1);
        }
      }
      const call = { args, fields };
      calls.push(call);
      return respond(call);
    });
  return { api, calls };
};

const withRoot = <A, E, R>(body: (root: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ directory: process.cwd() }),
    );
    return yield* body(root);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(NodeServices.layer, Sqlite.layerMemory)));

const context = (root: string, source: string) => ({
  root,
  projectId: ProjectId.make("p"),
  bindings: JSON.stringify([
    { projectId: "p", root, source, account: "octo", directory: "acme/widgets" },
  ]),
});
const selection = {
  source: "github-issue",
  provider: "local",
  destination: "project",
  from: 0,
  to: Date.UTC(2027, 0, 1),
  categories: ["decision"],
} as const;
const importAll = Effect.fn("test.importAll")(function* (
  resolve: Effect.Effect<Source | undefined, "unavailable" | "not_connected">,
  source: "github-issue" | "github-discussion" = "github-issue",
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
  const chosen = { ...selection, source };
  const preview = yield* knowledge(deps, chosen, { kind: "preview" });
  if (preview.status !== "knowledgePreview") return assert.fail();
  yield* knowledge(deps, chosen, { kind: "start", digest: preview.digest, confirmed: true });
  return { deps, chosen, jobs };
});

it.effect(
  "#1142/AC-1 imports issues, pull requests and discussions with the server's own gh login",
  () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const connections = {
          "github-issue": "issues(",
          "github-pr": "pullRequests(",
          "github-discussion": "discussions(",
        } as const;
        for (const [source, field] of Object.entries(connections)) {
          const { api, calls } = fake(() => listed([{ number: 1 }, { number: 2 }], null));
          const reader = yield* connect(
            github(source as keyof typeof connections, api),
            context(root, source),
          );
          if (!reader) return assert.fail(source);
          assert.deepEqual([reader.account, reader.directory], ["octo", "acme/widgets"]);
          const page = yield* reader.read(0);
          assert.deepEqual(
            page.documents.map((d) => [d.reference, d.text, d.author, d.occurredAt]),
            [
              ["1", "Item 1\nDecision: Use item 1", "author", Date.parse(at(1))],
              ["2", "Item 2\nDecision: Use item 2", "author", Date.parse(at(2))],
            ],
          );
          assert.isTrue(page.complete);
          const [call] = calls;
          if (!call) return assert.fail();
          assert.deepEqual(call.args.slice(0, 5), [
            "api",
            "graphql",
            "--hostname",
            "github.com",
            "--include",
          ]);
          assert.include(call.fields.query, field);
          assert.deepEqual([call.fields.owner, call.fields.name], ["acme", "widgets"]);
          assert.notMatch(call.args.join(" "), /token|authorization|bearer/iu);
        }
        const other = fake(() => listed([{ number: 1 }], null, "someone-else"));
        const reader = yield* connect(
          github("github-issue", other.api),
          context(root, "github-issue"),
        );
        if (!reader) return assert.fail();
        assert.equal(yield* Effect.flip(reader.read(0)), "unavailable");
      }),
    ),
);

it.effect(
  "#1142/AC-2 reads in creation order and continues from GitHub's code, carrying the last item",
  () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const { api, calls } = fake(({ fields }) =>
          fields.after === "code-1"
            ? listed([{ number: 3 }], null)
            : listed([{ number: 1 }, { number: 2 }], "code-1"),
        );
        const reader = yield* connect(github("github-issue", api), context(root, "github-issue"));
        if (!reader) return assert.fail();
        const first = yield* reader.read(0);
        assert.isFalse(first.complete);
        assert.include(calls[0]?.fields.query, "orderBy: {field: CREATED_AT, direction: ASC}");
        assert.isUndefined(calls[0]?.fields.after);
        if (typeof first.next !== "string") return assert.fail();
        assert.deepEqual(JSON.parse(first.next), {
          code: "code-1",
          last: { number: 2, createdAt: at(2) },
        });
        const second = yield* reader.read(first.next);
        assert.equal(calls[1]?.fields.after, "code-1");
        assert.deepEqual(
          second.documents.map((d) => d.reference),
          ["3"],
        );
        assert.isTrue(second.complete);
      }),
    ),
);

it.effect(
  "#1142/AC-3 a rejected continuation code resumes from the last item read, not the start",
  () =>
    withRoot((root) =>
      Effect.gen(function* () {
        const { api, calls } = fake(({ fields }) =>
          fields.after === "expired"
            ? reply(
                200,
                {},
                {
                  data: { viewer: { login: "octo" }, repository: { items: null } },
                  errors: [{ type: "INVALID_CURSOR_ARGUMENTS", path: ["repository", "items"] }],
                },
              )
            : fields.q !== undefined
              ? searched([
                  { number: 7, createdAt: at(7) },
                  { number: 6, createdAt: at(7) },
                  { number: 8, createdAt: at(7) },
                  { number: 9 },
                ])
              : listed([], null),
        );
        const reader = yield* connect(github("github-pr", api), context(root, "github-pr"));
        if (!reader) return assert.fail();
        const page = yield* reader.read(
          JSON.stringify({ code: "expired", last: { number: 7, createdAt: at(7) } }),
        );
        const search = calls[1]?.fields;
        assert.equal(search?.q, "repo:acme/widgets is:pr sort:created-asc created:>=" + at(7));
        assert.include(search?.query, "type: ISSUE");
        assert.deepEqual(
          page.documents.map((d) => d.reference),
          ["8", "9"],
        );
        assert.isTrue(page.complete);
        if (typeof page.next !== "string") return assert.fail();
        assert.deepEqual(JSON.parse(page.next), {
          code: null,
          last: { number: 9, createdAt: at(9) },
        });
      }),
    ),
);

it.effect("#1142/AC-4 an item repeated across pages yields one suggestion", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { api } = fake(({ fields }) =>
        fields.after === "code-1"
          ? listed(
              [
                { number: 1, text: "Decision: Use queues" },
                { number: 2, text: "Decision: Use logs" },
              ],
              null,
            )
          : listed([{ number: 1, text: "Decision: Use queues" }], "code-1"),
      );
      const { deps, chosen, jobs } = yield* importAll(
        connect(github("github-issue", api), context(root, "github-issue")),
      );
      yield* Effect.all(jobs.splice(0));
      const status = yield* knowledge(deps, chosen, { kind: "status" });
      if (status.status !== "knowledgeProgress") return assert.fail();
      assert.equal(status.phase, "complete");
      assert.deepEqual(status.pending.map((i) => i.summary).sort(), ["Use logs", "Use queues"]);
    }),
  ),
);

it.effect("#1142/AC-5 GitHub's rate-limit replies pause until the reset they report", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const cases = [
        [reply(403, { "Retry-After": "30" }, { message: "secondary rate limit" }), 30_000],
        [reply(429, { "retry-after": "5" }, {}), 5_000],
        [
          reply(
            403,
            { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "900" },
            { message: "API rate limit exceeded" },
          ),
          900_000,
        ],
        [
          reply(
            200,
            { "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1200" },
            { data: null, errors: [{ type: "RATE_LIMITED" }] },
          ),
          1_200_000,
        ],
        [reply(403, {}, { message: "You have exceeded a secondary rate limit." }), 60_000],
      ] as const;
      for (const [text, until] of cases) {
        const { api } = fake(() => text);
        const reader = yield* connect(
          github("github-discussion", api),
          context(root, "github-discussion"),
        );
        if (!reader) return assert.fail();
        assert.deepEqual(yield* Effect.flip(reader.read(0)), { limit: "rate_limit", until });
      }
      const denied = fake(() =>
        reply(403, {}, { message: "Resource not accessible by integration" }),
      );
      const reader = yield* connect(
        github("github-issue", denied.api),
        context(root, "github-issue"),
      );
      if (!reader) return assert.fail();
      assert.equal(yield* Effect.flip(reader.read(0)), "unavailable");
    }),
  ),
);

it.effect("#1142/AC-5 a rate-limited import resumes after the reset with no duplicates", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      let limitedOnce = false;
      const { api, calls } = fake(({ fields }) => {
        if (fields.after !== "code-1")
          return listed([{ number: 1, text: "Decision: Use queues" }], "code-1");
        if (!limitedOnce) {
          limitedOnce = true;
          return reply(429, { "retry-after": "5" }, {});
        }
        return listed([{ number: 2, text: "Decision: Use logs" }], null);
      });
      // Resolved up front so the job runs on the test clock alone, with no file system wait.
      const reader = yield* connect(
        github("github-discussion", api),
        context(root, "github-discussion"),
      );
      if (!reader) return assert.fail();
      const { deps, chosen, jobs } = yield* importAll(Effect.succeed(reader), "github-discussion");
      const job = yield* Effect.forkChild(Effect.all(jobs.splice(0)));
      yield* TestClock.adjust(0);
      const paused = yield* knowledge(deps, chosen, { kind: "status" });
      if (paused.status !== "knowledgeProgress") return assert.fail();
      assert.deepEqual([paused.phase, paused.resumeAt], ["paused", 5000]);
      yield* TestClock.adjust(5000);
      yield* Fiber.join(job);
      const done = yield* knowledge(deps, chosen, { kind: "status" });
      if (done.status !== "knowledgeProgress") return assert.fail();
      assert.equal(done.phase, "complete");
      assert.deepEqual(done.pending.map((i) => i.summary).sort(), ["Use logs", "Use queues"]);
      assert.isAtLeast(calls.filter((c) => c.fields.after === "code-1").length, 2);
    }),
  ),
);

it.effect("#1142/AC-6 items the login cannot read are skipped with permission", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      const { api } = fake(() =>
        listed(
          [
            { number: 1, text: "Decision: Use queues" },
            { number: 2, hidden: true },
          ],
          null,
        ),
      );
      const resolve = connect(github("github-issue", api), context(root, "github-issue"));
      const reader = yield* resolve;
      if (!reader) return assert.fail();
      const page = yield* reader.read(0);
      assert.deepEqual(
        page.documents.map((d) => d.reference),
        ["1"],
      );
      assert.deepEqual(page.skipped, [
        { reference: "acme/widgets/issues/edge-2", limit: "permission" },
      ]);
      const { deps, chosen, jobs } = yield* importAll(resolve);
      yield* Effect.all(jobs.splice(0));
      const status = yield* knowledge(deps, chosen, { kind: "status" });
      if (status.status !== "knowledgeProgress") return assert.fail();
      assert.deepEqual(
        status.skipped?.map((s) => s.limit),
        ["permission"],
      );
    }),
  ),
);

it.effect("#1142/AC-1 #1142/AC-3 every query sent to GitHub is well-formed GraphQL", () =>
  withRoot((root) =>
    Effect.gen(function* () {
      for (const source of ["github-issue", "github-pr", "github-discussion"] as const) {
        const { api, calls } = fake(({ fields }) =>
          fields.after === "expired"
            ? reply(
                200,
                {},
                {
                  data: { viewer: { login: "octo" }, repository: { items: null } },
                  errors: [{ type: "INVALID_CURSOR_ARGUMENTS" }],
                },
              )
            : fields.q !== undefined
              ? searched([])
              : listed([], null),
        );
        const reader = yield* connect(github(source, api), context(root, source));
        if (!reader) return assert.fail(source);
        yield* reader.read(
          JSON.stringify({ code: "expired", last: { number: 1, createdAt: at(1) } }),
        );
        assert.lengthOf(calls, 2);
        for (const { fields } of calls) assert.doesNotThrow(() => parse(fields.query ?? ""));
      }
    }),
  ),
);
