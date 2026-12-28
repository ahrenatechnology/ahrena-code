import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP VIEW knowledge_import_review_queue`;
  yield* sql`DROP VIEW knowledge_import_pending`;
  yield* sql`CREATE VIEW knowledge_import_active_grants AS
    SELECT project,origin,generation,grant_id FROM knowledge_import_events g
    WHERE status!='revoked' AND revision=(SELECT max(revision) FROM knowledge_import_events
      WHERE project=g.project AND origin=g.origin)`;
});
