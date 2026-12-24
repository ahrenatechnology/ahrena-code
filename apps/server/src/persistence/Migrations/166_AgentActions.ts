import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE agent_actions (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      action_id TEXT NOT NULL UNIQUE,
      agent TEXT NOT NULL,
      run_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      issue_json TEXT NOT NULL,
      issue_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      event_key TEXT,
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      reason TEXT NOT NULL,
      undoes TEXT,
      written_order INTEGER,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX idx_agent_actions_comment ON agent_actions (issue_key, agent, event_key)
  `;
  yield* sql`
    CREATE INDEX idx_agent_actions_written_order ON agent_actions (written_order)
  `;
});
