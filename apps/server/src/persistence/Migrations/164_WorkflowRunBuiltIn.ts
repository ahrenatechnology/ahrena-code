import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Which body started a run: a workflow file, or the workflow that ships with the server. Runs
  // from before this column were started by a file, as no release shipped a built-in without it.
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN built_in INTEGER NOT NULL DEFAULT 0`;
});
