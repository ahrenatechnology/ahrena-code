import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { make } from "../KnowledgeImportStore.ts";
import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

const scope = {
  environmentId: "env",
  projectId: "project",
  source: "git",
  origin: "a".repeat(64),
} as const;
const project = JSON.stringify([scope.environmentId, scope.projectId]);
const origin = JSON.stringify([scope.source, scope.origin]);
const filters = JSON.stringify({ from: 0, to: 200, categories: ["architecture"] });
const digest = (character: string) => character.repeat(64);

layer("172_KnowledgeImportTextCursor", (it) => {
  it.effect("#1140/AC-1 turns every numeric cursor into its decimal text and resumes there", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA foreign_keys = ON`;
      yield* runMigrations({ toMigrationInclusive: 171 });
      const cursors = [0, 12, Number.MAX_SAFE_INTEGER];
      for (const [index, cursor] of cursors.entries()) {
        const status = index === cursors.length - 1 ? "failed" : "running";
        yield* sql`INSERT INTO knowledge_import_events(project,origin,revision,generation,grant_id,selection,filters,status,cursor,batch,recorded_at)
 VALUES(${project},${origin},${index + 1},1,'grant',${digest("b")},${filters},${status},${cursor},${index},${index + 1})`;
      }
      yield* sql`INSERT INTO knowledge_import_evidence(project,origin,generation,revision,reference,fingerprint,exact_fingerprint,category,relation,author,occurred_at)
 VALUES(${project},${origin},1,2,${digest("c")},${digest("d")},${digest("7")},'architecture','current',${digest("e")},100)`;
      yield* sql`INSERT INTO knowledge_import_decisions(evidence_id,project,fingerprint,actor,action,edit,recorded_at)
 VALUES(1,${project},${digest("d")},${digest("f")},'accept','Limit the queue.',4)`;

      yield* runMigrations();

      const rows = yield* sql<{
        readonly cursor: string;
        readonly kind: string;
      }>`SELECT cursor,typeof(cursor) AS kind FROM knowledge_import_events ORDER BY revision`;
      assert.deepStrictEqual(
        rows.map(({ cursor, kind }) => [cursor, kind]),
        cursors.map((cursor) => [String(cursor), "text"]),
      );
      assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
      assert.lengthOf(
        yield* sql`SELECT 1 FROM knowledge_import_active_grants WHERE project=${project}`,
        1,
      );
      assert.lengthOf(yield* sql`SELECT 1 FROM knowledge_import_current`, 1);
      assert.isTrue(
        yield* Effect.isFailure(sql`UPDATE knowledge_import_events SET project='changed'`),
      );
      assert.isTrue(yield* Effect.isFailure(sql`DELETE FROM knowledge_import_events`));

      const store = yield* make;
      const saved = yield* store.progress(scope);
      assert.equal(saved?.cursor, String(Number.MAX_SAFE_INTEGER));
      assert.equal(saved?.status, "failed");
      const resumed = yield* store.advance(scope, 3, { kind: "resume" });
      assert.equal(resumed.cursor, String(Number.MAX_SAFE_INTEGER));
      const [kept] = yield* store.history(scope);
      assert.equal(kept?.edit, "Limit the queue.");
    }),
  );
});
