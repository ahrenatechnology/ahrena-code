import type {
  ContextBreakdown,
  ContextBreakdownCategory,
  ContextBreakdownCategoryId,
  ThreadTokenUsageSnapshot,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const KiroNumber = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));

const KiroCategory = Schema.Struct({
  tokens: KiroNumber,
  percent: Schema.optional(KiroNumber),
});

const decodeCategory = Schema.decodeUnknownOption(KiroCategory);

/** Kiro's key for each row, in the order Kiro lists them. */
const KIRO_ROWS: ReadonlyArray<readonly [string, ContextBreakdownCategoryId]> = [
  ["contextFiles", "context_files"],
  ["tools", "tools"],
  ["memory", "memory"],
  ["kiroResponses", "responses"],
  ["yourPrompts", "prompts"],
  ["sessionFiles", "session_files"],
];

function reported(breakdown: unknown, key: string) {
  if (typeof breakdown !== "object" || breakdown === null) return undefined;
  const decoded = decodeCategory(Reflect.get(breakdown, key));
  return decoded._tag === "Some" ? decoded.value : undefined;
}

/**
 * `_meta.kiro.breakdown` is unknown input: a row that does not decode is a row Kiro did not report.
 * Only categories are mapped: no recorded frame shows the shape of a file item.
 */
export function kiroContextBreakdown(breakdown: unknown): ContextBreakdown | undefined {
  const categories: ContextBreakdownCategory[] = [];
  for (const [key, id] of KIRO_ROWS) {
    const row = reported(breakdown, key);
    if (row === undefined) continue;
    categories.push({
      id,
      kind: "used",
      tokens: Math.round(row.tokens),
      ...(row.percent === undefined ? {} : { percent: row.percent }),
    });
  }
  return categories.length === 0 ? undefined : { coverage: "partial", categories };
}

function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

/** Kiro reports no token total of its own, so the rows it reports are the total. */
export function kiroContextUsage(meta: unknown): ThreadTokenUsageSnapshot | undefined {
  const contextBreakdown = kiroContextBreakdown(fieldOf(fieldOf(meta, "kiro"), "breakdown"));
  return contextBreakdown === undefined
    ? undefined
    : {
        usedTokens: contextBreakdown.categories.reduce((sum, row) => sum + row.tokens, 0),
        contextBreakdown,
      };
}
