/**
 * The task records that carry a no-canonical-fit decision. The partial index of migration 167 and
 * the read in ProjectionStore must spell this predicate the same way for SQLite to use the index.
 * The CASE keeps an unreadable payload from failing the index build.
 */
export const AD_HOC_TASK_CONDITION =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.noCanonicalFit.competence') END IS NOT NULL";
