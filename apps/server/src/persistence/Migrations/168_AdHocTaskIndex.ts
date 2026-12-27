import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { AD_HOC_TASK_CONDITION } from "../../orchestration-v2/adHocTaskCondition.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Finding repeated competences reads these few tasks without parsing every task's prompt.
  yield* sql.unsafe(`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_subagents_ad_hoc_idx
    ON orchestration_v2_projection_subagents(updated_at)
    WHERE ${AD_HOC_TASK_CONDITION}
  `);
});
