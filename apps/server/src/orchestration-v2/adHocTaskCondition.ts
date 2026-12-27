/**
 * The task records that carry a no-canonical-fit decision. The partial index over them and the read
 * in ProjectionStore share this predicate: SQLite uses the index only when both spell it the same way.
 * The index spares that read from parsing every task's prompt.
 * The CASE keeps an unreadable payload from failing the index build.
 */
export const AD_HOC_TASK_CONDITION =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.noCanonicalFit.competence') END IS NOT NULL";
