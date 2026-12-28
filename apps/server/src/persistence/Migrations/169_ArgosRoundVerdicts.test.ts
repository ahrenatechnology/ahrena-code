import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

const layer = it.layer(NodeSqliteClient.layer({ filename: ":memory:" }));

interface RoundRow {
  readonly head_sha: string;
  readonly verdict: string;
  readonly findings_json: string;
  readonly source: string;
  readonly reviewed_at: string;
}

const shipped: ReadonlyArray<RoundRow> = [
  {
    head_sha: "h1",
    verdict: "request-changes",
    findings_json: "[]",
    source: "workflow",
    reviewed_at: "2026-12-26T00:00:01.000Z",
  },
  {
    head_sha: "h2",
    verdict: "approve",
    findings_json: "[]",
    source: "codex",
    reviewed_at: "2026-12-26T00:00:02.000Z",
  },
];

layer("169_ArgosRoundVerdicts", (it) => {
  it.effect("#807/AC-2 moves the rounds #704 stored into the verdict log, refusing changes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 168 });
      for (const row of shipped) {
        yield* sql`
          INSERT INTO argos_rounds (
            repository, branch, head_sha, verdict, findings_json, source, reviewed_at
          ) VALUES (
            'me/app', 'feat/1', ${row.head_sha}, ${row.verdict}, ${row.findings_json},
            ${row.source}, ${row.reviewed_at}
          )
        `;
      }
      yield* sql`
        INSERT INTO argos_round_resets (repository, branch, reset_at, reset_by)
        VALUES ('me/app', 'feat/1', '2026-12-26T00:00:00.000Z', 'a person')
      `;

      yield* runMigrations({ toMigrationInclusive: 169 });

      const current = yield* sql<RoundRow>`
        SELECT head_sha, verdict, findings_json, source, reviewed_at
        FROM argos_rounds
        WHERE repository = 'me/app' AND branch = 'feat/1'
        ORDER BY reviewed_at, head_sha
      `;
      assert.deepStrictEqual(current, shipped);
      const logged = yield* sql<{ readonly count: number }>`
        SELECT count(*) AS count FROM argos_round_verdicts
      `;
      assert.strictEqual(logged[0]?.count, shipped.length);

      for (const change of [
        sql`UPDATE argos_round_verdicts SET verdict = 'approve'`,
        sql`DELETE FROM argos_round_verdicts`,
        sql`UPDATE argos_round_resets SET reset_by = 'someone else'`,
        sql`DELETE FROM argos_round_resets`,
      ]) {
        yield* Effect.flip(change);
      }
      assert.deepStrictEqual(
        yield* sql<RoundRow>`
          SELECT head_sha, verdict, findings_json, source, reviewed_at FROM argos_rounds
          ORDER BY reviewed_at, head_sha
        `,
        shipped,
      );
      const resets = yield* sql<{ readonly resetBy: string }>`
        SELECT reset_by AS "resetBy" FROM argos_round_resets
      `;
      assert.deepStrictEqual(resets, [{ resetBy: "a person" }]);
    }),
  );
});
