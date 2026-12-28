import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Every published verdict is a fact. With deletes refused, a new id is always the largest.
  yield* sql`
    CREATE TABLE argos_round_verdicts (
      id INTEGER PRIMARY KEY,
      repository TEXT NOT NULL,
      branch TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      verdict TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      source TEXT NOT NULL,
      reviewed_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX idx_argos_round_verdicts_head
    ON argos_round_verdicts (repository, branch, head_sha, id)
  `;
  yield* sql`
    INSERT INTO argos_round_verdicts (
      repository, branch, head_sha, verdict, findings_json, source, reviewed_at
    )
    SELECT repository, branch, head_sha, verdict, findings_json, source, reviewed_at
    FROM argos_rounds
    ORDER BY reviewed_at, head_sha
  `;
  yield* sql`DROP TABLE argos_rounds`;
  // The round of a head is its latest verdict.
  yield* sql`
    CREATE VIEW argos_rounds AS
    SELECT repository, branch, head_sha, verdict, findings_json, source, reviewed_at
    FROM argos_round_verdicts AS verdicts
    WHERE verdicts.id = (
      SELECT max(latest.id) FROM argos_round_verdicts AS latest
      WHERE latest.repository = verdicts.repository
        AND latest.branch = verdicts.branch
        AND latest.head_sha = verdicts.head_sha
    )
  `;
  yield* sql`
    CREATE TRIGGER argos_round_verdicts_refuse_update BEFORE UPDATE ON argos_round_verdicts
    BEGIN SELECT RAISE(ABORT, 'argos_round_verdicts is append-only'); END
  `;
  yield* sql`
    CREATE TRIGGER argos_round_verdicts_refuse_delete BEFORE DELETE ON argos_round_verdicts
    BEGIN SELECT RAISE(ABORT, 'argos_round_verdicts is append-only'); END
  `;
  yield* sql`
    CREATE TRIGGER argos_round_resets_refuse_update BEFORE UPDATE ON argos_round_resets
    BEGIN SELECT RAISE(ABORT, 'argos_round_resets is append-only'); END
  `;
  yield* sql`
    CREATE TRIGGER argos_round_resets_refuse_delete BEFORE DELETE ON argos_round_resets
    BEGIN SELECT RAISE(ABORT, 'argos_round_resets is append-only'); END
  `;
});
