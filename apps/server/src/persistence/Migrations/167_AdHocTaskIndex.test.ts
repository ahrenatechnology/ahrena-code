import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

layer("167_AdHocTaskIndex", (it) => {
  it.effect("#804/AC-1 indexes only the ad hoc tasks, past an unreadable row", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 166 });
      for (const [id, payload] of [
        ["ad-hoc", '{"noCanonicalFit":{"competence":"legal review","reason":"none"}}'],
        ["canonical", "{}"],
        ["unreadable", "{"],
      ] as const) {
        yield* sql`
          INSERT INTO orchestration_v2_projection_subagents (
            subagent_id, thread_id, parent_node_id, provider, origin, status, updated_at,
            payload_json
          ) VALUES (
            ${id}, 'thread', 'node', 'codex', 'app_owned', 'completed',
            '2026-12-26T00:00:00.000Z', ${payload}
          )
        `;
      }

      yield* runMigrations({ toMigrationInclusive: 167 });

      const [index] = yield* sql<{ readonly partial: number }>`
        SELECT partial FROM pragma_index_list('orchestration_v2_projection_subagents')
        WHERE name = 'orchestration_v2_projection_subagents_ad_hoc_idx'
      `;
      assert.strictEqual(index?.partial, 1);
    }),
  );
});
