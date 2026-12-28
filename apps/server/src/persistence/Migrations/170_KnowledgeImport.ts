import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE knowledge_import_events (
   project TEXT NOT NULL, origin TEXT NOT NULL, revision INTEGER NOT NULL,
   generation INTEGER NOT NULL, grant_id TEXT NOT NULL, selection TEXT NOT NULL, filters TEXT NOT NULL,
   status TEXT NOT NULL CHECK(status IN ('running','cancelled','failed','complete','revoked')),
   cursor INTEGER NOT NULL, batch INTEGER NOT NULL, recorded_at INTEGER NOT NULL,
   PRIMARY KEY(project,origin,revision)
 )`;
  yield* sql`CREATE TABLE knowledge_import_evidence (
   id INTEGER PRIMARY KEY, project TEXT NOT NULL, origin TEXT NOT NULL,
   generation INTEGER NOT NULL, revision INTEGER NOT NULL,
   reference TEXT NOT NULL, fingerprint TEXT NOT NULL, exact_fingerprint TEXT NOT NULL, category TEXT NOT NULL,
   relation TEXT NOT NULL, author TEXT NOT NULL, occurred_at INTEGER NOT NULL,
   FOREIGN KEY(project,origin,revision) REFERENCES knowledge_import_events(project,origin,revision)
 )`;
  yield* sql`CREATE INDEX knowledge_import_latest ON knowledge_import_evidence(project,origin,generation,reference,id)`;
  yield* sql`CREATE INDEX knowledge_import_overlap ON knowledge_import_evidence(project,fingerprint,id)`;
  yield* sql`CREATE TABLE knowledge_import_decisions (
   sequence INTEGER PRIMARY KEY, evidence_id INTEGER NOT NULL UNIQUE REFERENCES knowledge_import_evidence(id),
   project TEXT NOT NULL, fingerprint TEXT NOT NULL, actor TEXT NOT NULL,
   action TEXT NOT NULL CHECK(action IN ('accept','reject')), edit TEXT, recorded_at INTEGER NOT NULL,
   CHECK((action='reject' AND edit IS NULL) OR (action='accept' AND edit IS NOT NULL))
 )`;
  yield* sql`CREATE INDEX knowledge_import_reviewed ON knowledge_import_decisions(project,fingerprint)`;
  yield* sql`CREATE VIEW knowledge_import_current AS
   SELECT d.*,e.origin,e.generation FROM knowledge_import_decisions d
   JOIN knowledge_import_evidence e ON e.id=d.evidence_id AND e.project=d.project AND e.fingerprint=d.fingerprint
   JOIN knowledge_import_events g ON g.project=e.project AND g.origin=e.origin AND g.generation=e.generation
   WHERE g.status!='revoked' AND g.revision=(SELECT max(revision) FROM knowledge_import_events
     WHERE project=e.project AND origin=e.origin)`;
  yield* sql`CREATE VIEW knowledge_import_pending AS
   SELECT e.* FROM knowledge_import_evidence e
   WHERE EXISTS (
     SELECT 1 FROM knowledge_import_events g WHERE g.project=e.project AND g.origin=e.origin
       AND g.revision=(SELECT max(revision) FROM knowledge_import_events WHERE project=e.project AND origin=e.origin)
       AND g.generation=e.generation AND g.status!='revoked'
   ) AND NOT EXISTS (
     SELECT 1 FROM knowledge_import_current d WHERE d.project=e.project AND d.fingerprint=e.fingerprint
   ) AND NOT EXISTS (
     SELECT 1 FROM knowledge_import_evidence n WHERE n.project=e.project AND n.origin=e.origin
       AND n.generation=e.generation AND n.reference=e.reference AND n.id>e.id
   )`;
  yield* sql`CREATE INDEX knowledge_import_audit ON knowledge_import_decisions(project,sequence)`;
  yield* sql`CREATE VIEW knowledge_import_review_queue AS
    SELECT p.* FROM knowledge_import_pending p
    WHERE p.id=(SELECT min(id) FROM knowledge_import_pending WHERE project=p.project AND fingerprint=p.fingerprint)`;
  for (const table of [
    "knowledge_import_events",
    "knowledge_import_evidence",
    "knowledge_import_decisions",
  ]) {
    for (const operation of ["UPDATE", "DELETE"]) {
      yield* sql.unsafe(`CREATE TRIGGER ${table}_deny_${operation} BEFORE ${operation} ON ${table}
 BEGIN SELECT RAISE(ABORT, 'immutable import record'); END`);
    }
  }
});
