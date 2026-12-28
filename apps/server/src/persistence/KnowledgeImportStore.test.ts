import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { runMigrations } from "./Migrations.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "./Sqlite.ts";

import { make } from "./KnowledgeImportStore.ts";

const scope = {
  environmentId: "env",
  projectId: "project",
  source: "git",
  origin: "a".repeat(64),
} as const;
const grant = {
  kind: "authorize",
  verified: true,
  filters: { from: 0, to: 200, categories: ["architecture"] },
  selection: "b".repeat(64),
} as const;
const evidence = {
  exactFingerprint: "7a2ce4a505b021aabb0794179344e1fdb154b1dfda4819aed90d01f23d97ef62",
  reference: "c".repeat(64),
  fingerprint: "d".repeat(64),
  category: "architecture",
  relation: "conflict",
  author: "e".repeat(64),
  occurredAt: 100,
  summary: "Use /API",
} as const;
const batch = { kind: "batch", cursor: 12, items: [evidence], complete: false } as const;
const review = {
  exactFingerprint: evidence.exactFingerprint,
  action: "accept",
  actor: "f".repeat(64),
  edit: "Limit the queue.",
} as const;

it.effect(
  "#786/AC-1 #786/AC-2 #786/AC-5 resumes across connections and fences stale workers after revocation",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped();
      const open = Layer.build(
        Layer.fresh(SqlitePersistence.layerFromPath(path.join(directory, "test.sqlite"))),
      ).pipe(Effect.flatMap((context) => make.pipe(Effect.provide(context))));
      yield* Effect.scoped(
        Effect.gen(function* () {
          const first = yield* open;
          assert.isTrue(
            yield* Effect.isFailure(first.advance(scope, 0, { ...grant, verified: false })),
          );
          yield* first.advance(scope, 0, grant);
          const other = yield* open;
          const results = yield* Effect.forEach(
            [first, other],
            (store) => Effect.isSuccess(store.advance(scope, 1, batch)),
            { concurrency: 2 },
          );
          assert.lengthOf(results.filter(Boolean), 1);
        }),
      );
      const resumed = yield* open;
      const first = yield* open;
      const saved = yield* resumed.progress(scope);
      assert.equal(saved?.cursor, 12);
      assert.equal(saved?.batch, 1);
      assert.equal(saved?.selection, grant.selection);
      const [item] = yield* resumed.pending(scope);
      assert.isDefined(item);
      yield* resumed.advance(scope, 2, { kind: "cancel" });
      assert.isTrue(yield* Effect.isFailure(first.advance(scope, 3, batch)));
      yield* resumed.advance(scope, 3, { kind: "resume" });
      assert.isDefined(saved);
      yield* resumed.revoke(scope, saved.grantId);
      assert.isTrue(yield* Effect.isFailure(first.advance(scope, 4, { ...batch, cursor: 13 })));
      assert.isTrue(yield* Effect.isFailure(first.decide(scope, item.id, review)));
      yield* resumed.advance(scope, 5, grant);
      assert.equal(yield* Effect.flip(first.revoke(scope, saved.grantId)), "stale");
      assert.deepStrictEqual(yield* first.pending(scope), []);
      assert.isTrue(yield* Effect.isFailure(first.decide(scope, item.id, review)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "#786/AC-3 #786/AC-4 #697/AC-9 #697/AC-10 deduplicates overlapping evidence and preserves human decisions on revision",
  () =>
    Effect.gen(function* () {
      const store = yield* make;
      const second = { ...scope, source: "adr" as const };
      const grants: string[] = [];
      for (const key of [scope, second]) {
        grants.push((yield* store.advance(key, 0, grant)).grantId);
        yield* store.advance(key, 1, { ...batch, items: [evidence, evidence] });
      }
      const [item] = yield* store.pending(scope);
      assert.isDefined(item);
      assert.equal(item.relation, "conflict");
      assert.lengthOf(yield* store.pending(second, 0, grants), 0);
      assert.lengthOf(yield* store.pending(scope), 1);
      for (const key of [
        { ...scope, projectId: "other" },
        { ...scope, environmentId: "other" },
      ]) {
        assert.deepStrictEqual(yield* store.pending(key), []);
        assert.isTrue(yield* Effect.isFailure(store.decide(key, item.id, review)));
      }
      yield* store.decide(scope, item.id, review);
      assert.isTrue(
        yield* Effect.isFailure(
          store.decide(scope, item.id, { action: "reject", actor: review.actor }),
        ),
      );
      assert.lengthOf(yield* store.pending(second, 0, grants), 0);
      yield* store.advance(scope, 2, {
        ...batch,
        cursor: 15,
        items: [{ ...evidence, fingerprint: "1".repeat(64) }],
      });
      assert.lengthOf(yield* store.pending(scope), 1);
      assert.equal((yield* store.history(scope))[0]?.edit, review.edit);
      const [changed] = yield* store.pending(scope);
      assert.isDefined(changed);
      assert.equal(
        yield* Effect.flip(store.decide(scope, changed.id, { ...review, edit: "token=synthetic" })),
        "invalid",
      );
      yield* store.decide(scope, changed.id, { action: "reject", actor: review.actor });
      const audit = yield* store.history(scope);
      assert.lengthOf(audit, 2);
      assert.equal(audit[0]?.action, "reject");
      assert.isNull(audit[0]?.edit);
      assert.lengthOf(yield* store.approved(scope, 1), 1);
      const active = yield* store.progress(scope);
      assert.isDefined(active);
      yield* store.revoke(scope, active.grantId);
      assert.lengthOf(yield* store.pending(second, 0, grants), 1);
      assert.deepStrictEqual(yield* store.history(scope, audit[0]?.sequence), audit.slice(1));
      assert.lengthOf(yield* store.pending(scope), 0);
      const sql = yield* SqlClient.SqlClient;
      assert.isTrue(yield* Effect.isFailure(sql`DELETE FROM knowledge_import_decisions`));
      assert.isTrue(yield* Effect.isFailure(sql`UPDATE knowledge_import_events SET cursor=0`));
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("#786/AC-2 #786/AC-5 rolls back the entire batch on unsafe input", () =>
  Effect.gen(function* () {
    const store = yield* make;
    yield* store.advance(scope, 0, grant);
    assert.isTrue(
      yield* Effect.isFailure(
        store.advance(scope, 1, {
          ...batch,
          items: [evidence, { ...evidence, reference: "invalid" }],
        }),
      ),
    );
    assert.equal((yield* store.progress(scope))?.revision, 1);
    assert.lengthOf(yield* store.pending(scope), 0);
    yield* store.advance(scope, 1, { kind: "fail" });
    yield* store.advance(scope, 2, { kind: "resume" });
    yield* store.advance(scope, 3, { ...batch, complete: true });
    assert.equal((yield* store.progress(scope))?.status, "complete");
    assert.lengthOf(yield* store.pending(scope), 1);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "#786/AC-4 #786/AC-5 requires fresh review after reauthorization while retaining audit",
  () =>
    Effect.gen(function* () {
      const store = yield* make;
      yield* store.advance(scope, 0, grant);
      yield* store.advance(scope, 1, batch);
      const [item] = yield* store.pending(scope);
      assert.isDefined(item);
      yield* store.decide(scope, item.id, review);
      const active = yield* store.progress(scope);
      assert.isDefined(active);
      yield* store.revoke(scope, active.grantId);
      yield* store.advance(scope, 3, grant);
      yield* store.advance(scope, 4, batch);
      const [fresh] = yield* store.pending(scope);
      assert.isDefined(fresh);
      assert.equal(fresh.startCursor, 0);
      assert.equal(fresh.generation, 4);
      assert.deepStrictEqual(yield* store.pending(scope, fresh.id), []);
      assert.deepStrictEqual(yield* store.approved(scope, 4), []);
      assert.deepStrictEqual(yield* store.approved(scope, 1), []);
      assert.deepStrictEqual((yield* store.progress(scope))?.filters, grant.filters);
      yield* store.decide(scope, fresh.id, review);
      assert.lengthOf(yield* store.history(scope), 2);
      assert.lengthOf(yield* store.approved(scope, 4), 1);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("#786/AC-5 persists only references before acceptance and pages past 100 decisions", () =>
  Effect.gen(function* () {
    const store = yield* make;
    yield* store.advance(scope, 0, grant);
    yield* store.advance(scope, 1, batch);
    const [first] = yield* store.pending(scope);
    assert.isDefined(first);
    assert.notProperty(first, "summary");
    const sql = yield* SqlClient.SqlClient;
    assert.lengthOf(
      yield* sql`SELECT 1 FROM pragma_table_info('knowledge_import_evidence') WHERE name='summary'`,
      0,
    );
    yield* store.decide(scope, first.id, review);
    const items = Array.from({ length: 100 }, (_, i) => {
      const key = i.toString(16).padStart(64, "0");
      return { ...evidence, reference: key, fingerprint: key };
    });
    yield* store.advance(scope, 2, { ...batch, cursor: 13, items });
    for (const item of yield* store.pending(scope)) yield* store.decide(scope, item.id, review);
    const page = yield* store.approved(scope, 1);
    assert.lengthOf(page, 100);
    assert.equal(
      (yield* store.approved(scope, 1, page.at(-1)?.sequence))[0]?.fingerprint,
      evidence.fingerprint,
    );
    const active = yield* store.progress(scope);
    assert.isDefined(active);
    yield* store.revoke(scope, active.grantId);
    assert.deepStrictEqual(yield* store.approved(scope, 1), []);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("#786/AC-4 rejects a case-only change even when the normalized fingerprint matches", () =>
  Effect.gen(function* () {
    const store = yield* make;
    yield* store.advance(scope, 0, grant);
    yield* store.advance(scope, 1, batch);
    const [item] = yield* store.pending(scope);
    assert.isDefined(item);
    // SHA-256 of "Use /api" differs from "Use /API" despite equal normalized text.
    const changed = {
      ...evidence,
      exactFingerprint: "a66237e2899bd6265db6472d7ba07f480e99d38041a665af3a71b5d17236da05",
    };
    assert.equal(
      yield* Effect.flip(
        store.decide(scope, item.id, { ...review, exactFingerprint: changed.exactFingerprint }),
      ),
      "stale",
    );
    assert.equal(item.exactFingerprint, evidence.exactFingerprint);
    assert.lengthOf(yield* store.history(scope), 0);
    yield* store.advance(scope, 2, { ...batch, cursor: 13, items: [changed, changed] });
    const [fresh] = yield* store.pending(scope);
    assert.isDefined(fresh);
    assert.equal(fresh.exactFingerprint, changed.exactFingerprint);
    assert.equal(fresh.fingerprint, item.fingerprint);
    assert.equal(yield* Effect.flip(store.decide(scope, item.id, review)), "stale");
    yield* store.decide(scope, fresh.id, { ...review, exactFingerprint: changed.exactFingerprint });
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("#786/AC-5 binds revocation to one grant across equal generations", () =>
  Effect.gen(function* () {
    const store = yield* make;
    const original = yield* store.advance(scope, 0, grant);
    for (const key of [
      { ...scope, origin: "9".repeat(64) },
      { ...scope, source: "adr" as const },
      { ...scope, projectId: "other" },
      { ...scope, environmentId: "other" },
    ]) {
      const other = yield* store.advance(key, 0, grant);
      assert.equal(original.generation, other.generation);
      assert.notEqual(original.grantId, other.grantId);
      assert.equal(yield* Effect.flip(store.revoke(key, original.grantId)), "stale");
      assert.equal(
        yield* Effect.flip(store.advance(key, 1, { kind: "revoke", grantId: original.grantId })),
        "stale",
      );
      assert.deepStrictEqual(yield* store.progress(key), other);
    }
    yield* store.advance(scope, 1, batch);
    const revoked = yield* store.revoke(scope, original.grantId);
    assert.equal(revoked.status, "revoked");
    assert.deepStrictEqual(yield* store.revoke(scope, original.grantId), revoked);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("#786/AC-4 ACC-8 isolates review and pagination across grants on upgrade from 170", () =>
  Effect.gen(function* () {
    yield* runMigrations({ toMigrationInclusive: 170 });
    const store = yield* make;
    const restricted = { ...scope, source: "codex" as const };
    const hidden = yield* store.advance(restricted, 0, grant);
    const visible = yield* store.advance(scope, 0, grant);
    const both = [hidden.grantId, visible.grantId];
    const items = Array.from({ length: 100 }, (_, i) => ({
      ...evidence,
      reference: i.toString(16).padStart(64, "0"),
      fingerprint: i.toString(16).padStart(64, "0"),
    }));
    for (const key of [restricted, scope]) {
      yield* store.advance(key, 1, { ...batch, items });
      yield* store.advance(key, 2, { ...batch, cursor: 13 });
    }
    yield* runMigrations();
    assert.deepStrictEqual(yield* runMigrations(), []);
    const page = yield* store.pending(scope);
    assert.lengthOf(page, 100);
    const [first, second] = page;
    assert.isDefined(first);
    assert.isDefined(second);
    assert.lengthOf(yield* store.pending(scope, first.id), 100);
    assert.lengthOf(yield* store.pending(scope, 0, both), 0);
    assert.lengthOf(yield* store.pending(scope, 0, [hidden.grantId]), 0);
    const [earlier, next] = yield* store.pending(restricted);
    assert.isDefined(earlier);
    assert.isDefined(next);
    const reject = { action: "reject", actor: review.actor } as const;
    yield* store.decide(restricted, earlier.id, reject);
    yield* store.decide(restricted, next.id, review);
    assert.deepStrictEqual(yield* store.pending(scope), page);
    assert.equal(yield* Effect.flip(store.decide(scope, first.id, review, both)), "stale");
    assert.equal(yield* Effect.flip(store.decide(scope, second.id, reject, both)), "stale");
    yield* store.decide(scope, first.id, review, [visible.grantId]);
    yield* store.decide(scope, second.id, reject);
    yield* store.revoke(restricted, hidden.grantId);
    assert.deepStrictEqual(
      yield* store.pending(scope, 0, both),
      yield* store.pending(scope, second.id),
    );
    yield* store.advance(restricted, 4, grant);
    yield* store.advance(restricted, 5, batch);
    assert.lengthOf(yield* store.pending(restricted, 0, both), 0);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
