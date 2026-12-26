import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // One row per head reviewed. The primary key's prefix serves the load of a budget.
  yield* sql`
    CREATE TABLE argos_rounds (
      repository TEXT NOT NULL,
      branch TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      verdict TEXT NOT NULL,
      findings_json TEXT NOT NULL,
      source TEXT NOT NULL,
      reviewed_at TEXT NOT NULL,
      PRIMARY KEY (repository, branch, head_sha)
    )
  `;
  // Append-only: a person's reset is a new row, never a change to the rounds.
  yield* sql`
    CREATE TABLE argos_round_resets (
      repository TEXT NOT NULL,
      branch TEXT NOT NULL,
      reset_at TEXT NOT NULL,
      reset_by TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX idx_argos_round_resets_branch
    ON argos_round_resets (repository, branch, reset_at)
  `;
});
