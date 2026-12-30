import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlitePersistence from "../Sqlite.ts";

it.effect("#786/AC-4 protects all three import logs from updates and deletes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO knowledge_import_events(project,origin,revision,generation,grant_id,selection,filters,status,cursor,batch,recorded_at)
 VALUES ('p','o',1,1,'grant','s','{}','running','0',0,1)`;
    yield* sql`INSERT INTO knowledge_import_evidence VALUES (1,'p','o',1,1,'r','f','exact','lesson','current','a',2)`;
    assert.isTrue(
      yield* Effect.isFailure(
        sql`INSERT INTO knowledge_import_decisions VALUES (1,1,'p','f','a','reject','forbidden',3)`,
      ),
    );
    yield* sql`INSERT INTO knowledge_import_decisions VALUES (1,1,'p','f','a','reject',NULL,3)`;
    for (const table of [
      "knowledge_import_events",
      "knowledge_import_evidence",
      "knowledge_import_decisions",
    ]) {
      assert.isTrue(yield* Effect.isFailure(sql`UPDATE ${sql(table)} SET project='changed'`));
      assert.isTrue(yield* Effect.isFailure(sql`DELETE FROM ${sql(table)}`));
    }
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
