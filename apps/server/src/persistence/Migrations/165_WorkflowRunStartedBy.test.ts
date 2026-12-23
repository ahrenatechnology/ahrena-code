import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("165_WorkflowRunStartedBy", (it) => {
  it.effect("#670/AC-3 a run from before the columns has no starter", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 164 });
      yield* sql`
        INSERT INTO workflow_runs (
          run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at,
          updated_at
        ) VALUES (
          'run', 'deliver-issue', 1, 'deliver-issue@1', 'key', 'title', 'waiting',
          '2026-12-17T00:00:00.000Z', '2026-12-17T00:00:00.000Z'
        )
      `;

      yield* runMigrations({ toMigrationInclusive: 165 });

      const rows = yield* sql`SELECT started_by, started_by_session FROM workflow_runs`;
      assert.deepStrictEqual(rows, [{ started_by: null, started_by_session: null }]);
    }),
  );
});
