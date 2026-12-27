import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("167_ArgosRounds", (it) => {
  it.effect("#704/AC-8 creates the rounds and resets tables and the resets index", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 167 });

      const columns = (table: string) =>
        sql<{ readonly name: string; readonly pk: number }>`
          SELECT name, pk FROM pragma_table_info(${table}) ORDER BY cid
        `.pipe(Effect.map((rows) => rows.map((row) => [row.name, row.pk])));
      assert.deepStrictEqual(yield* columns("argos_rounds"), [
        ["repository", 1],
        ["branch", 2],
        ["head_sha", 3],
        ["verdict", 0],
        ["findings_json", 0],
        ["source", 0],
        ["reviewed_at", 0],
      ]);
      assert.deepStrictEqual(yield* columns("argos_round_resets"), [
        ["repository", 0],
        ["branch", 0],
        ["reset_at", 0],
        ["reset_by", 0],
      ]);
      const indexed = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_index_info('idx_argos_round_resets_branch') ORDER BY seqno
      `;
      assert.deepStrictEqual(
        indexed.map((row) => row.name),
        ["repository", "branch", "reset_at"],
      );
    }),
  );
});
