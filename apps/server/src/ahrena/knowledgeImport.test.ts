import * as Logger from "effect/Logger";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Store from "../persistence/KnowledgeImportStore.ts";
import { knowledge, approved, knowledgeSources, type Source } from "./knowledgeImport.ts";
import { digest } from "./knowledgeEvidence.ts";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Schema from "effect/Schema";
import { OwnedMemoryRequest, OwnedMemoryResult } from "@t3tools/contracts";

const record = {
  reference: "doc",
  author: "author",
  occurredAt: 20,
  text: "Decision: Use queues\nPreference: token=unsafe\nuser: secret\nLesson: avoid retries",
};
const selection = {
  source: "git",
  from: 1,
  to: 30,
  provider: "local",
  destination: "project",
  categories: ["decision"],
} as const;
it.effect(
  "#786/AC-1 #786/AC-2 #786/AC-4 #786/AC-5 #1176/AC-2 #1173/AC-1 #1173/AC-2 #1173/AC-3 #1173/AC-4 revocation stops reads and keeps accepted memories",
  () =>
    Effect.gen(function* () {
      const store = yield* Store.make;
      let reads = 0;
      let active = true;
      const original = { ...record, text: "Decision: Use /API" };
      let document = original;
      const jobs: Effect.Effect<void>[] = [];
      const deps = {
        store,
        environmentId: "env",
        projectId: "p",
        actor: "actor",
        allowed: Effect.sync(() => active),
        resolve: Effect.succeed({
          identity: "repo",
          account: null,
          directory: null,
          read: () =>
            Effect.sync(() => {
              reads++;
              return { documents: [document], complete: true };
            }),
        }),
        launch: (job: Effect.Effect<void>) =>
          Effect.sync(() => {
            jobs.push(job);
          }),
      };
      const preview = yield* knowledge(deps, selection, { kind: "preview" });
      assert.equal(reads, 0);
      if (preview.status !== "knowledgePreview") return assert.fail();
      const start = { kind: "start", confirmed: true, digest: preview.digest } as const;
      assert.isTrue(
        yield* Effect.isFailure(knowledge({ ...deps, projectId: "q" }, selection, start)),
      );
      yield* knowledge(deps, selection, start);
      yield* Effect.all(jobs.splice(0));
      assert.equal(reads, 1);
      const status = yield* knowledge(deps, selection, { kind: "status" });
      if (status.status !== "knowledgeProgress") return assert.fail();
      assert.lengthOf(status.pending, 1);
      const recall = () => approved(store, "env", "p", "git", deps.resolve, "api queues");
      assert.deepEqual(yield* recall(), []);
      assert.equal(status.pending[0]?.summary, "Use /API");
      document = { ...record, text: "Decision: Use /api" };
      assert.isTrue(
        yield* Effect.isFailure(
          knowledge(deps, selection, { kind: "review", id: 1, decision: "accept" }),
        ),
      );
      const changed = yield* knowledge(deps, selection, { kind: "status" });
      assert.deepEqual(changed.status === "knowledgeProgress" && changed.pending, []);
      document = original;
      active = false;
      assert.isTrue(
        yield* Effect.isFailure(
          knowledge(deps, selection, { kind: "review", id: 1, decision: "accept" }),
        ),
      );
      active = true;
      yield* knowledge(deps, selection, {
        kind: "review",
        id: 1,
        decision: "accept",
        edit: "Prefer queues",
      });
      assert.equal((yield* recall())[0]?.text, "Prefer queues");
      const other = {
        ...deps,
        launch: () => Effect.void,
        resolve: Effect.succeed({ ...(yield* deps.resolve), identity: "other" }),
      };
      const previewB = yield* knowledge(other, selection, { kind: "preview" });
      if (previewB.status !== "knowledgePreview") return assert.fail();
      const grantB = yield* knowledge(other, selection, { ...start, digest: previewB.digest });
      if (grantB.status !== "knowledgeProgress") return assert.fail();
      assert.equal(grantB.generation, status.generation);
      assert.notEqual(grantB.grantId, status.grantId);
      const revoke = { kind: "revoke", grantId: status.grantId } as const;
      assert.isTrue(yield* Effect.isFailure(knowledge(other, selection, revoke)));
      const unchanged = yield* knowledge(other, selection, { kind: "status" });
      assert.deepEqual(unchanged, grantB);
      yield* knowledge(deps, selection, revoke);
      assert.deepEqual(
        (yield* recall()).map((hit) => hit.text),
        ["Prefer queues"],
      );
      const readsAtRevoke = reads;
      assert.isTrue(yield* Effect.isFailure(knowledge(deps, selection, { kind: "resume" })));
      yield* Effect.all(jobs.splice(0));
      assert.equal(reads, readsAtRevoke);
      assert.isTrue(yield* Effect.isFailure(knowledge(deps, selection, { kind: "status" })));
      const again = yield* knowledge(deps, selection, { kind: "preview" });
      if (again.status !== "knowledgePreview") return assert.fail();
      yield* knowledge(deps, selection, { ...start, digest: again.digest });
      yield* Effect.all(jobs.splice(0));
      assert.deepEqual(
        (yield* recall()).map((hit) => hit.text),
        ["Prefer queues"],
      );
      assert.isTrue(
        yield* Effect.isFailure(
          knowledge(deps, selection, { kind: "review", id: 1, decision: "accept" }),
        ),
      );
      const fresh = yield* knowledge(deps, selection, { kind: "status", afterId: 1 });
      if (fresh.status !== "knowledgeProgress") return assert.fail();
      assert.equal(fresh.pending[0]?.id, 2);
      const source = yield* deps.resolve;
      const interrupted = {
        ...deps,
        resolve: Effect.succeed({
          ...source,
          read: () =>
            Effect.gen(function* () {
              yield* knowledge(deps, selection, {
                kind: "revoke",
                grantId: fresh.grantId,
              }).pipe(Effect.orDie);
              return { documents: [record], complete: true };
            }),
        }),
      };
      assert.isTrue(
        yield* Effect.isFailure(
          knowledge(interrupted, selection, { kind: "review", id: 2, decision: "accept" }),
        ),
      );
      assert.deepEqual(
        (yield* recall()).map((hit) => hit.text),
        ["Prefer queues"],
      );
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
const valid = Schema.is(OwnedMemoryRequest);
it("#786/AC-1 #786/AC-5 remote project preview requires the entire scope", () => {
  const scope = { kind: "project", projectId: "p" };
  const action = { kind: "knowledge", selection, command: { kind: "preview" } };
  assert.isTrue(valid({ scope, action }));
  assert.isFalse(
    valid({ scope, action: { ...action, command: { kind: "revoke", generation: 1 } } }),
  );
  for (const key of Object.keys(selection))
    assert.isFalse(
      valid({
        scope,
        action: { ...action, selection: { ...selection, [key]: undefined } },
      }),
    );
});
it.effect(
  "#697/AC-9 #697/AC-10 #786/AC-2 a separate binding is required and cancelled workers cannot read",
  () =>
    Effect.gen(function* () {
      const store = yield* Store.make;
      const jobs: Effect.Effect<void>[] = [];
      let reads = 0;
      const deps = {
        store,
        actor: "reviewer",
        projectId: "fixture",
        environmentId: "env",
        allowed: Effect.succeed(true),
        resolve: Effect.succeed({
          identity: "folder",
          account: "account",
          directory: "/fixture/memory",
          read: () =>
            Effect.sync(() => {
              reads++;
              return { documents: [record], complete: true };
            }),
        }),
        launch: (job: Effect.Effect<void>) =>
          Effect.sync(() => {
            jobs.push(job);
          }),
      };
      for (const source of ["claude", "codex"] as const) {
        const scope = { ...selection, source };
        const preview = yield* knowledge(deps, scope, { kind: "preview" });
        if (preview.status !== "knowledgePreview") return assert.fail();
        const start = { kind: "start", confirmed: true, digest: preview.digest } as const;
        assert.isTrue(yield* Effect.isFailure(knowledge(deps, scope, start)));
        const confirmed = {
          ...start,
          account: "account",
          directory: "/fixture/memory",
          activate: true,
        } as const;
        assert.isTrue(
          yield* Effect.isFailure(knowledge(deps, scope, { ...confirmed, account: "other" })),
        );
        yield* knowledge(deps, scope, confirmed);
        yield* knowledge(deps, scope, { kind: "cancel" });
        const count = reads;
        yield* Effect.all(jobs.splice(0));
        assert.equal(reads, count);
        yield* knowledge(deps, scope, { kind: "resume" });
        yield* Effect.all(jobs.splice(0));
        assert.equal(reads, count + 1);
      }
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
it.effect("#786/AC-4 searches current approvals beyond the first hundred", () =>
  Effect.gen(function* () {
    const store = yield* Store.make;
    const pages: number[] = [];
    const hits = yield* approved(
      {
        ...store,
        progress: () =>
          Effect.succeed({
            revision: 5,
            generation: 4,
            grantId: "fixture",
            status: "complete",
            selection: "key",
            filters: selection,
            cursor: "1",
            batch: 1,
            resumeAt: null,
          }),
        history: () => Effect.die("audit accessed"),
        approved: (_scope, before = Number.MAX_SAFE_INTEGER) => {
          pages.push(before);
          return Effect.succeed(
            Array.from({ length: before === 2 ? 1 : 100 }, (_, index) => ({
              sequence: before === 2 ? 1 : 101 - index,
              edit: before === 2 ? "Use queues" : "Other",
              fingerprint: "id",
            })),
          );
        },
      },
      "env",
      "p",
      "git",
      Effect.succeed({
        identity: "repo",
        account: null,
        directory: null,
        read: () => Effect.die("unexpected read"),
      }),
      "queues",
    );
    assert.deepEqual(pages, [Number.MAX_SAFE_INTEGER, 2]);
    assert.equal(hits[0]?.text, "Use queues");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
it.effect("#786/AC-2 reports both failures safely and resumes a stranded running job", () =>
  Effect.gen(function* () {
    const store = yield* Store.make;
    const logs: unknown[] = [];
    const deps = {
      projectId: "private-project",
      environmentId: "env",
      actor: "reviewer",
      allowed: Effect.succeed(true),
      store: {
        ...store,
        advance: ((scope, revision, change) =>
          change.kind === "fail"
            ? Effect.fail("storage" as const)
            : store.advance(scope, revision, change)) satisfies typeof store.advance,
      },
      resolve: Effect.succeed({
        identity: "private-origin",
        account: null,
        directory: null,
        read: () => Effect.die("private-document"),
      }),
      launch: (job: Effect.Effect<void>) =>
        job.pipe(
          Effect.provide(
            Logger.layer([Logger.make(({ message }) => logs.push(message))], {
              mergeWithExisting: false,
            }),
          ),
        ),
    };
    const preview = yield* knowledge(deps, selection, { kind: "preview" });
    if (preview.status !== "knowledgePreview") return assert.fail();
    yield* knowledge(deps, selection, { kind: "start", confirmed: true, digest: preview.digest });
    const log = JSON.stringify(logs);
    assert.notInclude(log, "private-");
    for (const part of ["read", "unexpected", "recordFailure", "storage", "jobId", "revision"])
      assert.include(log, part);
    const recovered = {
      ...deps,
      store,
      resolve: Effect.succeed({
        identity: "private-origin",
        account: null,
        directory: null,
        read: () => Effect.succeed({ documents: [record], complete: true }),
      }),
    };
    yield* knowledge(recovered, selection, { kind: "resume" });
    const status = yield* knowledge(recovered, selection, { kind: "status" });
    if (status.status !== "knowledgeProgress") return assert.fail();
    assert.equal(status.phase, "complete");
    assert.equal(status.pending[0]?.summary, "Use queues");
    yield* knowledge(recovered, selection, { kind: "review", id: 1, decision: "accept" });
    assert.equal(
      (yield* approved(store, "env", "private-project", "git", recovered.resolve, "queues"))[0]
        ?.text,
      "Use queues",
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const pages = (texts: readonly string[], limits?: { pageSize: number; readsPerRun: number }) => {
  const reads: unknown[] = [];
  const failures: { at: number; until: number }[] = [];
  const source = {
    identity: "paged",
    account: null,
    directory: null,
    ...(limits ? { limits } : {}),
    read: (cursor: number | string) =>
      Effect.suspend(() => {
        reads.push(cursor);
        const index = typeof cursor === "string" ? Number(cursor.slice(5)) : 0;
        const failure = failures.find((f) => f.at === index);
        if (failure) {
          failures.splice(failures.indexOf(failure), 1);
          return Effect.fail({ limit: "rate_limit", until: failure.until } as const);
        }
        const text = texts[index];
        return Effect.succeed({
          documents: text ? [{ ...record, reference: "doc-" + index, text }] : [],
          next: "page-" + (index + 1),
          complete: index + 1 >= texts.length,
        });
      }),
  };
  // A status rereads pending batches to rebuild summaries; only the job's reads are kept.
  const status = Effect.fn("test.status")(function* <A, E>(effect: Effect.Effect<A, E>) {
    const before = reads.length;
    const result = yield* effect;
    reads.splice(before);
    return result;
  });
  return { source, reads, failures, status };
};
const startImport = Effect.fn("test.startImport")(function* (
  deps: Parameters<typeof knowledge>[0],
) {
  const preview = yield* knowledge(deps, selection, { kind: "preview" });
  if (preview.status !== "knowledgePreview") return assert.fail();
  return yield* knowledge(deps, selection, {
    kind: "start",
    confirmed: true,
    digest: preview.digest,
  });
});
const pagedDeps = (store: Effect.Success<typeof Store.make>, source: Source) => {
  const jobs: Effect.Effect<void>[] = [];
  const deps = {
    store,
    environmentId: "env",
    projectId: "p",
    actor: "actor",
    allowed: Effect.succeed(true),
    resolve: Effect.succeed(source),
    launch: (job: Effect.Effect<void>) =>
      Effect.sync(() => {
        jobs.push(job);
      }),
  };
  return { deps, jobs };
};
const validResult = Schema.is(OwnedMemoryResult);

it.effect(
  "#1141/AC-2 #1141/AC-4 a rate limit pauses until its reset and resumes from the saved cursor without duplicates",
  () =>
    Effect.gen(function* () {
      const store = yield* Store.make;
      const paged = pages(["Decision: Use queues", "Decision: Use logs", "Decision: Use queues"]);
      paged.failures.push({ at: 1, until: 5000 });
      const { deps, jobs } = pagedDeps(store, paged.source);
      yield* startImport(deps);
      const job = yield* Effect.forkChild(Effect.all(jobs.splice(0)));
      yield* TestClock.adjust(0);
      const paused = yield* paged.status(knowledge(deps, selection, { kind: "status" }));
      if (paused.status !== "knowledgeProgress") return assert.fail();
      assert.equal(paused.phase, "paused");
      assert.equal(paused.resumeAt, 5000);
      assert.isTrue(validResult(paused));
      yield* TestClock.adjust(5000);
      yield* Fiber.join(job);
      assert.deepEqual(paged.reads, [0, "page-1", "page-1", "page-2"]);
      const done = yield* knowledge(deps, selection, { kind: "status" });
      if (done.status !== "knowledgeProgress") return assert.fail();
      assert.equal(done.phase, "complete");
      assert.deepEqual(done.pending.map((item) => item.summary).sort(), ["Use logs", "Use queues"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
it.effect(
  "#1141/AC-3 #1141/AC-4 a run stops at its read budget, records the rest as skipped and the next run continues",
  () =>
    Effect.gen(function* () {
      const store = yield* Store.make;
      const paged = pages(["Decision: Use a", "Decision: Use b", "Decision: Use c"], {
        pageSize: 1,
        readsPerRun: 2,
      });
      const { deps, jobs } = pagedDeps(store, paged.source);
      yield* startImport(deps);
      yield* Effect.all(jobs.splice(0));
      assert.deepEqual(paged.reads, [0, "page-1"]);
      const stopped = yield* paged.status(knowledge(deps, selection, { kind: "status" }));
      if (stopped.status !== "knowledgeProgress") return assert.fail();
      assert.equal(stopped.phase, "paused");
      assert.deepEqual(
        stopped.skipped?.map((item) => item.limit),
        ["run_budget"],
      );
      assert.match(stopped.skipped?.[0]?.reference ?? "", /^[a-f0-9]{64}$/u);
      assert.isTrue(validResult(stopped));
      const listed = yield* knowledgeSources(
        () => deps,
        () => Effect.succeed(true),
      );
      assert.deepEqual(
        listed.sources.map((entry) => entry.phase),
        ["paused"],
      );
      yield* paged.status(knowledge(deps, selection, { kind: "resume" }));
      yield* Effect.all(jobs.splice(0));
      assert.deepEqual(paged.reads, [0, "page-1", "page-2"]);
      const done = yield* knowledge(deps, selection, { kind: "status" });
      if (done.status !== "knowledgeProgress") return assert.fail();
      assert.equal(done.phase, "complete");
      assert.deepEqual(done.pending.map((item) => item.summary).sort(), [
        "Use a",
        "Use b",
        "Use c",
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
it.effect("#1141/AC-6 revoking a paused source stops its reads and keeps accepted memories", () =>
  Effect.gen(function* () {
    const store = yield* Store.make;
    const paged = pages(["Decision: Use queues", "Decision: Use logs"]);
    paged.failures.push({ at: 1, until: 5000 });
    const { deps, jobs } = pagedDeps(store, paged.source);
    const started = yield* startImport(deps);
    if (started.status !== "knowledgeProgress") return assert.fail();
    const job = yield* Effect.forkChild(Effect.all(jobs.splice(0)));
    yield* TestClock.adjust(0);
    const paused = yield* knowledge(deps, selection, { kind: "review", id: 1, decision: "accept" });
    assert.equal(paused.status === "knowledgeProgress" && paused.phase, "paused");
    yield* knowledge(deps, selection, { kind: "revoke", grantId: started.grantId });
    const reads = paged.reads.length;
    yield* TestClock.adjust(5000);
    yield* Fiber.join(job);
    assert.equal(paged.reads.length, reads);
    const scope = {
      environmentId: "env",
      projectId: "p",
      source: "git",
      origin: digest("paged", null, null),
    } as const;
    assert.deepEqual(
      (yield* store.history(scope)).map((row) => [row.action, row.edit]),
      [["accept", "Use queues"]],
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
