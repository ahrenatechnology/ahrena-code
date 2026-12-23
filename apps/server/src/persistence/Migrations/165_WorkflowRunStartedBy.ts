import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // The client that started a run. Null for a schedule, a hook or another run, and for runs from
  // before these columns.
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN started_by TEXT`;
  yield* sql`ALTER TABLE workflow_runs ADD COLUMN started_by_session TEXT`;
});
