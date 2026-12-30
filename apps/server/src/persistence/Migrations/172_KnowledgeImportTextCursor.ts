import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// SQLite changes a column type or a CHECK only by rebuilding the table. foreign_keys stays on
// inside the migration transaction, so evidence rows are checked at commit, after the copy.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`PRAGMA defer_foreign_keys = ON`;
  yield* sql`DROP VIEW knowledge_import_active_grants`;
  yield* sql`DROP VIEW knowledge_import_current`;
  yield* sql`CREATE TABLE knowledge_import_events_legacy AS SELECT * FROM knowledge_import_events`;
  yield* sql`DROP TABLE knowledge_import_events`;
  yield* sql`CREATE TABLE knowledge_import_events (
   project TEXT NOT NULL, origin TEXT NOT NULL, revision INTEGER NOT NULL,
   generation INTEGER NOT NULL, grant_id TEXT NOT NULL, selection TEXT NOT NULL, filters TEXT NOT NULL,
   status TEXT NOT NULL CHECK(status IN ('running','paused','cancelled','failed','complete','revoked')),
   cursor TEXT NOT NULL, batch INTEGER NOT NULL, recorded_at INTEGER NOT NULL, resume_at INTEGER,
   CHECK((status='paused') = (resume_at IS NOT NULL)),
   PRIMARY KEY(project,origin,revision)
 )`;
  yield* sql`INSERT INTO knowledge_import_events(project,origin,revision,generation,grant_id,selection,filters,status,cursor,batch,recorded_at)
   SELECT project,origin,revision,generation,grant_id,selection,filters,status,CAST(cursor AS TEXT),batch,recorded_at
   FROM knowledge_import_events_legacy`;
  yield* sql`DROP TABLE knowledge_import_events_legacy`;
  yield* sql`CREATE VIEW knowledge_import_current AS
   SELECT d.*,e.origin,e.generation FROM knowledge_import_decisions d
   JOIN knowledge_import_evidence e ON e.id=d.evidence_id AND e.project=d.project AND e.fingerprint=d.fingerprint
   JOIN knowledge_import_events g ON g.project=e.project AND g.origin=e.origin AND g.generation=e.generation
   WHERE g.status!='revoked' AND g.revision=(SELECT max(revision) FROM knowledge_import_events
     WHERE project=e.project AND origin=e.origin)`;
  yield* sql`CREATE VIEW knowledge_import_active_grants AS
    SELECT project,origin,generation,grant_id FROM knowledge_import_events g
    WHERE status!='revoked' AND revision=(SELECT max(revision) FROM knowledge_import_events
      WHERE project=g.project AND origin=g.origin)`;
  yield* sql`CREATE TABLE knowledge_import_skips (
   id INTEGER PRIMARY KEY, project TEXT NOT NULL, origin TEXT NOT NULL,
   generation INTEGER NOT NULL, revision INTEGER NOT NULL, reference TEXT NOT NULL,
   limit_kind TEXT NOT NULL CHECK(limit_kind IN ('rate_limit','quota','run_budget','permission')),
   skipped_at INTEGER NOT NULL,
   FOREIGN KEY(project,origin,revision) REFERENCES knowledge_import_events(project,origin,revision)
 )`;
  yield* sql`CREATE INDEX knowledge_import_skipped ON knowledge_import_skips(project,origin,generation,id)`;
  for (const table of ["knowledge_import_events", "knowledge_import_skips"]) {
    for (const operation of ["UPDATE", "DELETE"]) {
      yield* sql.unsafe(`CREATE TRIGGER ${table}_deny_${operation} BEFORE ${operation} ON ${table}
 BEGIN SELECT RAISE(ABORT, 'immutable import record'); END`);
    }
  }
});
